// Authorisation, idempotency, quota, pins and eviction in front of one volume (drive-host-ipc.md §4 to §6).
import { refuseSignerChange, type SignerChange } from "./signer-change.mts";
import { canonical, cidSetDigest, HostError, isCid, isRequestId, matchesCid, MAX_BLOCK_BYTES, requestBind, sha256Hex, verifyEd25519, type Cid, type ErrorCode, type Json } from "./canon.mts";
import { ControlRecord, type Client, type EvictionStage, type StoredResult } from "./control.mts";
import { assertPolicySatisfied, type SignedPolicy } from "./retention.mts";
import { Volume, type Commit, type VolumeOptions } from "./volume.mts";

export const SCHEMA_VERSION = 1;
export const EVICTION_ENDPOINT = "local:drive-host";

export interface Floors { readonly meta: number; readonly pack: number }
export interface ServiceOptions extends Omit<VolumeOptions, "highWater" | "onRecovered" | "onProbe" | "leaseKey" | "hostId"> {
  readonly control: ControlRecord;
  readonly floors: Floors;
  /** Largest closure one client may register. Provisional until the 64 GiB profile is measured. */
  readonly maxClosureCids?: number;
  /** Free bytes on the filesystem that holds `dir`. */
  readonly freeBytes: (dir: string) => number;
}
export interface PutBody { readonly path: string; readonly size: number; readonly cid: Cid; readonly sha256: string; readonly e2eePolicy: string }
export interface ClosureBody {
  readonly v: 1; readonly namespaceId: string; readonly rootCid: Cid; readonly epoch: number; readonly mode: "inline" | "chunked"; readonly chunkCount: number;
  readonly membershipDigest: string; readonly digest: string; readonly signer: { readonly keyId: string; readonly alg: "Ed25519" }; readonly signature: string;
  /** Only in the first closure under a new key; `signer` is that key. Its signatures cover the digest, so `closureSigningBytes` does not name it. */
  readonly change?: SignerChange;
}
interface ClosureMove { readonly out: readonly Cid[]; readonly back: readonly (readonly [Cid, number])[]; readonly signer?: readonly [number, string] }
/** Every field that is signed. `mode` and `chunkCount` stop a truncated or swapped chunk list. */
export const closureSigningBytes = (b: Omit<ClosureBody, "signature" | "signer">): string =>
  canonical({ v: b.v, namespaceId: b.namespaceId, rootCid: b.rootCid, epoch: b.epoch, mode: b.mode, chunkCount: b.chunkCount, membershipDigest: b.membershipDigest, digest: b.digest });

/** Refusals that may be retried with the same id, or whose outcome nobody knows. Everything else is stored as failed. */
const RETRY: ReadonlySet<ErrorCode> = new Set(["busy", "internal-error"]);

export class DriveService {
  readonly volume: Volume;
  readonly control: ControlRecord;
  readonly recovery: { settled: number; unmatched: number } = { settled: 0, unmatched: 0 };
  readonly #o: ServiceOptions;

  constructor(options: ServiceOptions) {
    this.#o = options;
    this.control = options.control;
    this.volume = Volume.open({
      ...options, hostId: sha256Hex(this.control.secret("host-id")).slice(0, 32), leaseKey: this.control.secret("lease"), highWater: this.control,
      onProbe: (r) => this.control.saveProbe(r.deviceId, r as unknown as Json),
      onRecovered: (found, volume) => Object.assign(this.recovery, this.control.settleRecovered(found, (row) => this.#settle(row, volume))),
    });
  }
  /** Membership and pins follow the WAL: redo what the crash cut off between the commit and the record. */
  #settle(row: { client: string; op: string; target: string; plan: Json }, volume: Volume): Json {
    if (row.op === "put") {
      const { cid, size } = JSON.parse(row.target) as { cid: Cid; size: number };
      this.control.addMember(row.client, cid, size);
      return { epoch: volume.status().epoch, membershipDigest: this.membershipDigest(row.client) };
    }
    if (row.op === "pin") this.control.addPin(row.client, row.target);
    if (row.op === "unpin") this.control.removePin(row.client, row.target);
    if (row.op === "evict") { const { cid, stage } = JSON.parse(row.target) as { cid: Cid; stage: EvictionStage }; if (stage === "stage2") this.control.setLocal(cid, false); }
    if (row.op === "set-closure") this.#moveMembers(row.client, row.plan as unknown as ClosureMove);
    return {};
  }
  /** Content and closure never overlap: new nodes leave the membership, former nodes return to it. */
  #moveMembers(client: string, move: ClosureMove): void {
    for (const cid of move.out) this.control.removeMember(cid);
    for (const [cid, bytes] of move.back) this.control.addMember(client, cid, bytes);
    if (move.signer) this.control.changeSigner(client, ...move.signer);
  }
  #now(): number { return (this.#o.now ?? Date.now)(); }
  membershipDigest(client: string): string { return cidSetDigest(this.control.members(client)); }

