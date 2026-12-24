// The hosted-file volume: the one module that opens device directories (drive-host-ipc.md §1.1).
//
// Follows awai-disk-format.md §4 to §6 for layout, ordering, lease and recovery. The byte layout of
// v2 is fixed by step DF1, which is still open, so these files carry the format name
// `awai.disk.otehon-host.v0` and are not claimed to be Awai Disk Format v2.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { canonical, HostError, isCid, isId16, matchesCid, MAX_BLOCK_BYTES, sha256, sha256Hex, type Cid, type Json } from "./canon.mts";
import { ProcessLock, readIfPresent, replaceFile, syncDir } from "./durable.mts";
import { probe, worstGrade, type Grade, type ProbeRecord, type Profile, type Role } from "./fs-probe.mts";

const FORMAT = "awai.disk.otehon-host.v0";
const LABEL = "AWAI-DISK";
const MAX_PACK_BYTES = 16 * 1024 * 1024;
const LEASE_MS = 60_000;
const ZERO = "0".repeat(64);

export type State = "ok" | "degraded-pack-absent" | "volume-absent" | "read-only" | "stopped";
export type StopKind = "fork" | "recovery" | "device-set" | "rollback" | "filesystem" | "fenced";
interface Label { readonly format: string; readonly lineage: string; readonly deviceId: string; readonly role: Role; readonly profile: Profile }
interface Where { readonly at: "seg" | "pack"; readonly id: string; readonly off: number; readonly len: number }
export interface ClosureRecord { readonly root: Cid; readonly epoch: number; readonly set: string }
interface Lease { readonly host: string; readonly boot: string; readonly epoch: number; readonly opens: number; readonly expiry: number; readonly state: "held" | "released" }
interface Root {
  readonly format: string; readonly lineage: string; readonly instance: string; readonly profile: Profile; readonly packDevice: string;
  readonly generation: number; readonly epoch: number; readonly prev: string; readonly checkpoint: string;
  readonly walSeq: number; readonly walPrev: string;
}
interface Snapshot { readonly blocks: Readonly<Record<Cid, readonly [string, string, number, number]>>; readonly closures: Readonly<Record<string, ClosureRecord>>; readonly retired: readonly string[] }
type Op =
  | { readonly op: "put"; readonly cid: Cid; readonly seg: string; readonly off: number; readonly len: number }
  | { readonly op: "seal"; readonly packs: readonly { readonly id: string; readonly blocks: readonly (readonly [Cid, number, number])[] }[]; readonly dropped: readonly Cid[] }
  | { readonly op: "closure"; readonly ns: string; readonly root: Cid; readonly epoch: number; readonly set: string; readonly moved: readonly Cid[]; readonly back: readonly { readonly cid: Cid; readonly seg: string; readonly off: number; readonly len: number }[] }
  | { readonly op: "replace-pack"; readonly device: string; readonly lost: readonly Cid[] }
  | { readonly op: "note" };
export interface Commit { readonly generation: number; readonly seq: number }
export interface RecoveredRequest extends Commit { readonly bind: string }

export interface HighWater {
  read(lineage: string, instance: string): { readonly epoch: number; readonly opens: number } | undefined;
  raise(lineage: string, instance: string, epoch: number, opens: number): void;
}

export interface VolumeOptions {
  readonly metaDir: string;
  readonly packDir: string;
  /** Defaults to <meta>/cache, so cached blocks stay readable while the pack device is away. */
  readonly cacheDir?: string;
  readonly hostId: string;
  readonly bootId: string;
  readonly leaseKey: Uint8Array;
  readonly highWater: HighWater;
  /** Requests found in complete groups; the host persists their results before the recovery checkpoint. */
  readonly onRecovered?: (requests: readonly RecoveredRequest[], volume: Volume) => void;
  readonly onProbe?: (record: ProbeRecord) => void;
  readonly now?: () => number;
  /** Test seams. */
  readonly fsTypes?: Partial<Record<Role, string>>;
  readonly primitive?: string;
  readonly fault?: (point: "segment" | "wal-before-sync" | "wal-after-sync" | "seal-before-wal") => void;
}

// ---- WAL frame: magic | version | type | length | seq | generation | epoch | prev | payload | digest
const MAGIC = Buffer.from("AWH0");
const HEAD = 4 + 1 + 1 + 4 + 8 + 8 + 8 + 32;
interface Frame extends Commit { readonly epoch: number; readonly prev: string; readonly payload: Buffer; readonly digest: string; readonly end: number }
function encodeFrame(seq: number, generation: number, epoch: number, prev: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(HEAD);
  MAGIC.copy(head); head[4] = 0; head[5] = 1;
  head.writeUInt32BE(payload.length, 6);
  head.writeBigUInt64BE(BigInt(seq), 10); head.writeBigUInt64BE(BigInt(generation), 18); head.writeBigUInt64BE(BigInt(epoch), 26);
  Buffer.from(prev, "hex").copy(head, 34);
  const body = Buffer.concat([head, payload]);
  return Buffer.concat([body, sha256(body)]);
}
function decodeFrame(bytes: Buffer, at: number): Frame | undefined {
  if (at + HEAD + 32 > bytes.length || !bytes.subarray(at, at + 4).equals(MAGIC) || bytes[at + 4] !== 0 || bytes[at + 5] !== 1) return undefined;
  const end = at + HEAD + bytes.readUInt32BE(at + 6);
  if (end + 32 > bytes.length || !sha256(bytes.subarray(at, end)).equals(bytes.subarray(end, end + 32))) return undefined;
  return {
    seq: Number(bytes.readBigUInt64BE(at + 10)), generation: Number(bytes.readBigUInt64BE(at + 18)), epoch: Number(bytes.readBigUInt64BE(at + 26)),
    prev: bytes.toString("hex", at + 34, at + 66), payload: bytes.subarray(at + HEAD, end), digest: bytes.toString("hex", end, end + 32), end: end + 32,
  };
}

