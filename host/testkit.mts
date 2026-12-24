// Fixtures on temporary directories. No real device, no real key, no network.
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canonical, cidOf, cidSetDigest, sha256Hex, type Cid, type Json } from "./canon.mts";
import { excludeFromBackup } from "./backup-exclusion.mts";
import { ControlRecord, type ControlOptions } from "./control.mts";
import type { PolicyRecord, RetainedCopy, SignedPolicy } from "./retention.mts";
import { closureSigningBytes, DriveService, type ClosureBody, type ServiceOptions } from "./service.mts";
import { Volume } from "./volume.mts";

// Crashes are injected by hand here, so real flushes only cost time. processes.test.mts uses the real ones.
fs.fsyncSync = () => {};
const exclude = (dir: string) => excludeFromBackup(dir, "test");
export const fast: ControlOptions = { unsafeNoFlush: true, exclude };

export const rid = (): string => randomBytes(32).toString("hex");
export const publicHex = (key: KeyObject): string => (key.export({ format: "der", type: "spki" }) as Buffer).subarray(-32).toString("hex");
export const block = (text: string, size = 1000): Buffer => Buffer.alloc(size, `${text}|`);

export class Bench {
  readonly root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "adh-"));
  readonly meta = path.join(this.root, "meta");
  readonly pack = path.join(this.root, "usb");
  readonly controlDir = path.join(this.root, "control");
  now = Date.UTC(2026, 11, 25);
  free: Record<string, number> = {};
  readonly owner = generateKeyPairSync("ed25519");
  readonly verifier = generateKeyPairSync("ed25519");
  control!: ControlRecord;
  service!: DriveService;
  constructor() { for (const d of [this.meta, this.pack]) fs.mkdirSync(d); Volume.create(this.meta, this.pack, "local-meta"); }
  start(options: Partial<ServiceOptions> = {}, control: ControlOptions = {}): this {
    this.control = new ControlRecord(this.controlDir, { ...fast, now: () => this.now, volumeDirs: [this.meta, this.pack], ...control });
    this.control.setSetting("verifier-key", publicHex(this.verifier.publicKey));
    this.service = new DriveService({
      metaDir: this.meta, packDir: this.pack, bootId: randomBytes(4).toString("hex"), control: this.control, floors: { meta: 0, pack: 0 },
      freeBytes: (dir) => this.free[dir] ?? 1e12, now: () => this.now, fsTypes: { meta: "apfs", pack: "apfs" }, ...options,
    });
    return this;
  }
  /** The process died: the kernel drops the lock, nothing is released or closed in order. */
  crash(): this { const v = this.service.volume as unknown as { close(): void; degrade(r: string): void }; v.degrade("crash"); v.close(); this.control.close(); return this; }
  stop(): this { this.service.volume.close(); this.control.close(); return this; }
  dispose(): void { fs.rmSync(this.root, { recursive: true, force: true }); }
  client(product = "drive", quota = 10_000_000, view: "read-write" | "read-only" = "read-write"): string {
    return this.control.registerClient(product, "signer", "install", { quota, view, closureSigner: publicHex(this.owner.publicKey) }).id;
  }
  put(client: string, bytes: Buffer, id = rid(), over: Partial<{ cid: Cid; size: number }> = {}) {
    const cid = over.cid ?? cidOf(bytes);
    return this.service.put(client, id, { path: "opaque", size: over.size ?? bytes.length, cid, sha256: cid.slice(8), e2eePolicy: "client-sealed" }, bytes);
  }
  closure(client: string, epoch: number, cids: readonly Cid[], root: Cid, change: Partial<ClosureBody> = {}, id = rid()) {
    const sorted = [...cids].sort();
    const body = { v: 1 as const, namespaceId: client, rootCid: root, epoch, mode: "inline" as const, chunkCount: 0, membershipDigest: this.service.membershipDigest(client), digest: cidSetDigest(sorted) };
    const signature = sign(null, Buffer.from(closureSigningBytes(body)), this.owner.privateKey).toString("hex");
    return this.service.setClosure(client, id, { ...body, signer: { keyId: publicHex(this.owner.publicKey), alg: "Ed25519" }, signature, ...change }, sorted);
  }
  policy(inventory: readonly Cid[], change: Partial<PolicyRecord> = {}): SignedPolicy {
    const until = this.now + 30 * 86_400_000;
    const lock = { versionId: "v1", mode: "COMPLIANCE", until };
    const record: PolicyRecord = {
      kind: "policy-satisfied", observedAt: this.now, validUntil: this.now + 3_600_000, retentionUntil: until, inventory,
      copies: [{ role: "operator-archive", storeClass: 1, failureDomain: "a", lock }, { role: "provider-node", storeClass: 2, failureDomain: "b", lock }] satisfies RetainedCopy[], ...change,
    };
    return { record, signature: sign(null, Buffer.from(canonical(record as unknown as Json)), this.verifier.privateKey).toString("hex") };
  }
  grant(maxCount = 100, maxBytes = 1e9, ops: ("stage2" | "stage3")[] = ["stage2", "stage3"], expires = this.now + 600_000): string {
    const id = rid();
    this.control.addGrant({ id, endpoint: "local:drive-host", ops, maxCount, maxBytes, expires });
    return id;
  }
}
/** Every file below `dir` with its digest: proves that a refusal changed nothing. */
export function tree(dir: string): string {
  if (!fs.existsSync(dir)) return "absent";
  return fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).sort().map((f) => { const p = path.join(dir, f); return fs.statSync(p).isFile() ? `${f}:${sha256Hex(fs.readFileSync(p))}` : f; }).join("\n");
}
