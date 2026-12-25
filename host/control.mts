// The host's control record: device-protected, outside every volume (drive-host-ipc.md §5.4, §6).
import { createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { canonical, HostError, requestBind, sha256Hex, type Cid, type ErrorCode, type Json } from "./canon.mts";
import { excludeFromBackup, type BackupExclusion } from "./backup-exclusion.mts";
import type { Commit, HighWater, RecoveredRequest } from "./volume.mts";

const DAY = 86_400_000;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS secret(name TEXT PRIMARY KEY, value BLOB NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS high_water(lineage TEXT, instance TEXT, epoch INTEGER NOT NULL, opens INTEGER NOT NULL, PRIMARY KEY(lineage, instance)) STRICT;
CREATE TABLE IF NOT EXISTS probe(device TEXT PRIMARY KEY, record TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS client(id TEXT PRIMARY KEY, secret BLOB NOT NULL, view TEXT NOT NULL, quota INTEGER NOT NULL, signer TEXT) STRICT;
CREATE TABLE IF NOT EXISTS signer_change(client TEXT PRIMARY KEY, n INTEGER NOT NULL, signer TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS reservation(id TEXT PRIMARY KEY, client TEXT NOT NULL, bytes INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS member(cid TEXT PRIMARY KEY, client TEXT NOT NULL, bytes INTEGER NOT NULL, local INTEGER NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS member_client ON member(client);
CREATE TABLE IF NOT EXISTS pin(cid TEXT, client TEXT, PRIMARY KEY(cid, client)) STRICT;
CREATE TABLE IF NOT EXISTS request(client TEXT, id TEXT, bind TEXT NOT NULL, op TEXT NOT NULL, target TEXT NOT NULL, payload TEXT NOT NULL,
  received INTEGER NOT NULL, state TEXT NOT NULL, code TEXT, body TEXT, generation INTEGER, seq INTEGER, answered INTEGER, PRIMARY KEY(client, id)) STRICT;
CREATE INDEX IF NOT EXISTS request_bind ON request(bind);
CREATE INDEX IF NOT EXISTS request_received ON request(received);
CREATE TABLE IF NOT EXISTS expired(bind TEXT PRIMARY KEY) STRICT;
CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY, prev TEXT NOT NULL, body TEXT NOT NULL, mac TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS eviction_grant(id TEXT PRIMARY KEY, endpoint TEXT NOT NULL, ops TEXT NOT NULL, max_count INTEGER NOT NULL, max_bytes INTEGER NOT NULL,
  expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, used_count INTEGER NOT NULL DEFAULT 0, used_bytes INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE IF NOT EXISTS setting(name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;`;

export type EvictionStage = "stage1" | "stage2" | "stage3";
export interface EvictionGrant { readonly id: string; readonly endpoint: string; readonly ops: readonly EvictionStage[]; readonly maxCount: number; readonly maxBytes: number; readonly expires: number }
export interface Client { readonly id: string; readonly view: "read-write" | "read-only"; readonly quota: number; readonly signer: string | null;
  /** The number of the last change of the signer; 0 is none. */
  readonly changes: number }
export type StoredResult =
  | { readonly state: "committed"; readonly body: Json; readonly commit: Commit }
  | { readonly state: "failed"; readonly code: ErrorCode; readonly reason: string }
  | { readonly state: "unknown" };
interface RequestRow { op: string; target: string; payload: string; state: string; code: string | null; body: string | null; generation: number | null; seq: number | null; received: number; answered: number | null; bind: string }

export interface ControlOptions { readonly now?: () => number; readonly maxRequests?: number; readonly volumeDirs?: readonly string[];
  /** Test seams: logic tests do not need the medium to flush, or the OS exclusion to be repeated. */
  readonly unsafeNoFlush?: boolean; readonly exclude?: (dir: string) => BackupExclusion }

export class ControlRecord implements HighWater {
  readonly dir: string;
  readonly backup: BackupExclusion;
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #maxRequests: number;
  readonly #auditKey: Buffer;
  #depth = 0;

  constructor(dir: string, options: ControlOptions = {}) {
    // A high-water mark that travels with the medium detects nothing, so it must live elsewhere.
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const real = fs.realpathSync(dir);
    for (const v of options.volumeDirs ?? []) {
      const base = fs.existsSync(v) ? fs.realpathSync(v) : path.resolve(v);
      if (real === base || real.startsWith(base + path.sep)) throw new HostError("internal-error", "the control record must not be on a volume device");
    }
    this.dir = real;
    fs.chmodSync(real, 0o700);
    this.backup = (options.exclude ?? excludeFromBackup)(real);
    this.#now = options.now ?? Date.now;
    this.#maxRequests = options.maxRequests ?? 100_000;
    this.#db = new DatabaseSync(path.join(real, "control.db"));
    this.#db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=${options.unsafeNoFlush ? "OFF" : "EXTRA"}; PRAGMA fullfsync=${options.unsafeNoFlush ? "OFF" : "ON"}; PRAGMA foreign_keys=ON; ${SCHEMA}`);
    this.#auditKey = this.secret("audit");
    // Reservations belong to connections of the previous process.
    this.#db.exec("DELETE FROM reservation");
  }
  close(): void { this.#db.close(); }
  #get<T>(sql: string, ...p: SQLInputValue[]): T | undefined { return this.#db.prepare(sql).get(...p) as T | undefined; }
  #all<T>(sql: string, ...p: SQLInputValue[]): T[] { return this.#db.prepare(sql).all(...p) as T[]; }
  #run(sql: string, ...p: SQLInputValue[]): number { return Number(this.#db.prepare(sql).run(...p).changes); }
  tx<T>(work: () => T): T {
    if (this.#depth > 0) return work();
    this.#db.exec("BEGIN IMMEDIATE"); this.#depth++;
    try { const out = work(); this.#db.exec("COMMIT"); return out; } catch (e) { this.#db.exec("ROLLBACK"); throw e; } finally { this.#depth--; }
  }
  /** Generated here, never logged, never on a volume. */
  secret(name: string): Buffer {
    this.#run("INSERT OR IGNORE INTO secret VALUES(?, ?)", name, randomBytes(32));
    return Buffer.from(this.#get<{ value: Uint8Array }>("SELECT value FROM secret WHERE name=?", name)!.value);
  }
  setting(name: string): string | undefined { return this.#get<{ value: string }>("SELECT value FROM setting WHERE name=?", name)?.value; }
  setSetting(name: string, value: string): void { this.#run("INSERT INTO setting VALUES(?, ?) ON CONFLICT(name) DO UPDATE SET value=excluded.value", name, value); }

  // ---- high-water (AWAI-4136)
  read(lineage: string, instance: string): { epoch: number; opens: number } | undefined {
    return this.#get("SELECT epoch, opens FROM high_water WHERE lineage=? AND instance=?", lineage, instance);
  }
  raise(lineage: string, instance: string, epoch: number, opens: number): void {
    this.#run(`INSERT INTO high_water VALUES(?, ?, ?, ?) ON CONFLICT(lineage, instance) DO UPDATE SET epoch=max(epoch, excluded.epoch), opens=max(opens, excluded.opens)`, lineage, instance, epoch, opens);
  }
  saveProbe(device: string, record: Json): void { this.#run("INSERT INTO probe VALUES(?, ?) ON CONFLICT(device) DO UPDATE SET record=excluded.record", device, canonical(record)); }
  probes(): Json[] { return this.#all<{ record: string }>("SELECT record FROM probe ORDER BY device").map((r) => JSON.parse(r.record) as Json); }

  // ---- clients and quota
  /** The host derives the id; a client never names itself. There is no default quota and no "unlimited". */
  registerClient(product: string, signer: string, installId: string, options: { quota: number; view?: Client["view"]; closureSigner?: string }): { id: string; secret: Buffer } {
    if (!Number.isSafeInteger(options.quota) || options.quota <= 0) throw new HostError("internal-error", "a client needs a positive quota");
    const id = sha256Hex(canonical([product, signer, installId])).slice(0, 32);
    this.#run("INSERT INTO client VALUES(?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET view=excluded.view, quota=excluded.quota, signer=excluded.signer",
      id, randomBytes(32), options.view ?? "read-write", options.quota, options.closureSigner ?? null);
    return { id, secret: this.clientSecret(id)! };
  }
  client(id: string): Client | undefined { return this.#get<Client>("SELECT c.id, c.view, c.quota, coalesce(s.signer, c.signer) signer, coalesce(s.n, 0) changes FROM client c LEFT JOIN signer_change s ON s.client=c.id WHERE c.id=?", id); }
  /** Stays above what `registerClient` names, so registering again never brings the old key back. */
  changeSigner(client: string, n: number, signer: string): void { this.#run("INSERT INTO signer_change VALUES(?, ?, ?) ON CONFLICT(client) DO UPDATE SET n=excluded.n, signer=excluded.signer WHERE excluded.n > n", client, n, signer); }
  clientSecret(id: string): Buffer | undefined { const r = this.#get<{ secret: Uint8Array }>("SELECT secret FROM client WHERE id=?", id); return r && Buffer.from(r.secret); }
  used(client: string): number { return this.#get<{ n: number }>("SELECT coalesce(sum(bytes), 0) n FROM member WHERE client=? AND local=1", client)!.n; }
  reserved(client?: string): number {
    return client === undefined ? this.#get<{ n: number }>("SELECT coalesce(sum(bytes), 0) n FROM reservation")!.n
      : this.#get<{ n: number }>("SELECT coalesce(sum(bytes), 0) n FROM reservation WHERE client=?", client)!.n;
  }
  /** Live reservations plus actual use must fit, or nothing is written. */
  reserve(client: string, bytes: number): string {
    return this.tx(() => {
      const quota = this.client(client)!.quota;
      const need = this.used(client) + this.reserved(client) + bytes;
      if (need > quota) throw new HostError("quota-exceeded", `needs ${need} of ${quota} bytes`);
      const id = randomBytes(8).toString("hex");
      this.#run("INSERT INTO reservation VALUES(?, ?, ?)", id, client, bytes);
      return id;
    });
  }
  release(id: string): void { this.#run("DELETE FROM reservation WHERE id=?", id); }

  // ---- membership and pins
  owner(cid: Cid): string | undefined { return this.#get<{ client: string }>("SELECT client FROM member WHERE cid=?", cid)?.client; }
  members(client: string): Cid[] { return this.#all<{ cid: Cid }>("SELECT cid FROM member WHERE client=? ORDER BY cid", client).map((r) => r.cid); }
  addMember(client: string, cid: Cid, bytes: number): void { this.#run("INSERT INTO member VALUES(?, ?, ?, 1) ON CONFLICT(cid) DO UPDATE SET local=1, bytes=excluded.bytes", cid, client, bytes); }
  removeMember(cid: Cid): void { this.#run("DELETE FROM member WHERE cid=?", cid); }
  setLocal(cid: Cid, local: boolean): void { this.#run("UPDATE member SET local=? WHERE cid=?", local ? 1 : 0, cid); }
  isLocal(cid: Cid): boolean { return this.#get<{ local: number }>("SELECT local FROM member WHERE cid=?", cid)?.local === 1; }
  pinOwners(cid: Cid): string[] { return this.#all<{ client: string }>("SELECT client FROM pin WHERE cid=? ORDER BY client", cid).map((r) => r.client); }
  addPin(client: string, cid: Cid): void { this.#run("INSERT OR IGNORE INTO pin VALUES(?, ?)", cid, client); }
  removePin(client: string, cid: Cid): void { this.#run("DELETE FROM pin WHERE cid=? AND client=?", cid, client); }

  // ---- requests (AWAI-4122)
  /**
   * Returns the stored result of a repeated request, or records the acceptance of a new one. The
   * acceptance is durable before any WAL write, so a crash leaves "accepted", which means unknown.
   */
  accept(client: string, id: string, op: string, target: string, payload: string): StoredResult | undefined {
    this.expire();
    const bind = requestBind(client, id);
    const row = this.#row(client, id);
    if (row) {
      if (row.payload !== payload || row.op !== op || row.target !== target) throw new HostError("idempotency-conflict", "this request id was used for something else");
      return this.#result(row);
    }
    if (this.#get("SELECT 1 FROM expired WHERE bind=?", bind)) return { state: "unknown" };
    this.#run("INSERT INTO request(client, id, bind, op, target, payload, received, state) VALUES(?, ?, ?, ?, ?, ?, ?, 'accepted')", client, id, bind, op, target, payload, this.#now());
    return undefined;
  }
  #row(client: string, id: string): RequestRow | undefined { return this.#get<RequestRow>("SELECT * FROM request WHERE client=? AND id=?", client, id); }
  #result(row: RequestRow): StoredResult {
    if (row.state === "committed") return { state: "committed", body: JSON.parse(row.body ?? "{}") as Json, commit: { generation: row.generation!, seq: row.seq! } };
    if (row.state === "failed") return { state: "failed", code: row.code as ErrorCode, reason: (JSON.parse(row.body ?? '""') as string) };
    return { state: "unknown" };
  }
  committed(client: string, id: string, commit: Commit, body: Json): void {
    this.#run("UPDATE request SET state='committed', generation=?, seq=?, body=? WHERE client=? AND id=?", commit.generation, commit.seq, canonical(body), client, id);
  }
  /** What the record must become once the WAL holds this request; read again only after a crash. */
  plan(client: string, id: string, plan: Json): void { this.#run("UPDATE request SET body=? WHERE client=? AND id=? AND state='accepted'", canonical(plan), client, id); }
  /** Only for refusals that are certain to have written nothing to the WAL. */
  failed(client: string, id: string, code: ErrorCode, reason: string): void {
    this.#run("UPDATE request SET state='failed', code=?, body=? WHERE client=? AND id=?", code, JSON.stringify(reason), client, id);
  }
  /** Forgets an acceptance that never reached the WAL, so the same id may be tried again (`busy`). */
  withdraw(client: string, id: string): void { this.#run("DELETE FROM request WHERE client=? AND id=? AND state='accepted'", client, id); }
  status(client: string, id: string): StoredResult {
    this.expire();
    const row = this.#row(client, id);
    if (!row) return { state: "unknown" };
    const result = this.#result(row);
    if (result.state !== "unknown") this.#run("UPDATE request SET answered=coalesce(answered, ?) WHERE client=? AND id=?", this.#now(), client, id);
    return result;
  }
  /** Turns acceptances whose bind is in a complete WAL group into results. The rest stay unknown. */
  settleRecovered(found: readonly RecoveredRequest[], settle: (row: { client: string; id: string; op: string; target: string; plan: Json }) => Json): { settled: number; unmatched: number } {
    return this.tx(() => {
      let settled = 0; let unmatched = 0;
      for (const f of found) {
        const row = this.#get<RequestRow & { client: string; id: string }>("SELECT * FROM request WHERE bind=?", f.bind);
        if (!row) { unmatched++; continue; }
        if (row.state !== "accepted") continue;
        this.committed(row.client, row.id, f, settle({ client: row.client, id: row.id, op: row.op, target: row.target, plan: JSON.parse(row.body ?? "null") as Json }));
        settled++;
      }
      return { settled, unmatched };
    });
  }
  /** 30 days from receipt, or 24 hours after a definite answer, whichever is later; oldest first over the cap. */
  expire(): void {
    const now = this.#now();
    const drop = (where: string, ...p: SQLInputValue[]) => {
      this.#run(`INSERT OR IGNORE INTO expired SELECT bind FROM request WHERE ${where}`, ...p);
      this.#run(`DELETE FROM request WHERE ${where}`, ...p);
    };
    this.tx(() => {
      drop("received <= ? AND (answered IS NULL OR answered <= ?)", now - 30 * DAY, now - DAY);
      const over = this.#get<{ n: number }>("SELECT count(*) n FROM request")!.n - this.#maxRequests;
      if (over > 0) drop("rowid IN (SELECT rowid FROM request ORDER BY received, rowid LIMIT ?)", over);
    });
  }

  // ---- audit: append-only, hash chain plus keyed MAC
  audit(entry: { readonly client: string; readonly op: string; readonly target: string; readonly requestId: string; readonly allowed: boolean; readonly reason: string; readonly grant?: string }): void {
    try {
      const last = this.#get<{ seq: number; mac: string }>("SELECT seq, mac FROM audit ORDER BY seq DESC LIMIT 1");
      const seq = (last?.seq ?? 0) + 1;
      const prev = last?.mac ?? "";
      const body = canonical({ ...entry, at: this.#now() } as Json);
      this.#run("INSERT INTO audit VALUES(?, ?, ?, ?)", seq, prev, body, this.#auditMac(seq, prev, body));
      this.setSetting("audit-head", String(seq));
    } catch (e) {
      throw e instanceof HostError ? e : new HostError("internal-error", "the audit record could not be written, so the operation was refused");
    }
  }
  #auditMac(seq: number, prev: string, body: string): string { return createHmac("sha256", this.#auditKey).update(`${seq}\n${prev}\n${body}`).digest("hex"); }
  audits(): Record<string, Json>[] { return this.#all<{ body: string }>("SELECT body FROM audit ORDER BY seq").map((r) => JSON.parse(r.body) as Record<string, Json>); }
  auditIntact(): boolean {
    let prev = ""; let seq = 0;
    for (const r of this.#all<{ seq: number; prev: string; body: string; mac: string }>("SELECT * FROM audit ORDER BY seq")) {
      if (r.seq !== ++seq || r.prev !== prev || r.mac !== this.#auditMac(r.seq, r.prev, r.body)) return false;
      prev = r.mac;
    }
    return String(seq) === (this.setting("audit-head") ?? "0");
  }

  // ---- eviction grants (AWAI-4140)
  addGrant(grant: EvictionGrant): void {
    if (!(grant.maxCount > 0 && grant.maxBytes > 0 && grant.ops.length > 0 && grant.expires > this.#now())) throw new HostError("eviction-refused", "a grant needs operations, limits and an expiry in the future");
    this.#run("INSERT INTO eviction_grant(id, endpoint, ops, max_count, max_bytes, expires) VALUES(?, ?, ?, ?, ?, ?)", grant.id, grant.endpoint, JSON.stringify(grant.ops), grant.maxCount, grant.maxBytes, grant.expires);
  }
  revokeGrant(id: string): void { this.#run("UPDATE eviction_grant SET revoked=1 WHERE id=?", id); }
  /** Taken before the eviction; a failed eviction stays counted. */
  consumeGrant(id: string, endpoint: string, stage: EvictionStage, bytes: number): void {
    const done = this.#run(`UPDATE eviction_grant SET used_count=used_count+1, used_bytes=used_bytes+? WHERE id=? AND endpoint=? AND revoked=0 AND expires>?
      AND used_count+1<=max_count AND used_bytes+?<=max_bytes AND EXISTS(SELECT 1 FROM json_each(ops) WHERE value=?)`, bytes, id, endpoint, this.#now(), bytes, stage);
    if (done !== 1) throw new HostError("eviction-refused", "the eviction grant is missing, revoked, expired, used up or for something else");
  }
  grantUse(id: string): { count: number; bytes: number } | undefined { const r = this.#get<{ count: number; bytes: number }>("SELECT used_count count, used_bytes bytes FROM eviction_grant WHERE id=?", id); return r && { ...r }; }
}