// ---- Pack: indexless CARv2 around a CARv1 payload with no roots
const CAR2_PRAGMA = Buffer.from("0aa16776657273696f6e02", "hex");
const CAR1_HEAD = Buffer.from("11a265726f6f7473806776657273696f6e01", "hex");
const varint = (n: number): Buffer => { const out: number[] = []; while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128); } out.push(n); return Buffer.from(out); };
export function encodePack(blocks: readonly { readonly cid: Cid; readonly bytes: Uint8Array }[]): { bytes: Buffer; index: [Cid, number, number][] } {
  const parts: Buffer[] = [CAR1_HEAD];
  const index: [Cid, number, number][] = [];
  let at = CAR2_PRAGMA.length + 40 + CAR1_HEAD.length;
  for (const { cid, bytes } of blocks) {
    const head = Buffer.concat([varint(36 + bytes.length), Buffer.from(cid, "hex")]);
    parts.push(head, Buffer.from(bytes));
    index.push([cid, at + head.length, bytes.length]);
    at += head.length + bytes.length;
  }
  const data = Buffer.concat(parts);
  const header = Buffer.alloc(40);
  header.writeBigUInt64LE(BigInt(CAR2_PRAGMA.length + 40), 16);
  header.writeBigUInt64LE(BigInt(data.length), 24);
  return { bytes: Buffer.concat([CAR2_PRAGMA, header, data]), index };
}

const json = <T,>(bytes: Uint8Array): T => JSON.parse(Buffer.from(bytes).toString("utf8")) as T;
const readLabel = (dir: string): Label | undefined => { const b = readIfPresent(path.join(dir, LABEL)); return b && json<Label>(b); };

export class Volume {
  readonly lineage: string;
  readonly instance: string;
  readonly #o: VolumeOptions;
  readonly #lock: ProcessLock;
  readonly #cacheDir: string;
  #packDevice = "";
  #grade: Grade = "C";
  #gradeReason = "not probed";
  #stop: { kind: StopKind; reason: string } | undefined;
  #ejected = false;
  #epoch = 0;
  #opens = 0;
  #generation = 0;
  #slot = 0;
  #rootDigest = ZERO;
  #seq = 0;
  #walPrev = ZERO;
  #walFile = "";
  #blocks = new Map<Cid, Where>();
  #closures = new Map<string, ClosureRecord>();
  #closureSets = new Map<string, ReadonlySet<Cid>>();
  #retired = new Set<string>();
  #seg: { id: string; size: number } | undefined;
  #packVerified = false;

  private constructor(options: VolumeOptions, lock: ProcessLock, lineage: string, instance: string) {
    this.#o = options; this.#lock = lock; this.lineage = lineage; this.instance = instance;
    this.#cacheDir = options.cacheDir ?? path.join(options.metaDir, "cache");
  }

  // ---- create and identify
  static create(metaDir: string, packDir: string, profile: Profile, lineage = randomBytes(16).toString("hex")): { lineage: string; instance: string } {
    if (profile !== "local-meta") throw new HostError("stopped", "Portable-USB needs the encrypted container (AWAI-4124), which does not exist yet");
    if (!isId16(lineage)) throw new HostError("internal-error", "lineage must be 16 bytes");
    for (const dir of [metaDir, packDir]) {
      if (!fs.existsSync(dir)) throw new HostError("volume-absent", `device directory missing: ${dir}`);
      if (readLabel(dir)) throw new HostError("busy", `device already labelled: ${dir}`);
    }
    const instance = randomBytes(16).toString("hex");
    const packDevice = randomBytes(16).toString("hex");
    for (const d of ["wal", "state", "closure", "orphan", "cache"]) fs.mkdirSync(path.join(metaDir, d), { recursive: true, mode: 0o700 });
    writePackLabel(packDir, { format: FORMAT, lineage, deviceId: packDevice, role: "pack", profile });
    const empty: Snapshot = { blocks: {}, closures: {}, retired: [] };
    const checkpoint = writeState(metaDir, empty as unknown as Json);
    const root: Root = { format: FORMAT, lineage, instance, profile, packDevice, generation: 1, epoch: 0, prev: ZERO, checkpoint, walSeq: 1, walPrev: ZERO };
    writeSlot(metaDir, 0, root);
    replaceFile(path.join(metaDir, LABEL), Buffer.from(canonical({ format: FORMAT, lineage, deviceId: randomBytes(16).toString("hex"), role: "meta", profile })));
    return { lineage, instance };
  }