  /**
   * Runs one changing operation once per (client, request id). The acceptance is durable before the
   * WAL write and the result before the answer, so a lost answer never causes a second commit.
   */
  #once(clientId: string, requestId: string, op: string, target: string, payload: string, work: (bind: string) => { commit: Commit; body: Json; after?: () => void }): StoredResult {
    const client = this.#client(clientId);
    if (!isRequestId(requestId)) throw new HostError("unauthorized", "a request id is 16 to 32 random bytes");
    let known: StoredResult | undefined;
    try {
      // The audit entry is part of the acceptance: what cannot be recorded is not done.
      known = this.control.tx(() => {
        const stored = this.control.accept(clientId, requestId, op, target, payload);
        if (!stored) this.#audit(clientId, op, target, requestId, true, "accepted");
        return stored;
      });
    } catch (e) {
      this.#audit(clientId, op, target, requestId, false, (e as HostError).code ?? "internal-error");
      throw e;
    }
    if (known) return known;
    try {
      if (client.view === "read-only") throw new HostError("read-only", "this client may only read");
      this.volume.assertWritable();
      const { commit, body, after } = work(requestBind(clientId, requestId));
      return this.control.tx(() => {
        after?.();
        const done = typeof body === "object" && body !== null && !Array.isArray(body) ? { ...body, ...(op === "put" || op === "set-closure" ? { epoch: this.volume.status().epoch, membershipDigest: this.membershipDigest(clientId) } : {}) } : body;
        this.control.committed(clientId, requestId, commit, done);
        this.#audit(clientId, op, target, requestId, true, "ok");
        return { state: "committed", body: done, commit } as const;
      });
    } catch (e) {
      const error = e instanceof HostError ? e : new HostError("internal-error", (e as Error).message);
      if (error.code === "commit-unknown") return { state: "unknown" };
      // A failure after the WAL write keeps the acceptance: the next open settles it from the WAL.
      if (error.code === "busy") this.control.withdraw(clientId, requestId);
      if (RETRY.has(error.code)) throw error;
      this.control.tx(() => { this.control.failed(clientId, requestId, error.code, error.reason); this.#audit(clientId, op, target, requestId, false, error.code); });
      return { state: "failed", code: error.code, reason: error.reason };
    }
  }
  #client(id: string): Client {
    const client = this.control.client(id);
    if (!client) throw new HostError("unauthorized", "unknown client");
    return client;
  }
  #audit(client: string, op: string, target: string, requestId: string, allowed: boolean, reason: string, grant?: string): void {
    this.control.audit({ client, op, target, requestId, allowed, reason, ...(grant === undefined ? {} : { grant }) });
  }
  /** Room on each device after this write, or `no-space`. Nothing is deleted to make room. */
  #assertFloor(bytes: number): void {
    const { metaDir, packDir } = this.#o;
    const pending = this.control.reserved();
    if (this.#o.freeBytes(metaDir) < this.#o.floors.meta) throw new HostError("no-space", "the metadata device is at its floor");
    if (this.#o.freeBytes(packDir) - Math.max(bytes, pending) < this.#o.floors.pack) throw new HostError("no-space", "the pack device is at its floor");
  }

  // ---- operations
  put(clientId: string, requestId: string, body: PutBody, received: Uint8Array): StoredResult {
    if (!isCid(body.cid) || !Number.isSafeInteger(body.size) || body.size < 0 || typeof body.path !== "string") throw new HostError("cid-mismatch", "malformed put");
    const target = canonical({ cid: body.cid, size: body.size, path: body.path });
    const payload = sha256Hex(canonical({ target, sha256: body.sha256, bytes: sha256Hex(received) }));
    return this.#once(clientId, requestId, "put", target, payload, (bind) => {
      if (body.size > MAX_BLOCK_BYTES || received.length > MAX_BLOCK_BYTES) throw new HostError("too-large", "block exceeds 262,144 bytes");
      if (received.length !== body.size) throw new HostError("cid-mismatch", `declared ${body.size} bytes, received ${received.length}`);
      if (!matchesCid(body.cid, received) || body.sha256 !== body.cid.slice(8)) throw new HostError("cid-mismatch", "the bytes do not hash to the declared CID");
      const owner = this.control.owner(body.cid);
      if (this.volume.inClosure(body.cid) || (owner !== undefined && owner !== clientId)) throw new HostError("closure-conflict", "the CID belongs to a closure or to another client");
      const extra = this.control.isLocal(body.cid) ? 0 : body.size;
      const reservation = this.control.reserve(clientId, extra);
      try {
        if (extra > 0) this.#assertFloor(extra);
        const commit = this.volume.put(body.cid, received, bind);
        return { commit, body: {}, after: () => this.control.addMember(clientId, body.cid, body.size) };
      } finally { this.control.release(reservation); }
    });
  }
  /** Only the caller's own content or closure nodes. */
  get(clientId: string, cid: Cid): Buffer {
    this.#client(clientId);
    if (!this.#owns(clientId, cid)) throw new HostError("unauthorized", "the CID is outside this client's namespace");
    return this.volume.read(cid);
  }
  #owns(clientId: string, cid: Cid): boolean { return isCid(cid) && (this.control.owner(cid) === clientId || this.volume.closureCids(clientId).includes(cid)); }

  pin(clientId: string, requestId: string, cid: Cid, on: boolean): StoredResult {
    const op = on ? "pin" : "unpin";
    return this.#once(clientId, requestId, op, cid, sha256Hex(`${op}\n${cid}`), (bind) => {
      if (this.volume.inClosure(cid)) throw new HostError("closure-conflict", "closure nodes are always kept and are not pinned");
      if (this.control.owner(cid) !== clientId) throw new HostError("closure-unknown", "the CID is not in this client's membership");
      return { commit: this.volume.note(bind), body: {}, after: () => { if (on) this.control.addPin(clientId, cid); else this.control.removePin(clientId, cid); } };
    });
  }

  /**
   * stage1: a copy in cache/. stage2: a sealed block, by a repack, with a verifier record and a grant.
   * A block that is only in packs/ is never removed by stage1, and no pack is ever cut in place.
   */
  evict(clientId: string, requestId: string, cid: Cid, stage: "stage1" | "stage2", evidence: { policy?: SignedPolicy; grant?: string } = {}): StoredResult {
    const target = canonical({ cid, stage });
    return this.#once(clientId, requestId, "evict", target, sha256Hex(canonical({ target, evidence: evidence as unknown as Json })), (bind) => {
      this.#assertEvictable(clientId, cid);
      if (stage === "stage1") {
        if (!this.volume.isCached(cid)) throw new HostError("eviction-refused", "not in cache/; sealed packs are not evicted in part");
        const commit = this.volume.note(bind);
        const freed = this.volume.cacheEvict(cid);
        return { commit, body: { freed } };
      }
      if (!this.volume.isPacked(cid)) throw new HostError("eviction-refused", "the block is not in a sealed pack");
      assertPolicySatisfied(cid, evidence.policy, this.control.setting("verifier-key"), this.#now());
      const size = this.volume.size(cid)!;
      this.#consume(clientId, requestId, evidence.grant, "stage2", cid, size);
      const { commit, packs } = this.volume.repack([cid], bind);
      return { commit, body: { freed: size, packs }, after: () => { this.control.setLocal(cid, false); if (this.volume.isCached(cid)) this.volume.cacheEvict(cid); } };
    });
  }
  #assertEvictable(clientId: string, cid: Cid): void {
    if (this.volume.inClosure(cid)) throw new HostError("eviction-refused", "closure nodes are never evicted");
    if (this.control.owner(cid) !== clientId) throw new HostError("closure-unknown", "the CID is not in this client's membership");
    const pins = this.control.pinOwners(cid);
    if (pins.some((p) => p !== clientId)) throw new HostError("unauthorized", "another client has pinned this block");
    if (pins.length > 0) throw new HostError("eviction-refused", "the block is pinned");
  }
  #consume(clientId: string, requestId: string, grant: string | undefined, stage: EvictionStage, cid: Cid, bytes: number): void {
    if (!grant) throw new HostError("eviction-refused", "no eviction grant");
    this.control.tx(() => { this.control.consumeGrant(grant, EVICTION_ENDPOINT, stage, bytes); this.#audit(clientId, "evict-grant", cid, requestId, true, stage, grant); });
  }
  /**
   * Keeps cache/ under `maxBytes`, oldest first. Copies in cache/ can be fetched again, so this needs
   * no grant. Closure nodes, pinned blocks and blocks that no client owns are left alone.
   */
  trimCache(maxBytes: number): Cid[] {
    const cached = this.volume.cached();
    let total = cached.reduce((n, c) => n + c.bytes, 0);
    const evicted: Cid[] = [];
    for (const { cid, bytes } of cached) {
      if (total <= maxBytes) break;
      if (this.volume.inClosure(cid) || this.control.pinOwners(cid).length > 0) continue;
      this.#audit("host", "trim-cache", cid, "", true, "least recently used");
      this.volume.cacheEvict(cid);
      total -= bytes; evicted.push(cid);
    }
    return evicted;
  }
  /** Stage 3: unattended, sealed blocks only, always under one grant. Stops at the first refusal of the grant. */
  evictUnattended(grant: string, policy: SignedPolicy | undefined, candidates: readonly Cid[]): { evicted: Cid[]; stopped: string | null } {
    const evicted: Cid[] = [];
    for (const cid of candidates) {
      try {
        const owner = this.control.owner(cid);
        if (!owner) continue;
        this.#assertEvictable(owner, cid);
        if (!this.volume.isPacked(cid)) continue;
        assertPolicySatisfied(cid, policy, this.control.setting("verifier-key"), this.#now());
        this.#consume(owner, "", grant, "stage3", cid, this.volume.size(cid)!);
        this.volume.repack([cid]);
        this.control.setLocal(cid, false);
        evicted.push(cid);
      } catch (e) {
        const error = e as HostError;
        if (error.reason?.startsWith("the eviction grant") || error.reason?.endsWith("unknown")) return { evicted, stopped: error.reason };
        if (error.code !== "eviction-refused" && error.code !== "unauthorized") throw e;
      }
    }
    return { evicted, stopped: null };
  }

  setClosure(clientId: string, requestId: string, body: ClosureBody, cids: readonly Cid[]): StoredResult {
    const target = canonical({ namespaceId: body.namespaceId, epoch: body.epoch, digest: body.digest });
    return this.#once(clientId, requestId, "set-closure", target, sha256Hex(canonical(body as unknown as Json)), (bind) => {
      const client = this.#client(clientId);
      if (body.v !== 1 || body.namespaceId !== clientId) throw new HostError("closure-unknown", "the namespace is not this client's");
      if (cids.length > (this.#o.maxClosureCids ?? 1_000_000)) throw new HostError("closure-too-large", "too many closure nodes");
      const current = this.volume.closures().get(clientId);
      if (client.signer && body.change) {
        const { n, from } = body.change;
        const refused = refuseSignerChange({ signer: client.signer, n: client.changes, epoch: current?.epoch ?? 0 }, { space: clientId, n, from, to: body.signer?.keyId ?? "", root: body.rootCid, epoch: body.epoch, digest: body.digest }, body.change);
        if (refused) throw new HostError(refused.code, refused.reason);
      }
      const signer = client.signer && body.change ? body.signer?.keyId : client.signer;
      if (!signer || body.signer?.keyId !== signer || !verifyEd25519(signer, closureSigningBytes(body), body.signature)) throw new HostError("closure-bad-signature", "the closure signature does not verify");
      if (cids.some((c, i) => !isCid(c) || (i > 0 && cids[i - 1]! >= c)) || cidSetDigest(cids) !== body.digest || !cids.includes(body.rootCid)) throw new HostError("closure-digest-mismatch", "the closure list does not match its digest or lacks the root");
      if (body.epoch <= (current?.epoch ?? 0)) throw new HostError("closure-stale", `the current epoch is ${current?.epoch ?? 0}`);
      if (body.membershipDigest !== this.membershipDigest(clientId)) throw new HostError("closure-digest-mismatch", "the membership has changed");
      const old = new Set(this.volume.closureCids(clientId));
      for (const cid of cids) {
        if (old.has(cid)) continue;
        const owner = this.control.owner(cid);
        if (this.volume.inClosure(cid) || (owner !== undefined && owner !== clientId)) throw new HostError("closure-conflict", "the CID belongs to another client");
        if (owner === undefined) throw new HostError("closure-unknown", "a closure node was never stored");
        if (this.control.pinOwners(cid).length > 0) throw new HostError("closure-conflict", "unpin the block before it joins the closure");
      }
      const next = new Set(cids);
      const move: ClosureMove = { out: cids.filter((c) => !old.has(c)), back: [...old].filter((c) => !next.has(c)).map((c) => [c, this.volume.read(c).length] as const), ...(body.change ? { signer: [body.change.n, signer] as const } : {}) };
      this.control.plan(clientId, requestId, move as unknown as Json);
      const commit = this.volume.setClosure(clientId, body.rootCid, body.epoch, cids, bind);
      return { commit, body: {}, after: () => this.#moveMembers(clientId, move) };
    });
  }
  commitStatus(clientId: string, requestId: string): StoredResult { this.#client(clientId); return this.control.status(clientId, requestId); }
}