  static identify(metaDir: string): { lineage: string; instance: string } {
    const root = readSlots(metaDir).valid[0]?.root;
    if (!root) throw new HostError("volume-absent", "no readable volume in the metadata directory");
    return { lineage: root.lineage, instance: root.instance };
  }

  /** Throws `busy` when a live process owns the volume; any other failure returns a `stopped` volume. */
  static open(options: VolumeOptions): Volume {
    const id = Volume.identify(options.metaDir);
    const lock = ProcessLock.tryAcquire(path.join(options.metaDir, "lock"));
    if (!lock) throw new HostError("busy", "another process has this volume open");
    const volume = new Volume(options, lock, id.lineage, id.instance);
    try { volume.#open(); } catch (e) {
      if (e instanceof HostError && e.code === "busy") { lock.release(); throw e; }
      if (!volume.#stop) volume.#halt("recovery", (e as Error).message);
    }
    return volume;
  }

  #now(): number { return (this.#o.now ?? Date.now)(); }
  #halt(kind: StopKind, reason: string): void { this.#stop ??= { kind, reason }; }
  #meta(...p: string[]): string { return path.join(this.#o.metaDir, ...p); }
  #pack(...p: string[]): string { return path.join(this.#o.packDir, ...p); }

  #open(): void {
    const label = readLabel(this.#o.metaDir);
    const slots = readSlots(this.#o.metaDir);
    const newest = slots.valid[0];
    if (!label || !newest) return this.#halt("recovery", "no valid label or root slot");
    if (slots.valid.length === 2 && slots.valid[1]!.root.prev === newest.root.prev) return this.#halt("fork", "two root slots name the same previous root");
    if (slots.valid.length === 2 && newest.root.prev !== slots.valid[1]!.digest) return this.#halt("recovery", "root slots are not consecutive");
    // One slot is normal only for a new volume, or when the other one was being replaced (it is damaged then).
    if (slots.valid.length === 1 && newest.root.generation > 2 && !slots.damaged) return this.#halt("recovery", "a root slot is missing");
    const root = newest.root;
    if (slots.valid.some((s) => s.root.format !== FORMAT)) return this.#halt("recovery", "a root slot has a format this program does not know");
    if (root.lineage !== label.lineage || root.profile !== label.profile || label.format !== FORMAT) return this.#halt("device-set", "label and root disagree");
    this.#packDevice = root.packDevice;

    // Lease and high-water, before anything is written (§4.5, §4.6, §21.6).
    const leaseBytes = readIfPresent(this.#meta("lease"));
    const old = leaseBytes && this.#readLease(leaseBytes);
    if (leaseBytes && !old) return this.#halt("recovery", "lease MAC does not verify");
    if (old && old.state === "held" && old.host !== this.#o.hostId && old.expiry > this.#now()) throw new HostError("busy", "another host holds a lease that has not expired");
    const seen = { epoch: Math.max(root.epoch, old?.epoch ?? 0), opens: old?.opens ?? 0 };
    const high = this.#o.highWater.read(this.lineage, this.instance);
    if (high && (seen.epoch < high.epoch || seen.opens < high.opens)) {
      return this.#halt("rollback", `this device has already seen epoch ${high.epoch} and open ${high.opens}; the medium shows ${seen.epoch} and ${seen.opens}`);
    }
    if (!this.#probe()) return;

    this.#generation = root.generation; this.#slot = newest.slot; this.#rootDigest = newest.digest;
    const snapshot = this.#loadState<Snapshot>(root.checkpoint);
    for (const [cid, [at, id, off, len]] of Object.entries(snapshot.blocks)) this.#blocks.set(cid, { at: at as "seg" | "pack", id, off, len });
    for (const [ns, c] of Object.entries(snapshot.closures)) this.#setClosure(ns, c);
    for (const f of snapshot.retired) this.#retired.add(f);
    const recovered = this.#replay(root);
    if (this.#stop) return;
    if (this.#grade === "C") return; // readable, but no epoch, no lease, no checkpoint

    this.#epoch = seen.epoch + 1; this.#opens = seen.opens + 1;
    this.#writeLease("held", leaseBytes);
    this.#o.highWater.raise(this.lineage, this.instance, this.#epoch, this.#opens);
    if (this.packPresent()) this.#verifyPackDevice();
    if (this.#stop) return;
    this.#o.onRecovered?.(recovered, this); // results are durable before the groups are folded away (§11.1 (i))
    this.checkpoint();
  }

  #probe(): boolean {
    const grades: Grade[] = [];
    const reasons: string[] = [];
    const roles: [Role, string][] = [["meta", this.#o.metaDir]];
    if (this.packPresent()) roles.push(["pack", this.#o.packDir]);
    for (const [role, dir] of roles) {
      try {
        const fsType = this.#o.fsTypes?.[role];
        const record = probe(dir, {
          deviceId: readLabel(dir)!.deviceId, role, profile: "local-meta", now: () => this.#now(),
          ...(fsType === undefined ? {} : { fsType }), ...(this.#o.primitive === undefined ? {} : { primitive: this.#o.primitive }),
        });
        this.#o.onProbe?.(record);
        grades.push(record.grade); reasons.push(`${role}: ${record.reason}`);
      } catch (e) { this.#halt("filesystem", (e as HostError).reason ?? (e as Error).message); return false; }
    }
    this.#grade = worstGrade(grades); this.#gradeReason = reasons.join("; ");
    return true;
  }

  /** A failed sync, a read-only remount or a failed probe stops writing at once; nothing raises the grade by itself. */
  degrade(reason: string): void { this.#grade = "C"; this.#gradeReason = reason; }
  reprobe(): Grade {
    const before = this.#epoch;
    this.#probe();
    if (before === 0 && this.#grade !== "C") this.#grade = "C"; // never became the writer: reopen instead
    return this.#grade;
  }

  // ---- lease
  #mac(body: Json): string { return createHmac("sha256", this.#o.leaseKey).update(canonical(body)).digest("hex"); }
  #readLease(bytes: Buffer): Lease | undefined {
    try {
      const { mac, ...body } = json<Lease & { mac: string }>(bytes);
      return timingSafeEqual(Buffer.from(mac, "hex"), Buffer.from(this.#mac(body as unknown as Json), "hex")) ? body : undefined;
    } catch { return undefined; }
  }
  #writeLease(state: Lease["state"], expected?: Buffer): void {
    const now = readIfPresent(this.#meta("lease"));
    if ((now && sha256Hex(now)) !== (expected && sha256Hex(expected))) throw new HostError("busy", "lost the lease compare-and-swap");
    const body: Lease = { host: this.#o.hostId, boot: this.#o.bootId, epoch: this.#epoch, opens: this.#opens, expiry: this.#now() + LEASE_MS, state };
    replaceFile(this.#meta("lease"), Buffer.from(canonical({ ...body, mac: this.#mac(body as unknown as Json) } as unknown as Json)));
  }
  /** Checked before every group commit (§4.5). */
  #assertWriter(): void {
    const bytes = readIfPresent(this.#meta("lease"));
    const lease = bytes && this.#readLease(bytes);
    if (!lease || lease.epoch !== this.#epoch || lease.host !== this.#o.hostId || lease.boot !== this.#o.bootId || lease.state !== "held") {
      this.#halt("fenced", "the lease belongs to a newer writer");
      throw new HostError("stopped", this.#stop!.reason);
    }
    if (lease.expiry - this.#now() < LEASE_MS / 2) this.#writeLease("held", bytes);
  }

  // ---- state
  packPresent(): boolean {
    const label = readLabel(this.#o.packDir);
    if (!label) return false; // an empty mount point on the internal disk counts as absent and is never written
    if (label.lineage !== this.lineage || label.deviceId !== this.#packDevice) { this.#halt("device-set", "a different pack device is attached"); return false; }
    return true;
  }
  status(): { profile: Profile; grade: Grade; state: State; reason: string; epoch: number } {
    const base = { profile: "local-meta" as const, grade: this.#grade, epoch: this.#epoch };
    const present = this.#ejected ? false : this.packPresent();
    if (this.#stop) return { ...base, state: "stopped", reason: `${this.#stop.kind}: ${this.#stop.reason}` };
    if (this.#ejected || !readLabel(this.#o.metaDir)) return { ...base, state: "volume-absent", reason: this.#ejected ? "safely removed" : "metadata device missing" };
    if (!present) { this.#packVerified = false; return { ...base, state: "degraded-pack-absent", reason: "the pack device is not attached" }; }
    if (!this.#packVerified && this.#grade !== "C") { // it came back: probe and verify before anything is served from it
      if (this.#probe()) this.#verifyPackDevice();
      return this.status();
    }
    if (this.#grade === "C") return { ...base, state: "read-only", reason: this.#gradeReason };
    return { ...base, state: "ok", reason: this.#gradeReason };
  }
  assertWritable(): void {
    const { state, reason } = this.status();
    if (state === "ok") return;
    if (state === "degraded-pack-absent") throw new HostError("volume-absent", reason);
    throw new HostError(state, reason);
  }
  /** Read-only diagnosis. After a failed recovery the caller must accept that the data may be inconsistent. */
  inspect(acceptInconsistent: boolean): { stop: string | null; roots: Json; lease: Json } {
    if (this.#stop?.kind === "recovery" && !acceptInconsistent) throw new HostError("stopped", "recovery failed; reads are not guaranteed to be consistent");
    const slots = readSlots(this.#o.metaDir);
    const bytes = readIfPresent(this.#meta("lease"));
    return {
      stop: this.#stop ? `${this.#stop.kind}: ${this.#stop.reason}` : null,
      roots: slots.valid.map(({ slot, root }) => ({ slot, generation: root.generation, epoch: root.epoch })),
      lease: (bytes && (this.#readLease(bytes) as unknown as Json)) ?? null,
    };
  }

  // ---- checkpoint and recovery
  #loadState<T>(digest: string): T {
    const bytes = readIfPresent(this.#meta("state", digest));
    if (!bytes || sha256Hex(bytes) !== digest) throw new HostError("stopped", `state record ${digest.slice(0, 12)} is missing or damaged`);
    return json<T>(bytes);
  }
  #setClosure(ns: string, record: ClosureRecord): void {
    this.#closures.set(ns, record);
    this.#closureSets.set(ns, new Set(this.#loadState<Cid[]>(record.set)));
  }
  checkpoint(): void {
    this.#assertWriter();
    const snapshot: Snapshot = {
      blocks: Object.fromEntries([...this.#blocks].map(([cid, w]) => [cid, [w.at, w.id, w.off, w.len] as const])),
      closures: Object.fromEntries(this.#closures), retired: [...this.#retired],
    };
    const checkpoint = writeState(this.#o.metaDir, snapshot as unknown as Json);
    const root: Root = {
      format: FORMAT, lineage: this.lineage, instance: this.instance, profile: "local-meta", packDevice: this.#packDevice,
      generation: this.#generation + 1, epoch: this.#epoch, prev: this.#rootDigest, checkpoint, walSeq: this.#seq + 1, walPrev: this.#walPrev,
    };
    const slot = 1 - this.#slot;
    this.#rootDigest = writeSlot(this.#o.metaDir, slot, root);
    this.#slot = slot; this.#generation = root.generation; this.#walFile = "";
    this.#collect();
  }
  /** Reclaims what neither root slot can still reach. */
  #collect(): void {
    const { valid } = readSlots(this.#o.metaDir);
    if (valid.length < 2) return;
    const oldest = Math.min(...valid.map(({ root }) => root.walSeq));
    const segments = walSegments(this.#o.metaDir);
    segments.forEach((first, i) => { if ((segments[i + 1] ?? Infinity) <= oldest) fs.rmSync(this.#meta("wal", walName(first))); });
    const states = new Set<string>();
    const files = new Set<string>();
    for (const { root } of valid) {
      const s = this.#loadState<Snapshot>(root.checkpoint);
      states.add(root.checkpoint);
      for (const c of Object.values(s.closures)) states.add(c.set);
      for (const [at, id] of Object.values(s.blocks)) files.add(`${at}:${id}`);
    }
    for (const c of this.#closures.values()) states.add(c.set);
    for (const w of this.#blocks.values()) files.add(`${w.at}:${w.id}`);
    for (const name of fs.readdirSync(this.#meta("state"))) if (!states.has(name)) fs.rmSync(this.#meta("state", name));
    if (!this.packPresent()) return;
    for (const f of [...this.#retired]) {
      if (files.has(f)) continue;
      const [at, id] = f.split(":") as ["seg" | "pack", string];
      fs.rmSync(this.#file(at, id), { force: true });
      this.#retired.delete(f);
    }
  }
  #replay(root: Root): RecoveredRequest[] {
    const recovered: RecoveredRequest[] = [];
    this.#seq = root.walSeq - 1; this.#walPrev = root.walPrev;
    for (const first of walSegments(this.#o.metaDir)) {
      const file = this.#meta("wal", walName(first));
      const bytes = fs.readFileSync(file);
      let at = 0;
      while (at < bytes.length) {
        const frame = decodeFrame(bytes, at);
        if (frame && frame.seq < root.walSeq) { at = frame.end; continue; }
        if (frame && (frame.seq !== this.#seq + 1 || frame.prev !== this.#walPrev)) { this.#halt("recovery", `WAL chain breaks at ${frame.seq}`); return []; }
        if (!frame) {
          if (laterFrame(bytes, at + 1, this.#seq) || walSegments(this.#o.metaDir).some((s) => s > first)) { this.#halt("recovery", `WAL frame ${this.#seq + 1} is damaged but later groups exist`); return []; }
          // An unfinished last group was never applied. Keep it as evidence and cut it off.
          if (this.#grade !== "C") {
            fs.writeFileSync(this.#meta("orphan", `wal-${this.#seq + 1}-${this.#now()}`), bytes.subarray(at));
            fs.truncateSync(file, at);
          }
          break;
        }
        const group = json<{ ops: Op[]; reqs: string[] }>(frame.payload);
        for (const op of group.ops) this.#apply(op);
        this.#seq = frame.seq; this.#walPrev = frame.digest;
        for (const bind of group.reqs) recovered.push({ bind, generation: frame.generation, seq: frame.seq });
        at = frame.end;
      }
    }
    return recovered;
  }
  /** Every block the WAL and the catalog name must be there. Deferred while the device is away (§6 step 1). */
  #verifyPackDevice(): void {
    if (this.#grade === "C") return;
    const sizes = new Map<string, number>();
    for (const [cid, w] of this.#blocks) {
      const file = this.#file(w.at, w.id);
      if (!sizes.has(file)) sizes.set(file, fs.existsSync(file) ? fs.statSync(file).size : -1);
      if (w.off + w.len > sizes.get(file)!) return this.#halt("recovery", `acknowledged block ${cid.slice(8, 20)} is missing from the pack device`);
      if (w.at === "seg" && !matchesCid(cid, this.#slice(w))) return this.#halt("recovery", `acknowledged block ${cid.slice(8, 20)} is damaged`);
    }
    this.#packVerified = true;
  }

  // ---- group commit
  #commit(ops: readonly Op[], binds: readonly string[]): Commit {
    this.#assertWriter();
    const seq = this.#seq + 1;
    const frame = encodeFrame(seq, this.#generation, this.#epoch, this.#walPrev, Buffer.from(canonical({ ops, reqs: binds } as unknown as Json)));
    const fresh = this.#walFile === "";
    if (fresh) this.#walFile = this.#meta("wal", walName(seq));
    const fd = fs.openSync(this.#walFile, "a", 0o600);
    const before = fs.fstatSync(fd).size;
    try {
      try { fs.writeSync(fd, frame); } catch (e) { fs.ftruncateSync(fd, before); if (fresh) this.#walFile = ""; throw noSpace(e); }
      try { this.#o.fault?.("wal-before-sync"); fs.fsyncSync(fd); if (fresh) syncDir(this.#meta("wal")); } catch (e) {
        // The frame may or may not be on the medium. Nobody can tell, so nothing is confirmed.
        this.degrade(`sync failed: ${(e as Error).message}`);
        throw new HostError("commit-unknown", "sync failed; writing has stopped");
      }
    } finally { fs.closeSync(fd); }
    this.#o.fault?.("wal-after-sync");
    for (const op of ops) this.#apply(op);
    this.#seq = seq; this.#walPrev = frame.subarray(-32).toString("hex");
    return { generation: this.#generation, seq };
  }
  #apply(op: Op): void {
    if (op.op === "put") this.#blocks.set(op.cid, { at: "seg", id: op.seg, off: op.off, len: op.len });
    else if (op.op === "seal") {
      const old = new Set([...this.#blocks.values()].map((w) => `${w.at}:${w.id}`));
      for (const cid of op.dropped) this.#blocks.delete(cid);
      for (const p of op.packs) for (const [cid, off, len] of p.blocks) this.#blocks.set(cid, { at: "pack", id: p.id, off, len });
      const live = new Set([...this.#blocks.values()].map((w) => `${w.at}:${w.id}`));
      for (const f of old) if (!live.has(f)) this.#retired.add(f);
    } else if (op.op === "closure") {
      for (const cid of op.moved) this.#blocks.delete(cid);
      for (const b of op.back) this.#blocks.set(b.cid, { at: "seg", id: b.seg, off: b.off, len: b.len });
      this.#setClosure(op.ns, { root: op.root, epoch: op.epoch, set: op.set });
    } else if (op.op === "replace-pack") {
      this.#packDevice = op.device; this.#blocks.clear(); this.#retired.clear(); this.#seg = undefined;
    }
  }
  /** Records a decision that changes no block, so its request id reaches the WAL too. */
  note(bind: string): Commit { this.assertWritable(); return this.#commit([{ op: "note" }], [bind]); }

  // ---- blocks
  #file(at: "seg" | "pack", id: string): string { return at === "seg" ? this.#pack("open", `seg-${id}.seg`) : this.#pack("packs", `pack-${id}.car`); }
  #slice(w: Where): Buffer {
    const out = Buffer.alloc(w.len);
    const fd = fs.openSync(this.#file(w.at, w.id), "r");
    try { return out.subarray(0, fs.readSync(fd, out, 0, w.len, w.off)); } finally { fs.closeSync(fd); }
  }
  #append(cid: Cid, bytes: Uint8Array): { cid: Cid; seg: string; off: number; len: number } {
    this.#seg ??= { id: randomBytes(8).toString("hex"), size: 0 };
    const seg = this.#seg;
    const head = Buffer.alloc(40);
    Buffer.from(cid, "hex").copy(head); head.writeUInt32BE(bytes.length, 36);
    const file = this.#file("seg", seg.id);
    const fd = fs.openSync(file, "a", 0o600);
    try {
      try { this.#o.fault?.("segment"); fs.writeSync(fd, Buffer.concat([head, bytes])); } catch (e) { fs.ftruncateSync(fd, seg.size); throw noSpace(e); }
      try { fs.fsyncSync(fd); if (seg.size === 0) syncDir(this.#pack("open")); } catch (e) { this.degrade(`sync failed: ${(e as Error).message}`); throw new HostError("read-only", "sync failed; writing has stopped"); }
    } finally { fs.closeSync(fd); }
    const off = seg.size + 40;
    seg.size += 40 + bytes.length;
    return { cid, seg: seg.id, off, len: bytes.length };
  }
  put(cid: Cid, bytes: Uint8Array, bind: string): Commit {
    this.assertWritable();
    if (bytes.length > MAX_BLOCK_BYTES) throw new HostError("too-large", "block exceeds 262,144 bytes");
    if (!matchesCid(cid, bytes)) throw new HostError("cid-mismatch", "the bytes do not hash to the declared CID");
    if (this.#blocks.has(cid) || this.inClosure(cid)) return this.#commit([{ op: "note" }], [bind]);
    return this.#commit([{ op: "put", ...this.#append(cid, bytes) }], [bind]);
  }
  has(cid: Cid): boolean { return this.#blocks.has(cid) || this.inClosure(cid); }
  size(cid: Cid): number | undefined { return this.#blocks.get(cid)?.len; }
  isPacked(cid: Cid): boolean { return this.#blocks.get(cid)?.at === "pack"; }
  isCached(cid: Cid): boolean { return fs.existsSync(path.join(this.#cacheDir, cid)); }
  dirtyBlocks(): number { return [...this.#blocks.values()].filter((w) => w.at === "seg").length; }

  /** Verified bytes, or a typed refusal. Never a substitute, never zeros. */
  read(cid: Cid): Buffer {
    const { state, reason } = this.status();
    if (state === "stopped" || state === "volume-absent") throw new HostError(state, reason);
    if (this.inClosure(cid)) {
      const bytes = readIfPresent(this.#meta("closure", cid));
      if (!bytes || !matchesCid(cid, bytes)) throw new HostError("internal-error", "a protected node is missing or damaged");
      return bytes;
    }
    const cached = readIfPresent(path.join(this.#cacheDir, cid));
    if (cached && matchesCid(cid, cached)) { const t = this.#now() / 1000; fs.utimesSync(path.join(this.#cacheDir, cid), t, t); return cached; }
    const where = this.#blocks.get(cid);
    if (!where) throw new HostError("internal-error", "the block is not on this device; fetch it from the network");
    if (state === "degraded-pack-absent") throw new HostError("volume-absent", reason);
    const bytes = this.#slice(where);
    if (!matchesCid(cid, bytes)) throw new HostError("internal-error", "the stored block is damaged");
    return bytes;
  }

  // ---- namespace closure (AWAI-4137): on the metadata device, never in cache/
  closures(): ReadonlyMap<string, ClosureRecord> { return this.#closures; }
  closureCids(ns: string): readonly Cid[] { return [...(this.#closureSets.get(ns) ?? [])]; }
  inClosure(cid: Cid): boolean { for (const set of this.#closureSets.values()) if (set.has(cid)) return true; return false; }
  setClosure(ns: string, root: Cid, epoch: number, cids: readonly Cid[], bind: string): Commit {
    this.assertWritable();
    const old = new Set(this.closureCids(ns));
    const next = new Set(cids);
    const moved = cids.filter((c) => !old.has(c));
    for (const cid of moved) {
      const bytes = this.read(cid);
      if (!fs.existsSync(this.#meta("closure", cid))) replaceFile(this.#meta("closure", cid), bytes);
    }
    // Nodes that leave the closure become ordinary content again. Nothing is deleted here.
    const back = [...old].filter((c) => !next.has(c)).map((c) => this.#append(c, this.read(c)));
    const set = writeState(this.#o.metaDir, [...next].sort());
    const done = this.#commit([{ op: "closure", ns, root, epoch, set, moved: moved.filter((c) => this.#blocks.has(c)), back }], [bind]);
    for (const { cid } of back) if (!this.inClosure(cid)) fs.rmSync(this.#meta("closure", cid), { force: true });
    return done;
  }

  // ---- cache/: verified copies that can be fetched again
  cacheFill(cid: Cid, bytes: Uint8Array): void {
    const { state, reason } = this.status();
    if (state === "stopped" || state === "volume-absent") throw new HostError(state, reason);
    if (!matchesCid(cid, bytes)) throw new HostError("cid-mismatch", "the fetched bytes do not hash to the CID");
    fs.mkdirSync(this.#cacheDir, { recursive: true, mode: 0o700 });
    replaceFile(path.join(this.#cacheDir, cid), bytes);
    const t = this.#now() / 1000;
    fs.utimesSync(path.join(this.#cacheDir, cid), t, t);
  }
  /** Least recently used first. */
  cached(): { cid: Cid; bytes: number }[] {
    if (!fs.existsSync(this.#cacheDir)) return [];
    return fs.readdirSync(this.#cacheDir).filter(isCid).map((cid) => { const s = fs.statSync(path.join(this.#cacheDir, cid)); return { cid, bytes: s.size, at: s.mtimeMs }; })
      .sort((a, b) => a.at - b.at || (a.cid < b.cid ? -1 : 1)).map(({ cid, bytes }) => ({ cid, bytes }));
  }
  cacheEvict(cid: Cid): number {
    const file = path.join(this.#cacheDir, cid);
    const size = fs.statSync(file).size;
    fs.rmSync(file);
    return size;
  }

  // ---- packs/: immutable; blocks leave only through a repack
  /** Seals open segments. With `drop`, rewrites the packs that hold those blocks without them. */
  repack(drop: readonly Cid[] = [], bind?: string): { commit: Commit; packs: string[] } {
    this.assertWritable();
    for (const cid of drop) if (!this.isPacked(cid)) throw new HostError("eviction-refused", "only sealed blocks can leave through a repack");
    const dropping = new Set(drop);
    const touched = new Set(drop.map((c) => this.#blocks.get(c)!.id));
    const live = [...this.#blocks].filter(([cid, w]) => (w.at === "seg" || touched.has(w.id)) && !dropping.has(cid));
    const packs: { id: string; blocks: [Cid, number, number][] }[] = [];
    let batch: { cid: Cid; bytes: Buffer }[] = [];
    let size = 0;
    const flush = () => {
      if (batch.length === 0) return;
      const { bytes, index } = encodePack(batch);
      const id = sha256Hex(bytes);
      const file = this.#file("pack", id);
      try { replaceFile(file, bytes); } catch (e) { throw noSpace(e); }
      const back = fs.readFileSync(file);
      if (sha256Hex(back) !== id || index.some(([cid, off, len]) => !matchesCid(cid, back.subarray(off, off + len)))) throw new HostError("internal-error", "the new pack does not verify");
      packs.push({ id, blocks: index });
      batch = []; size = 0;
    };
    for (const [cid, w] of live) {
      const bytes = this.#slice(w);
      if (!matchesCid(cid, bytes)) throw new HostError("internal-error", "a live block is damaged; nothing was rewritten");
      if (size + bytes.length > MAX_PACK_BYTES) flush();
      batch.push({ cid, bytes }); size += bytes.length + 40;
    }
    flush();
    this.#o.fault?.("seal-before-wal");
    const commit = this.#commit([{ op: "seal", packs, dropped: [...drop] }], bind ? [bind] : []);
    this.#seg = undefined;
    this.checkpoint(); this.checkpoint(); // both slots must name the new packs before the old files go
    return { commit, packs: packs.map((p) => p.id) };
  }

  // ---- removal and replacement (AWAI-4135)
  /** Only after this returns may a person be told that the device can be removed. */
  safeEject(): void {
    this.assertWritable();
    if (this.dirtyBlocks() > 0) this.repack(); else this.checkpoint();
    this.#writeLease("released", readIfPresent(this.#meta("lease")));
    this.#ejected = true;
    this.#lock.release();
  }
  /** Retires a lost pack device. Returns the CIDs that must be fetched again; refuses to forget unsent data. */
  replacePackDevice(newDir: string, heldRemotely: ReadonlySet<Cid>): Cid[] {
    if (this.status().state !== "degraded-pack-absent") throw new HostError("busy", "the current pack device is still attached");
    if (path.resolve(newDir) !== path.resolve(this.#o.packDir)) throw new HostError("volume-absent", "attach the new device at the configured directory");
    if (!fs.existsSync(newDir)) throw new HostError("volume-absent", "the new device is not attached");
    const only = [...this.#blocks.keys()].filter((c) => !heldRemotely.has(c) && !this.isCached(c));
    if (only.length > 0) throw new HostError("eviction-refused", `${only.length} blocks exist only on the missing device`);
    const lost = [...this.#blocks.keys()];
    const device = randomBytes(16).toString("hex");
    writePackLabel(newDir, { format: FORMAT, lineage: this.lineage, deviceId: device, role: "pack", profile: "local-meta" });
    this.#commit([{ op: "replace-pack", device, lost }], []);
    this.checkpoint(); this.checkpoint();
    this.#probe();
    return lost;
  }
  /** Ends without releasing the lease, as a stopped or read-only host does. */
  close(): void {
    if (!this.#stop && !this.#ejected && this.#epoch > 0 && this.#grade !== "C") {
      this.#assertWriter();
      this.#writeLease("released", readIfPresent(this.#meta("lease")));
    }
    this.#lock.release();
  }
}

const noSpace = (e: unknown): HostError => ["ENOSPC", "EDQUOT"].includes((e as NodeJS.ErrnoException).code ?? "")
  ? new HostError("no-space", "the device is full; nothing was confirmed")
  : e instanceof HostError ? e : new HostError("internal-error", (e as Error).message);
const walName = (first: number): string => `seg-${String(first).padStart(16, "0")}.wal`;
const walSegments = (metaDir: string): number[] => fs.readdirSync(path.join(metaDir, "wal")).map((n) => Number(/^seg-(\d+)\.wal$/.exec(n)?.[1])).filter((n) => n > 0).sort((a, b) => a - b);
function laterFrame(bytes: Buffer, from: number, after: number): boolean {
  for (let at = bytes.indexOf(MAGIC, from); at >= 0; at = bytes.indexOf(MAGIC, at + 1)) if ((decodeFrame(bytes, at)?.seq ?? 0) > after) return true;
  return false;
}
function writePackLabel(dir: string, label: Label): void {
  for (const d of ["open", "packs"]) fs.mkdirSync(path.join(dir, d), { recursive: true, mode: 0o700 });
  replaceFile(path.join(dir, LABEL), Buffer.from(canonical(label as unknown as Json)));
}
function writeState(metaDir: string, value: Json): string {
  const bytes = Buffer.from(canonical(value));
  const digest = sha256Hex(bytes);
  const file = path.join(metaDir, "state", digest);
  if (!fs.existsSync(file)) replaceFile(file, bytes);
  return digest;
}
function writeSlot(metaDir: string, slot: number, root: Root): string {
  const body = canonical(root as unknown as Json);
  const digest = sha256Hex(body);
  replaceFile(path.join(metaDir, `root-${slot}`), Buffer.from(canonical({ body, digest })));
  return digest;
}
function readSlots(metaDir: string): { valid: { slot: number; root: Root; digest: string }[]; damaged: boolean } {
  const valid: { slot: number; root: Root; digest: string }[] = [];
  let damaged = false;
  for (const slot of [0, 1]) {
    const bytes = readIfPresent(path.join(metaDir, `root-${slot}`));
    if (!bytes) continue;
    try {
      const { body, digest } = json<{ body: string; digest: string }>(bytes);
      if (sha256Hex(body) !== digest) throw new Error("digest");
      valid.push({ slot, root: JSON.parse(body) as Root, digest });
    } catch { damaged = true; }
  }
  valid.sort((a, b) => b.root.generation - a.root.generation);
  return { valid, damaged };
}
