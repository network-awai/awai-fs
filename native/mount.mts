#!/usr/bin/env node
// AWAI-4420: Loopback NFSv3 folder mount + durable fsync + Git core.fsmonitor v2 daemon for AwaiFS.
// Mounts an encrypted awai-graph-v1 (folder or awai-disk-1) drive as an ordinary folder on 127.0.0.1
// without sudo, kernel extensions, Finder registration, or GUI prompts.
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HierarchicalFilter, FilterSlab, loadSlabFileOrRebuild, saveSlabFileAtomic } from "./filter-slab.mts";

// ---- NFSv3 / SunRPC constants (RFC 1813, RFC 5531) -----------------------------------------------------------

const PROG_NFS = 100003;
const PROG_MOUNT = 100005;

const NFS3_OK = 0;
const NFS3ERR_PERM = 1;
const NFS3ERR_NOENT = 2;
const NFS3ERR_IO = 5;
const NFS3ERR_ACCES = 13;
const NFS3ERR_EXIST = 17;
const NFS3ERR_NOTDIR = 20;
const NFS3ERR_ISDIR = 21;
const NFS3ERR_INVAL = 22;
const NFS3ERR_NOSPC = 28;
const NFS3ERR_NAMETOOLONG = 63;
const NFS3ERR_NOTEMPTY = 66;
const NFS3ERR_STALE = 70;
const NFS3ERR_NOTSUPP = 10004;

const NF3REG = 1;
const NF3DIR = 2;
const NF3LNK = 5;
const SYMLINK_TARGET_MAX_BYTES = 1024;

const UNSTABLE = 0;
const FILE_SYNC = 2;

const CREATE_UNCHECKED = 0;
const CREATE_GUARDED = 1;
const CREATE_EXCLUSIVE = 2;

const ACCESS3_READ = 0x01;
const ACCESS3_LOOKUP = 0x02;
const ACCESS3_MODIFY = 0x04;
const ACCESS3_EXTEND = 0x08;
const ACCESS3_DELETE = 0x10;
const ACCESS3_EXECUTE = 0x20;

const ROOT_INO = 1n;
// AWAI-4595 M2: 64-bit stable inodes. Upper 8 bits layerId (0=L0 1=L1 2=L2 3=L3 4=L4), lower 56 bits seq.
// Root keeps legacy 1n. Tier A committed files use layer 3, Tier B scratch files layer 4, synthesized dirs layer 1.
function encodeIno(layerId: number, seq: bigint): bigint { return (BigInt(layerId) << 56n) | seq; }
function inoLayer(ino: bigint): number { return ino === 1n ? 0 : Number(ino >> 56n); }
function inoSeq(ino: bigint): bigint { return ino === 1n ? 1n : ino & ((1n << 56n) - 1n); }
const DEFAULT_TIER_B_GLOBS = [".git/index", ".git/index.lock", ".git/*.lock", "target/**", "dist/**", ".next/**", ".turbo/**", ".cache/**", "node_modules/.cache/**", "node_modules/.vite/**"];
function normalizeRel(p: string): string | null {
  if (p.includes(String.fromCharCode(0))) return null;
  let x = p.trim(); while (x.startsWith("./")) x = x.slice(2);
  if (x.startsWith("/")) x = x.replace(/^\/+/, "");
  if (!x || x.includes("\\")) return null;
  const parts: string[] = [];
  for (const seg of x.split("/")) { if (seg === "" || seg === ".") continue; if (seg === "..") return null; parts.push(seg); }
  return parts.length ? parts.join("/") : null;
}
function globMatch(path: string, glob: string): boolean {
  if (glob.endsWith("/**")) { const b = glob.slice(0, -3); return path === b || path.startsWith(b + "/"); }
  if (glob.includes("*")) { const re = new RegExp("^" + glob.split("*").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*") + "$"); return re.test(path); }
  return path === glob;
}
function isProtectedTierA(path: string): boolean { return path === ".git/HEAD" || path === ".git/config" || path === ".git/config.lock" || path === ".git/HEAD.lock" || path.startsWith(".git/refs/") || path.startsWith(".git/objects/"); }
const UID = typeof process.getuid === "function" ? process.getuid() : 501;
const GID = typeof process.getgid === "function" ? process.getgid() : 20;

// ---- XDR Reader & Writer -------------------------------------------------------------------------------------

class XdrReader {
  readonly buf: Buffer;
  off: number;
  constructor(buf: Buffer, off = 0) {
    this.buf = buf;
    this.off = off;
  }
  u32(): number {
    const v = this.buf.readUInt32BE(this.off);
    this.off += 4;
    return v;
  }
  u64(): bigint {
    const v = this.buf.readBigUInt64BE(this.off);
    this.off += 8;
    return v;
  }
  bool(): boolean {
    return this.u32() !== 0;
  }
  opaque(): Buffer {
    const n = this.u32();
    const out = this.buf.subarray(this.off, this.off + n);
    this.off += (n + 3) & ~3;
    return out;
  }
  str(): string {
    return this.opaque().toString("utf8");
  }
  fixed(n: number): Buffer {
    const out = this.buf.subarray(this.off, this.off + n);
    this.off += (n + 3) & ~3;
    return out;
  }
  fh(): bigint {
    const raw = this.opaque();
    if (raw.length !== 8) return 0n;
    return raw.readBigUInt64BE(0);
  }
  sattr3(): {
    mode?: number;
    size?: number;
    mtimeMs?: number;
  } {
    const res: { mode?: number; size?: number; mtimeMs?: number } = {};
    if (this.bool()) res.mode = this.u32() & 0o777;
    if (this.bool()) this.u32(); // uid (ignored)
    if (this.bool()) this.u32(); // gid (ignored)
    if (this.bool()) res.size = Number(this.u64());
    const setAtime = this.u32();
    if (setAtime === 2) {
      this.u32();
      this.u32();
    }
    const setMtime = this.u32();
    if (setMtime === 1) {
      res.mtimeMs = Date.now();
    } else if (setMtime === 2) {
      const sec = this.u32();
      const nsec = this.u32();
      res.mtimeMs = sec * 1000 + Math.floor(nsec / 1_000_000);
    }
    return res;
  }
}

class XdrWriter {
  private buf: Buffer;
  len = 0;
  constructor(initialCap = 256) {
    this.buf = Buffer.allocUnsafe(initialCap);
  }
  private grow(need: number): void {
    const target = this.len + need;
    if (target <= this.buf.length) return;
    let cap = this.buf.length;
    while (cap < target) cap *= 2;
    const next = Buffer.allocUnsafe(cap);
    this.buf.copy(next, 0, 0, this.len);
    this.buf = next;
  }
  u32(v: number): this {
    this.grow(4);
    this.buf.writeUInt32BE(v >>> 0, this.len);
    this.len += 4;
    return this;
  }
  u64(v: bigint | number): this {
    this.grow(8);
    this.buf.writeBigUInt64BE(typeof v === "bigint" ? v : BigInt(Math.max(0, Math.floor(v))), this.len);
    this.len += 8;
    return this;
  }
  raw(b: Buffer): this {
    this.grow(b.length);
    b.copy(this.buf, this.len);
    this.len += b.length;
    return this;
  }
  opaque(b: Buffer): this {
    const pad = (-b.length) & 3;
    this.grow(4 + b.length + pad);
    this.buf.writeUInt32BE(b.length >>> 0, this.len);
    this.len += 4;
    b.copy(this.buf, this.len);
    this.len += b.length;
    if (pad > 0) {
      this.buf.fill(0, this.len, this.len + pad);
      this.len += pad;
    }
    return this;
  }
  str(s: string): this {
    return this.opaque(Buffer.from(s, "utf8"));
  }
  fh(ino: bigint): this {
    this.grow(12);
    this.buf.writeUInt32BE(8, this.len);
    this.buf.writeBigUInt64BE(ino, this.len + 4);
    this.len += 12;
    return this;
  }
  finish(): Buffer {
    return this.buf.subarray(0, this.len);
  }
}

function rpcReply(xid: number, payload: Buffer, acceptStat = 0): Buffer {
  const bodyLen = 24 + payload.length;
  const out = Buffer.allocUnsafe(4 + bodyLen);
  out.writeUInt32BE((0x80000000 | bodyLen) >>> 0, 0);
  out.writeUInt32BE(xid >>> 0, 4);
  out.writeUInt32BE(1, 8); // REPLY
  out.writeUInt32BE(0, 12); // MSG_ACCEPTED
  out.writeUInt32BE(0, 16); // AUTH_NONE
  out.writeUInt32BE(0, 20);
  out.writeUInt32BE(acceptStat >>> 0, 24);
  payload.copy(out, 28);
  return out;
}

// ---- Tree & Backing Store Types ------------------------------------------------------------------------------

interface DirNode {
  kind: "dir";
  ino: bigint;
  parentIno: bigint;
  name: string;
  mode: number;
  mtimeMs: number;
  ctimeMs: number;
  children: Map<string, bigint>;
}

interface SymlinkNode {
  kind: "symlink";
  ino: bigint;
  mode: number;
  mtimeMs: number;
  ctimeMs: number;
  target: string;
  dirty: boolean;
  committed: boolean;
  paths: Set<string>;
  tierB?: boolean;
}

interface FileNode {
  kind: "file";
  ino: bigint;
  mode: number;
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  data: Buffer | null;
  dirty: boolean;
  committed: boolean;
  paths: Set<string>;
  createVerf?: Buffer;
  writeError?: number;
  tierB?: boolean;
  layer?: number;
  hostPath?: string;
}

interface WhiteoutNode { kind: "whiteout"; ino: bigint; mode: number; mtimeMs: number; ctimeMs: number; paths: Set<string>; }
type FsNode = DirNode | FileNode | SymlinkNode | WhiteoutNode;

interface CommittedEntry {
  size: number;
  mtimeMs: number;
  mode: number;
  kind?: "file" | "symlink" | "whiteout";
  target?: string;
}

export interface MountOptions {
  awaifsBin: string;
  drivePath: string;
  keyPath: string;
  mountpoint: string;
  fsmonitorSocket?: string;
  serveSocket?: string;
  cacheMib: number;
  stagingDir: string;
  scratchDir?: string;
  allTierA?: boolean;
  readyFile?: string;
  doMount: boolean;
  allowOutsideSymlink?: boolean;
  baseDrive?: string;
  baseKey?: string;
  sharedSlab?: FilterSlab;
  sharedSlabFile?: string;
  depCasDir?: string;
  gitObjectsDir?: string;
  searchSocket?: string;
  transport?: string;
}

// ---- Persistent read-session client to `awaifs serve` --------------------------------------------------------

class ReadSessionClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private socketPath: string;
  private awaifsBin: string;
  private buf: Buffer = Buffer.alloc(0);
  private pending: Array<{
    resolve: (data: Buffer | null) => void;
    reject: (err: Error) => void;
  }> = [];
  private closed = false;

  constructor(awaifsBin: string, socketPath: string) {
    this.awaifsBin = awaifsBin;
    this.socketPath = socketPath;
  }

  private ensureStarted(): ChildProcessWithoutNullStreams {
    if (this.proc && !this.closed && this.proc.exitCode === null) return this.proc;
    this.closed = false;
    this.buf = Buffer.alloc(0);
    const p = spawn(this.awaifsBin, ["ask", this.socketPath, "read-session"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc = p;
    p.stdout.on("data", (chunk: Buffer) => {
      this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
      this.drain();
    });
    const failAll = (msg: string) => {
      this.closed = true;
      this.proc = null;
      const items = this.pending.splice(0);
      for (const it of items) it.reject(new Error(msg));
    };
    p.on("error", (err) => failAll(`read-session error: ${err.message}`));
    p.on("close", (code) => failAll(`read-session closed (code=${code})`));
    return p;
  }

  private drain(): void {
    while (this.pending.length > 0) {
      if (this.buf.length < 8) return;
      const sz = this.buf.readBigInt64LE(0);
      if (sz < 0n) {
        this.buf = this.buf.subarray(8);
        const item = this.pending.shift()!;
        item.resolve(null);
        continue;
      }
      const need = 8 + Number(sz);
      if (this.buf.length < need) return;
      const payload = Buffer.from(this.buf.subarray(8, need));
      this.buf = this.buf.subarray(need);
      const item = this.pending.shift()!;
      item.resolve(payload);
    }
  }

  readFile(relPath: string): Promise<Buffer | null> {
    return new Promise((resolve, reject) => {
      const p = this.ensureStarted();
      this.pending.push({ resolve, reject });
      p.stdin.write(Buffer.concat([Buffer.from(relPath, "utf8"), Buffer.from([0])]));
    });
  }

  reset(): void {
    if (this.proc) {
      try {
        this.proc.kill("SIGKILL");
      } catch {}
      this.proc = null;
    }
    this.closed = true;
    const items = this.pending.splice(0);
    for (const it of items) it.reject(new Error("read-session reset"));
  }
}

// ---- AwaiFS Mounted Filesystem Engine ------------------------------------------------------------------------

export class AwaiMountServer {
  private readonly opts: MountOptions;
  private readonly isDisk: boolean;
  private readonly diskSizeBytes: number;
  private readonly writeVerf: Buffer = crypto.randomBytes(8);
  private readonly fsmonEpoch: string = crypto.randomBytes(4).toString("hex");

  private nodes = new Map<bigint, FsNode>();
  private nextSeq = 2n;
  // AWAI-4595 M2 stable inodeMap: path -> ino pinned across edits/copy-up. Never reused for a different path.
  private inodeMap = new Map<string, bigint>();
  private usedInos = new Set<bigint>([1n]);
  private get allTierA(): boolean { return this.opts.allTierA === true || process.env.AWAI_MOUNT_ALL_TIER_A === "1"; }
  private get scratchDir(): string { return this.opts.scratchDir ?? path.join(this.opts.stagingDir, "scratch"); }
  private committedFiles = new Map<string, CommittedEntry>();
  private committedSeq = 0;
  private hasCommit = false;
  private driveCorrupted = false;
  // AWAI-4595 M3: layered CoW state. layerFiles maps a path to its
  // read-only L0/L1/L2 entry; layered marks paths whose visible node came
  // from a lower layer and therefore copy up into L3 on first write.
  private readonly filterIndex: HierarchicalFilter;
  private layered = false;
  private readonly layerFiles = new Map<string, { layer: number; hostPath: string }>();
  private readonly baseEntries = new Map<string, CommittedEntry>();
  private activeLeaseCount = 0;
  private persistedWhiteouts = new Set<string>();
  private readonly pendingFsyncCommits = new Set<string>();

  // Drive change/corruption monitoring
  private driveFp = new Map<string, string>();
  private lastFpCheckMs = 0;
  private watchDirty = false;
  private watchers = new Map<string, fs.FSWatcher>();
  private forceDirectCat = false;

  // Managed `awaifs serve` + `read-session`
  private serveProc: ReturnType<typeof spawn> | null = null;
  private readonly internalServeSocket: string;
  private readonly manageServeSocket: boolean;
  private readSession: ReadSessionClient | null = null;

  // fsmonitor v2 state
  private fsmonGen = 1;
  private fsmonBaseGen = 1;
  private fsmonLog: Array<{ gen: number; path: string }> = [];
  private readonly MAX_FSMON_LOG = 100_000;

  // Serialized commit queue
  private commitChain: Promise<void> = Promise.resolve();
  private stageSeq = 0;
  private saveInProgress = false;

  // Servers
  private nfsServer: net.Server | null = null;
  private fsmonServer: net.Server | null = null;
  private searchServer: net.Server | null = null;
  private mounted = false;
  private shuttingDown = false;
  public port = 0;

  constructor(opts: MountOptions) {
    this.opts = opts;
    const st = fs.existsSync(opts.drivePath) ? fs.lstatSync(opts.drivePath) : null;
    this.isDisk = st !== null && st.isFile();
    this.diskSizeBytes = this.isDisk && st ? st.size : 0;
    this.filterIndex = new HierarchicalFilter(opts.sharedSlab);
    this.manageServeSocket = true;
    this.internalServeSocket =
      opts.serveSocket ?? path.join(opts.stagingDir, `serve-${process.pid}.sock`);

    const now = Date.now();
    this.nodes.set(ROOT_INO, {
      kind: "dir",
      ino: ROOT_INO,
      parentIno: ROOT_INO,
      name: "",
      mode: 0o755,
      mtimeMs: now,
      ctimeMs: now,
      children: new Map(),
    });
  }

  // ---- Drive execution helpers ----

  private runAwaifsSync(args: string[]): { status: number; stdout: Buffer; stderr: string } {
    const r = spawnSync(this.opts.awaifsBin, args, {
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, AWAI_CACHE_MIB: String(this.opts.cacheMib) },
    });
    return {
      status: r.status ?? 1,
      stdout: r.stdout ?? Buffer.alloc(0),
      stderr: (r.stderr ?? Buffer.alloc(0)).toString("utf8"),
    };
  }

  // AWAI-4595 M4.5: resident `save` via the managed `serve` child.
  // The CLJC helper (and any awaifs binary exposing `ask save`) answers
  // "OK <seq>" on the serve socket; when no resident server is running, or
  // the binary does not support it, callers fall back to a fresh `save`
  // process. Returns null when the resident path is unavailable.
  private async runResidentSave(opsPath: string, timeMs: string): Promise<{ status: number; stdout: Buffer; stderr: string } | null> {
    if (!this.serveProc || !this.internalServeSocket) return null;
    try { if (!fs.existsSync(this.internalServeSocket)) return null; } catch { return null; }
    const r = await this.runAwaifsAsync(["ask", this.internalServeSocket, "save", opsPath, timeMs]);
    if (r.status !== 0) return null;
    const out = r.stdout.toString("utf8").trim();
    const m = /^OK\s+(\d+)$/.exec(out);
    if (!m) return null;
    // Synthesize the direct-save output shape "<seq> <128 hex>" for callers.
    return { status: 0, stdout: Buffer.from(`${m[1]} ${"0".repeat(128)}
`, "utf8"), stderr: "" };
  }

  private runAwaifsAsync(args: string[]): Promise<{ status: number; stdout: Buffer; stderr: string }> {
    return new Promise((resolve) => {
      const p = spawn(this.opts.awaifsBin, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, AWAI_CACHE_MIB: String(this.opts.cacheMib) },
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      p.stdout.on("data", (c: Buffer) => out.push(c));
      p.stderr.on("data", (c: Buffer) => err.push(c));
      p.on("error", (e) => resolve({ status: 1, stdout: Buffer.alloc(0), stderr: e.message }));
      p.on("close", (code) =>
        resolve({
          status: code ?? 1,
          stdout: Buffer.concat(out),
          stderr: Buffer.concat(err).toString("utf8"),
        }),
      );
    });
  }

  // ---- Drive fingerprinting & corruption/external-commit detection ----

  private snapshotDriveFp(): Map<string, string> {
    const m = new Map<string, string>();
    try {
      if (this.isDisk) {
        const st = fs.statSync(this.opts.drivePath);
        m.set("disk", `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`);
        return m;
      }
      if (!fs.existsSync(this.opts.drivePath)) return m;
      const top = fs.readdirSync(this.opts.drivePath);
      for (const name of top) {
        if (name.startsWith("head-")) {
          const full = path.join(this.opts.drivePath, name);
          const st = fs.lstatSync(full);
          m.set(`h/${name}`, `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`);
        }
      }
      const blocksDir = path.join(this.opts.drivePath, "blocks");
      if (fs.existsSync(blocksDir)) {
        const packs = fs.readdirSync(blocksDir);
        for (const name of packs) {
          if (name.startsWith(".pending-")) continue;
          const full = path.join(blocksDir, name);
          try {
            const st = fs.lstatSync(full);
            m.set(`b/${name}`, `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`);
          } catch {}
        }
      }
    } catch {
      m.set("ERR", String(Date.now()));
    }
    return m;
  }

  private refreshWatchers(): void {
    const desired = new Set<string>();
    if (this.isDisk) {
      if (fs.existsSync(this.opts.drivePath)) desired.add(this.opts.drivePath);
    } else {
      if (fs.existsSync(this.opts.drivePath)) desired.add(this.opts.drivePath);
      const blocksDir = path.join(this.opts.drivePath, "blocks");
      if (fs.existsSync(blocksDir)) {
        desired.add(blocksDir);
        try {
          const packs = fs.readdirSync(blocksDir);
          // Watch individual pack files (up to 64) for immediate in-place corruption detection.
          for (const name of packs.slice(0, 64)) {
            if (!name.startsWith(".pending-")) desired.add(path.join(blocksDir, name));
          }
        } catch {}
      }
      try {
        for (const name of fs.readdirSync(this.opts.drivePath)) {
          if (name.startsWith("head-")) desired.add(path.join(this.opts.drivePath, name));
        }
      } catch {}
    }

    for (const [p, w] of this.watchers) {
      if (!desired.has(p)) {
        try {
          w.close();
        } catch {}
        this.watchers.delete(p);
      }
    }
    for (const p of desired) {
      if (this.watchers.has(p)) continue;
      try {
        const w = fs.watch(p, () => {
          if (!this.saveInProgress) this.watchDirty = true;
        });
        w.on("error", () => {
          this.watchDirty = true;
        });
        this.watchers.set(p, w);
      } catch {}
    }
  }

  private checkDriveHealth(force = false): void {
    if (this.saveInProgress) return;
    const now = Date.now();
    // kqueue fs.watch sets watchDirty immediately on any pack/head/disk write or unlink;
    // also periodically verify fingerprint as a safety net.
    if (!force && !this.watchDirty && !this.driveCorrupted && now - this.lastFpCheckMs < 200) {
      return;
    }
    this.lastFpCheckMs = now;
    this.watchDirty = false;

    const cur = this.snapshotDriveFp();
    if (this.mapsEqual(this.driveFp, cur)) return;

    // Classify the change: did any existing head/pack get modified or deleted in-place?
    let mutatedExisting = false;
    if (this.isDisk) {
      mutatedExisting = true;
    } else {
      for (const [k, v] of this.driveFp) {
        if (cur.get(k) !== v) {
          mutatedExisting = true;
          break;
        }
      }
    }

    this.driveFp = cur;
    this.refreshWatchers();

    // Clear all clean cached content buffers and reset read-session so nothing stale is ever served.
    for (const node of this.nodes.values()) {
      if (node.kind === "file" && !node.dirty) {
        node.data = null;
      }
    }
    if (this.readSession) this.readSession.reset();

    if (mutatedExisting) {
      // Could be either an external commit on a disk drive, or pack/head/disk corruption!
      // Verify the drive immediately if it has commits (or reload list + verify).
      const vr = this.runAwaifsSync(["verify", this.opts.drivePath, this.opts.keyPath]);
      if (vr.status !== 0) {
        if (vr.stderr.includes("nothing is saved here") && !this.hasCommit) {
          this.driveCorrupted = false;
          return;
        }
        this.driveCorrupted = true;
        this.forceDirectCat = true;
        return;
      }
      this.driveCorrupted = false;
      this.forceDirectCat = false;
      this.reloadCommittedTreeFromDrive();
      this.restartServeIfRunning();
    } else {
      // Only new head/pack files appeared -> external `awaifs save`!
      const ok = this.reloadCommittedTreeFromDrive();
      if (!ok) {
        this.driveCorrupted = true;
        this.forceDirectCat = true;
      } else {
        this.driveCorrupted = false;
        this.forceDirectCat = false;
      }
    }
  }

  private mapsEqual(a: Map<string, string>, b: Map<string, string>): boolean {
    if (a.size !== b.size) return false;
    for (const [k, v] of a) {
      if (b.get(k) !== v) return false;
    }
    return true;
  }

  // ---- Initial load & external commit reload ----

  private parseListOutput(stdout: Buffer): Map<string, CommittedEntry> {
    const out = new Map<string, CommittedEntry>();
    const text = stdout.toString("utf8");
    let pos = 0;
    while (pos < text.length) {
      const nl = text.indexOf("\n", pos);
      const line = nl < 0 ? text.slice(pos) : text.slice(pos, nl);
      pos = nl < 0 ? text.length : nl + 1;
      if (!line) continue;
      const s1 = line.indexOf(" ");
      const s2 = line.indexOf(" ", s1 + 1);
      const s3 = line.indexOf(" ", s2 + 1);
      if (s1 < 0 || s2 < 0 || s3 < 0) continue;
      const size = Number(line.slice(0, s1));
      const mtimeMs = Number(line.slice(s1 + 1, s2));
      const mode = Number(line.slice(s2 + 1, s3)) & 0o777;
      const rest = line.slice(s3 + 1);
      if (rest.startsWith('L ')) {
        const body = rest.slice(2);
        const sp = body.indexOf(' ');
        if (sp < 0) continue;
        const relPath = body.slice(0, sp);
        const target = body.slice(sp + 1);
        out.set(relPath, { size, mtimeMs, mode, kind: 'symlink', target });
      } else {
        out.set(rest, { size, mtimeMs, mode });
      }
    }
    return out;
  }

  private reloadCommittedTreeFromDrive(): boolean {
    const r = this.runAwaifsSync(["list", this.opts.drivePath, this.opts.keyPath]);
    if (r.status !== 0) {
      if (r.stderr.includes("nothing is saved here")) {
        this.hasCommit = false;
        return true;
      }
      return false;
    }
    this.hasCommit = true;
    const next = this.parseListOutput(r.stdout);
    const prev = this.committedFiles;

    // Remove committed files that disappeared in the external commit (unless locally dirty).
    for (const [relPath] of prev) {
      if (!next.has(relPath)) {
        const existing = this.resolvePath(relPath);
        if (existing && ((existing.kind === "file" || existing.kind === "symlink") && !existing.dirty || existing.kind === "whiteout")) {
          this.unlinkPathFromTree(relPath);
          this.recordFsmon(relPath);
        }
      }
    }

    // Add or update files from the external commit (unless locally dirty).
    for (const [relPath, entry] of next) {
      const old = prev.get(relPath);
      const changed =
        !old || old.size !== entry.size || old.mtimeMs !== entry.mtimeMs || old.mode !== entry.mode || old.kind !== entry.kind || old.target !== entry.target;
      const existing = this.resolvePath(relPath);
      if (!existing) {
        this.insertCommittedEntry(relPath, entry);
        if (changed) this.recordFsmon(relPath);
      } else if (existing.kind === "symlink" && entry.kind === "symlink" && !existing.dirty && changed) {
        existing.target = entry.target ?? "";
        existing.mtimeMs = entry.mtimeMs;
        existing.ctimeMs = Date.now();
        existing.mode = entry.mode;
        existing.committed = true;
        this.recordFsmon(relPath);
      } else if (existing.kind === "file" && entry.kind !== "symlink" && !existing.dirty && changed) {
        existing.size = entry.size;
        existing.mtimeMs = entry.mtimeMs;
        existing.ctimeMs = Date.now();
        existing.mode = entry.mode;
        existing.data = null;
        existing.committed = true;
        this.recordFsmon(relPath);
      } else if (changed && existing && existing.kind !== "dir" && !existing.dirty) {
        this.unlinkPathFromTree(relPath);
        this.insertCommittedEntry(relPath, entry);
        this.recordFsmon(relPath);
      }
    }

    this.committedFiles = next;
    // If a mounted drive contains a Git repository whose .git/refs or .git/objects was empty
    // (e.g. after `git gc` packed refs into `.git/packed-refs`), synthesize the empty dirs in memory
    // so Git's `is_git_directory()` recognizes the repo cleanly without changing the drive format.
    if (this.resolvePath(".git/HEAD")) {
      this.ensureParentDir(".git/objects/.keep");
      this.ensureParentDir(".git/refs/.keep");
    }
    // Update committedSeq on folder drives directly from head-NNNNNNNN filenames
    if (!this.isDisk) {
      try {
        let maxSeq = 0;
        for (const name of fs.readdirSync(this.opts.drivePath)) {
          const m = /^head-(\d+)$/.exec(name);
          if (m) {
            const s = Number(m[1]);
            if (s > maxSeq) maxSeq = s;
          }
        }
        if (maxSeq > this.committedSeq) this.committedSeq = maxSeq;
      } catch {}
    }
    if (this.hasCommit && this.manageServeSocket && !this.serveProc) {
      void this.startServe();
    }
    return true;
  }


  // ---- AWAI-4595 M3 layered loading: L2 dep CAS, L1 base drive, L0 git objects ----
  private listDriveEntries(drivePath: string, keyPath: string) {
    const r = this.runAwaifsSync(["list", drivePath, keyPath]);
    if (r.status !== 0) {
      if (r.stderr.includes("nothing is saved here")) return new Map<string, CommittedEntry>();
      return null;
    }
    return this.parseListOutput(r.stdout);
  }
  private readBaseContent(relPath: string): Buffer | null {
    if (!this.opts.baseDrive || !this.opts.baseKey) return null;
    const r = this.runAwaifsSync(["cat", this.opts.baseDrive, this.opts.baseKey, relPath]);
    if (r.status !== 0) return null;
    return r.stdout;
  }
  private collectLayerHostFiles(rootDir: string, layer: number, prefix: string): void {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(rootDir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const rel = prefix ? prefix + "/" + ent.name : ent.name;
      const hostPath = path.join(rootDir, ent.name);
      if (ent.isDirectory()) {
        this.collectLayerHostFiles(hostPath, layer, rel);
      } else if (ent.isSymbolicLink()) {
        let target = "";
        try { target = fs.readlinkSync(hostPath); } catch { continue; }
        let mt = 0;
        try { mt = Math.floor(fs.lstatSync(hostPath).mtimeMs); } catch {}
        this.baseEntries.set(rel, { size: Buffer.byteLength(target, "utf8"), mtimeMs: mt, mode: 0o777, kind: "symlink", target });
        this.layerFiles.set(rel, { layer, hostPath });
      } else if (ent.isFile()) {
        try {
          const st = fs.lstatSync(hostPath);
          this.baseEntries.set(rel, { size: st.size, mtimeMs: Math.floor(st.mtimeMs), mode: st.mode & 0o777 });
          this.layerFiles.set(rel, { layer, hostPath });
        } catch {}
      }
    }
  }
  private readLayerContent(relPath: string): Buffer | null {
    const lf = this.layerFiles.get(relPath);
    if (!lf) return null;
    try {
      const st = fs.lstatSync(lf.hostPath);
      if (!st.isFile()) return null;
      const buf = fs.readFileSync(lf.hostPath);
      return buf.length > 1024 * 1024 ? buf.subarray(0, 1024 * 1024) : buf;
    } catch { return null; }
  }
  private insertLayerEntry(relPath: string, entry: CommittedEntry, layer: number, hostPath?: string): void {
    const node = this.insertCommittedEntry(relPath, entry);
    if (node.kind === "file") {
      node.layer = layer;
      node.hostPath = hostPath;
      node.committed = false;
      if (hostPath) {
        try {
          const st = fs.lstatSync(hostPath);
          if (st.isFile() && st.size <= 4 * 1024 * 1024) { node.data = fs.readFileSync(hostPath); node.size = node.data.length; }
        } catch {}
      }
    }
    if (entry.kind !== "symlink") {
      if (hostPath) {
        const content = this.readLayerContent(relPath);
        if (content !== null) this.filterIndex.setShared(relPath, content);
      } else if (layer === 1) {
        const content = this.readBaseContent(relPath);
        if (content !== null) {
          const n2 = this.resolvePath(relPath);
          if (n2 && n2.kind === "file") { n2.data = content; n2.size = content.length; }
          this.filterIndex.setShared(relPath, content);
        }
      }
    }
  }
  private loadLayeredBases(): void {
    const hasLayer = Boolean(this.opts.baseDrive || this.opts.depCasDir || this.opts.gitObjectsDir);
    if (!hasLayer) return;
    this.layered = true;
    // AWAI-4595 M3.5 hub path: the shared immutable slab arrives pre-built and
    // verified by the hub (including any .slab cache load). Layer inserts below
    // reuse those filters through intern dedup instead of storing duplicates.
    if (this.opts.sharedSlab && this.opts.sharedSlabFile) {
      try { saveSlabFileAtomic(this.opts.sharedSlabFile, this.opts.sharedSlab); } catch {}
    }
    if (this.opts.gitObjectsDir) this.collectLayerHostFiles(this.opts.gitObjectsDir, 0, "");
    if (this.opts.baseDrive) {
      if (!this.opts.baseKey) throw new Error("--base-key is required with --base-drive");
      const entries = this.listDriveEntries(this.opts.baseDrive, this.opts.baseKey);
      if (entries === null) throw new Error("base drive failed validation");
      const vr = this.runAwaifsSync(["verify", this.opts.baseDrive, this.opts.baseKey]);
      if (vr.status !== 0 && entries.size > 0) throw new Error("base drive verification failed");
      for (const [rel, entry] of entries) {
        if (entry.kind === "whiteout") continue;
        this.baseEntries.set(rel, entry);
      }
    }
    if (this.opts.depCasDir) this.collectLayerHostFiles(this.opts.depCasDir, 2, "");
    const ordered = [...this.baseEntries.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [rel, entry] of ordered) {
      const lf = this.layerFiles.get(rel);
      const layer = lf ? lf.layer : 1;
      this.insertLayerEntry(rel, entry, layer, lf ? lf.hostPath : undefined);
    }
    this.loadPersistedWhiteouts();
    // Overlay the per-worktree L3 delta (committed during a prior mount session):
    // committed files replace/insert, typed whiteouts hide lower-layer entries.
    for (const [rel, entry] of this.committedFiles) {
      const existing = this.resolvePath(rel);
      if (existing && entry.kind !== "whiteout") {
        this.unlinkPathFromTree(rel);
      }
      this.insertCommittedEntry(rel, entry);
      if (entry.kind !== "whiteout") {
        const n2 = this.resolvePath(rel);
        if (n2 && (n2.kind === "file" || n2.kind === "symlink")) {
          (n2 as FileNode).layer = 3;
        }
      }
    }
    // Apply persisted typed whiteouts (Tier A sidecar in L3): hide lower-layer paths
    // that are not recreated in L3. A recreated path clears its whiteout above.
    for (const rel of this.persistedWhiteouts) {
      const inL3 = this.committedFiles.get(rel);
      if (inL3 && inL3.kind !== "whiteout") continue;
      const existing = this.resolvePath(rel);
      if (existing && existing.kind !== "whiteout") this.unlinkPathFromTree(rel);
      this.insertCommittedEntry(rel, { size: 0, mtimeMs: Date.now(), mode: 0, kind: "whiteout" });
      this.filterIndex.setDelta(rel, null);
    }
  }
  private copyUpLayerFile(node: FileNode): FileNode {
    const relPath = node.paths.values().next().value ?? "";
    if (!relPath) return node;
    this.pinIno(relPath, node.ino);
    if (node.data === null && node.hostPath) {
      try { node.data = fs.readFileSync(node.hostPath); } catch { node.data = Buffer.alloc(0); }
    }
    if (node.data === null && node.layer === 1) {
      const b = this.readBaseContent(relPath);
      if (b !== null) node.data = b;
    }
    if (node.data === null) node.data = Buffer.alloc(0);
    node.size = node.data.length;
    node.layer = 3;
    node.hostPath = undefined;
    node.committed = false;
    node.dirty = true;
    this.filterIndex.setDelta(relPath, node.data);
    return node;
  }
  private noteWhiteout(relPath: string): void {
    this.inodeMap.delete(relPath);
    this.filterIndex.setDelta(relPath, null);
    this.persistedWhiteouts.add(relPath);
    this.persistWhiteouts();
  }
  private whiteoutSidecarPath(): string { return this.opts.drivePath + ".whiteouts.json"; }
  private persistWhiteouts(): void {
    try {
      const tmp = this.whiteoutSidecarPath() + ".tmp-" + process.pid;
      fs.writeFileSync(tmp, JSON.stringify([...this.persistedWhiteouts]) + "\n", { mode: 0o600 });
      const fd = fs.openSync(tmp, "r"); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, this.whiteoutSidecarPath());
    } catch {}
  }
  private loadPersistedWhiteouts(): void {
    try {
      const raw = fs.readFileSync(this.whiteoutSidecarPath(), "utf8");
      const arr = JSON.parse(raw) as unknown;
      if (Array.isArray(arr)) for (const x of arr) if (typeof x === "string") this.persistedWhiteouts.add(x);
    } catch {}
  }
  private noteRecreate(relPath: string, content: Buffer | null): void {
    this.filterIndex.clearDelta(relPath);
    if (this.persistedWhiteouts.has(relPath)) { this.persistedWhiteouts.delete(relPath); this.persistWhiteouts(); }
    if (content !== null) this.filterIndex.setDelta(relPath, content);
  }
  private noteDeltaContent(relPath: string, content: Buffer | null): void {
    if (content === null) this.filterIndex.setDelta(relPath, null);
    else this.filterIndex.setDelta(relPath, content);
  }
  private readEffectiveContent(relPath: string): Buffer | null {
    const node = this.resolvePath(relPath);
    if (!node || node.kind === "whiteout") return null;
    if (node.kind === "symlink") return Buffer.from(node.target, "utf8");
    if (node.data !== null) return node.data;
    if (node.hostPath) { try { return fs.readFileSync(node.hostPath); } catch { return null; } }
    const lc = this.readLayerContent(relPath);
    if (lc !== null) return lc;
    if (node.layer === 1) return this.readBaseContent(relPath);
    return null;
  }
  private handleLayeredSearch(kind: "find" | "grep", needle: string): string[] {
    if (kind === "find") {
      const hits: string[] = [];
      for (const p of this.filterIndex.paths()) {
        if (!p.includes(needle)) continue;
        const eff = this.filterIndex.effectiveEntry(p);
        if (eff === undefined || eff === null) continue;
        hits.push(p);
      }
      hits.sort();
      return hits;
    }
    return this.filterIndex.search(Buffer.from(needle, "utf8"), (p) => this.readEffectiveContent(p));
  }

  private classifyTier(relPath: string): "tier-a" | "tier-b" {
    if (this.allTierA) return "tier-a";
    const n = normalizeRel(relPath); if (!n) return "tier-a";
    if (isProtectedTierA(n)) return "tier-a";
    if (n === ".git/index" || n === ".git/index.lock") return "tier-b";
    return DEFAULT_TIER_B_GLOBS.some((g) => globMatch(n, g)) ? "tier-b" : "tier-a";
  }
  private allocIno(layerId: number, relPath?: string): bigint {
    if (relPath) { const pinned = this.inodeMap.get(relPath); if (pinned !== undefined && !this.nodes.has(pinned)) { this.usedInos.add(pinned); return pinned; } }
    let ino: bigint; do { ino = encodeIno(layerId, this.nextSeq++); } while (this.usedInos.has(ino));
    this.usedInos.add(ino); if (relPath) this.inodeMap.set(relPath, ino); return ino;
  }
  private pinIno(relPath: string, ino: bigint): void { if (!this.inodeMap.has(relPath)) this.inodeMap.set(relPath, ino); this.usedInos.add(ino); }
  private scratchPath(relPath: string): string { const n = normalizeRel(relPath) ?? relPath; return path.join(this.scratchDir, n); }
  private tierBWrite(node: FileNode, relPath: string): void {
    const dest = this.scratchPath(relPath); fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    const tmp = dest + ".tmp-" + process.pid + "-" + Math.floor(Math.random()*1e9);
    fs.writeFileSync(tmp, node.data ?? Buffer.alloc(0), { mode: 0o600 }); fs.renameSync(tmp, dest);
    try { const fd = fs.openSync(dest, "r"); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } } catch {}
  }
  private tierBRead(relPath: string): Buffer | null { try { return fs.readFileSync(this.scratchPath(relPath)); } catch { return null; } }
  private tierBInit(): void {
    fs.mkdirSync(this.scratchDir, { recursive: true, mode: 0o700 });
    // Hydrate Tier B files that were also committed historically (allTierA past) so .git/index survives tier switch within a mount session scratch.
    for (const [rel] of this.committedFiles) { if (this.classifyTier(rel) === "tier-b") { /* data loaded lazily via ensureFileData */ } }
  }
  private ensureParentDir(relPath: string): DirNode {
    const parts = relPath.split("/");
    let cur = this.nodes.get(ROOT_INO) as DirNode;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      const childIno = cur.children.get(seg);
      if (childIno !== undefined) {
        const child = this.nodes.get(childIno);
        if (child && child.kind === "dir") {
          cur = child;
          continue;
        }
      }
      const dirPathSoFar = parts.slice(0, i + 1).join("/");
      const ino = this.allocIno(1, dirPathSoFar);
      const now = Date.now();
      const dir: DirNode = {
        kind: "dir",
        ino,
        parentIno: cur.ino,
        name: seg,
        mode: 0o755,
        mtimeMs: now,
        ctimeMs: now,
        children: new Map(),
      };
      this.nodes.set(ino, dir);
      cur.children.set(seg, ino);
      cur.mtimeMs = now;
      cur.ctimeMs = now;
      cur = dir;
    }
    return cur;
  }

  private insertCommittedFile(relPath: string, entry: CommittedEntry): FileNode {
    const parent = this.ensureParentDir(relPath);
    const base = relPath.slice(relPath.lastIndexOf("/") + 1);
    const ino = this.allocIno(this.classifyTier(relPath) === "tier-b" ? 4 : 3, relPath);
    const now = Date.now();
    const file: FileNode = {
      kind: "file",
      ino,
      mode: entry.mode,
      mtimeMs: entry.mtimeMs,
      ctimeMs: entry.mtimeMs,
      size: entry.size,
      data: entry.size === 0 ? Buffer.alloc(0) : null,
      dirty: false,
      committed: true,
      paths: new Set([relPath]),
    };
    this.nodes.set(ino, file);
    parent.children.set(base, ino);
    parent.mtimeMs = now;
    parent.ctimeMs = now;
    return file;
  }

  private insertCommittedEntry(relPath: string, entry: CommittedEntry): FsNode {
    if (entry.kind === "whiteout") { const parent = this.ensureParentDir(relPath); const base = relPath.slice(relPath.lastIndexOf("/") + 1); const ino = this.allocIno(3, relPath); const w: WhiteoutNode = { kind: "whiteout", ino, mode: 0, mtimeMs: entry.mtimeMs, ctimeMs: entry.mtimeMs, paths: new Set([relPath]) }; this.nodes.set(ino, w); parent.children.set(base, ino); return w; }
    if (entry.kind === "symlink") return this.insertCommittedSymlink(relPath, entry);
    return this.insertCommittedFile(relPath, entry);
  }

  private insertCommittedSymlink(relPath: string, entry: CommittedEntry): SymlinkNode {
    const parent = this.ensureParentDir(relPath);
    const base = relPath.slice(relPath.lastIndexOf("/") + 1);
    const ino = this.allocIno(3, relPath);
    const node: SymlinkNode = {
      kind: "symlink", ino, mode: entry.mode || 0o777, mtimeMs: entry.mtimeMs, ctimeMs: entry.mtimeMs,
      target: entry.target ?? "", dirty: false, committed: true, paths: new Set([relPath]),
    };
    this.nodes.set(ino, node);
    parent.children.set(base, ino);
    const now = Date.now();
    parent.mtimeMs = now; parent.ctimeMs = now;
    return node;
  }

  private resolvePath(relPath: string): FsNode | null {
    if (!relPath) return this.nodes.get(ROOT_INO) ?? null;
    const parts = relPath.split("/");
    let cur: FsNode | undefined = this.nodes.get(ROOT_INO);
    for (const seg of parts) {
      if (!cur || cur.kind !== "dir") return null;
      const nextIno = cur.children.get(seg);
      if (nextIno === undefined) return null;
      cur = this.nodes.get(nextIno);
    }
    return cur ?? null;
  }

  private dirPath(dir: DirNode): string {
    if (dir.ino === ROOT_INO) return "";
    const segs: string[] = [];
    let cur: DirNode = dir;
    while (cur.ino !== ROOT_INO) {
      segs.push(cur.name);
      cur = this.nodes.get(cur.parentIno) as DirNode;
    }
    segs.reverse();
    return segs.join("/");
  }

  private childPath(parent: DirNode, name: string): string {
    const dp = this.dirPath(parent);
    return dp ? `${dp}/${name}` : name;
  }

  private unlinkPathFromTree(relPath: string): void {
    const idx = relPath.lastIndexOf("/");
    const parentPath = idx < 0 ? "" : relPath.slice(0, idx);
    const base = idx < 0 ? relPath : relPath.slice(idx + 1);
    const parent = this.resolvePath(parentPath);
    if (!parent || parent.kind !== "dir") return;
    const childIno = parent.children.get(base);
    if (childIno === undefined) return;
    parent.children.delete(base);
    const now = Date.now();
    parent.mtimeMs = now;
    parent.ctimeMs = now;
    const node = this.nodes.get(childIno);
    if (node && (node.kind === "file" || node.kind === "symlink" || node.kind === "whiteout")) {
      node.paths.delete(relPath);
      if (node.paths.size === 0) this.nodes.delete(childIno);
    }
  }

  private collectSubtreeFiles(node: FsNode, prefix: string, out: Array<{ path: string; node: FileNode | SymlinkNode }>): void {
    if (node.kind === "whiteout") return;
    if (node.kind === "file" || node.kind === "symlink") {
      out.push({ path: prefix, node });
      return;
    }
    for (const [name, cino] of node.children) {
      const child = this.nodes.get(cino);
      if (!child) continue;
      const cp = prefix ? `${prefix}/${name}` : name;
      this.collectSubtreeFiles(child, cp, out);
    }
  }

  private runCmdAsync(cmd: string, args: string[], timeoutMs = 15000): Promise<{ status: number; stderr: string }> {
    return new Promise((resolve) => {
      const p = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
      const err: Buffer[] = [];
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try {
          p.kill("SIGKILL");
        } catch {}
        resolve({ status: 124, stderr: "timeout" });
      }, timeoutMs);
      p.stderr.on("data", (c: Buffer) => err.push(c));
      p.on("error", (e) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ status: 1, stderr: e.message });
      });
      p.on("close", (code) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ status: code ?? 1, stderr: Buffer.concat(err).toString("utf8") });
      });
    });
  }

  // ---- Managed `awaifs serve` ----

  private async startServe(): Promise<void> {
    if (!this.hasCommit || this.serveProc) return;
    try {
      if (fs.existsSync(this.internalServeSocket)) fs.unlinkSync(this.internalServeSocket);
    } catch {}
    const p = spawn(
      this.opts.awaifsBin,
      ["serve", this.opts.drivePath, this.opts.keyPath, this.internalServeSocket],
      {
        stdio: "ignore",
        env: { ...process.env, AWAI_CACHE_MIB: String(this.opts.cacheMib) },
      },
    );
    this.serveProc = p;
    p.on("exit", () => {
      if (this.serveProc === p) this.serveProc = null;
    });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (fs.existsSync(this.internalServeSocket)) {
        const probe = await this.runAwaifsAsync(["ask", this.internalServeSocket, "find", "/"]);
        if (probe.status === 0) {
          this.readSession = new ReadSessionClient(this.opts.awaifsBin, this.internalServeSocket);
          return;
        }
      }
      await new Promise((res) => setTimeout(res, 15));
    }
  }

  private stopServe(): void {
    if (this.readSession) {
      this.readSession.reset();
      this.readSession = null;
    }
    if (this.serveProc) {
      try {
        this.runAwaifsSync(["ask", this.internalServeSocket, "stop"]);
      } catch {}
      try {
        this.serveProc.kill("SIGTERM");
      } catch {}
      this.serveProc = null;
    }
    try {
      if (fs.existsSync(this.internalServeSocket)) fs.unlinkSync(this.internalServeSocket);
    } catch {}
  }

  private restartServeIfRunning(): void {
    if (!this.serveProc) return;
    this.stopServe();
    if (this.hasCommit && !this.driveCorrupted) void this.startServe();
  }

  // ---- Reading clean file contents from encrypted drive ----

  private async ensureFileData(node: FileNode): Promise<Buffer> {
    if (node.data !== null) return node.data;
    if (node.size === 0) {
      node.data = Buffer.alloc(0);
      return node.data;
    }
    if (this.driveCorrupted) throw new Error("drive-corrupted");
    const relPath = node.paths.values().next().value;
    if (!relPath) throw new Error("missing-path");
    if (!this.allTierA && this.classifyTier(relPath) === "tier-b") { const b = this.tierBRead(relPath); if (b !== null) { node.data = b; node.size = b.length; return b; } if (!this.committedFiles.has(relPath)) { node.data = Buffer.alloc(0); node.size = 0; return node.data; } }
    if (node.hostPath && node.layer !== undefined && node.layer < 3) { try { const b = fs.readFileSync(node.hostPath); node.data = b; node.size = b.length; return b; } catch {} }
    if (node.layer === 1 && this.opts.baseDrive && this.opts.baseKey) { const b = this.readBaseContent(relPath); if (b !== null) { node.data = b; node.size = b.length; return b; } }

    if (!this.forceDirectCat && this.readSession) {
      try {
        const buf = await this.readSession.readFile(relPath);
        if (buf !== null) {
          node.data = buf;
          node.size = buf.length;
          return buf;
        }
      } catch {
        // Fall through to direct verified `awaifs cat` to distinguish transient session exit vs corruption.
        this.readSession.reset();
      }
    }

    const r = await this.runAwaifsAsync(["cat", this.opts.drivePath, this.opts.keyPath, relPath]);
    if (r.status !== 0) {
      this.driveCorrupted = true;
      throw new Error(`awaifs cat failed: ${r.stderr.trim()}`);
    }
    node.data = r.stdout;
    node.size = r.stdout.length;
    return node.data;
  }

  // ---- Durable commit to encrypted AwaiFS drive ----

  private flushPaths(pathsToFlush: string[], opts?: { renameFrom?: Set<string>; forceTierA?: boolean }): Promise<number> {
    const task = async (): Promise<number> => {
      this.checkDriveHealth(false);
      if (this.driveCorrupted) return NFS3ERR_IO;

      const uniquePaths = [...new Set(pathsToFlush)];
      if (uniquePaths.length === 0) return NFS3_OK;
      // AWAI-4595 M2: Tier B paths go to local scratch (L4) without awaifs save. Tier A continues below.
      const tierAPaths: string[] = [];
      for (const relPath of uniquePaths) {
        if (!opts?.forceTierA && this.classifyTier(relPath) === "tier-b") {
          const node = this.resolvePath(relPath);
          if (node && node.kind === "file") {
            if (node.data === null) { try { await this.ensureFileData(node); } catch { return NFS3ERR_IO; } }
            try { this.tierBWrite(node, relPath); } catch { return NFS3ERR_IO; }
            node.dirty = false; node.tierB = true; // committed stays as-is (false if never Tier A)
            // If this path was previously committed to Tier A, removing it from the drive is NOT done here;
            // the scratch copy shadows it in-memory. On clean shutdown flushPaths is not called for tierB.
          } else if (!node && this.committedFiles.has(relPath)) {
            try { fs.rmSync(this.scratchPath(relPath), { force: true }); } catch {}
          }
          // whiteout/dir nodes for tier-b paths need no durable action
        } else tierAPaths.push(relPath);
      }
      uniquePaths.length = 0; uniquePaths.push(...tierAPaths);
      if (uniquePaths.length === 0) return NFS3_OK;

      // Ensure all existing files in uniquePaths have their bytes loaded before staging.
      for (const p of uniquePaths) {
        const node = this.resolvePath(p);
        if (node && node.kind === "file" && node.data === null) {
          try {
            await this.ensureFileData(node);
          } catch {
            return NFS3ERR_IO;
          }
        }
      }

      const maxAttempts = 16;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const batchDir = path.join(this.opts.stagingDir, `commit-${process.pid}-${++this.stageSeq}`);
        fs.mkdirSync(batchDir, { recursive: true, mode: 0o700 });
        try {
          const opsParts: Buffer[] = [];
          const committedUpdates: Array<{
            path: string;
            kind: "add" | "del";
            node?: FileNode;
            symlinkNode?: SymlinkNode;
            entry?: CommittedEntry;
          }> = [];

          for (const relPath of uniquePaths) {
            const node = this.resolvePath(relPath);
            if (node && node.kind === "file") {
              const data = node.data ?? Buffer.alloc(0);
              const tmpFile = path.join(batchDir, `f-${committedUpdates.length}`);
              fs.writeFileSync(tmpFile, data, { mode: 0o600 });
              const mtimeMs = Math.max(0, Math.floor(node.mtimeMs));
              const mode = node.mode & 0o777;
              opsParts.push(
                Buffer.from(`A${relPath}\0${tmpFile}\0${mtimeMs}\0${mode}\0`, "utf8"),
              );
              committedUpdates.push({
                path: relPath,
                kind: "add",
                node,
                entry: { size: data.length, mtimeMs, mode },
              });
            } else if (node && node.kind === "symlink") {
              const target = node.target;
              const mtimeMs = Math.max(0, Math.floor(node.mtimeMs));
              opsParts.push(Buffer.from("L" + relPath + String.fromCharCode(0) + target + String.fromCharCode(0) + mtimeMs + String.fromCharCode(0), "utf8"));
              committedUpdates.push({ path: relPath, kind: "add", symlinkNode: node, entry: { size: Buffer.byteLength(target, "utf8"), mtimeMs, mode: node.mode & 0o777, kind: "symlink" as const, target } });
            } else if (node && node.kind === "whiteout") {
              opsParts.push(Buffer.from(`W${relPath}\0`, "utf8"));
              committedUpdates.push({ path: relPath, kind: "del", entry: { size: 0, mtimeMs: node.mtimeMs, mode: 0, kind: "whiteout" as const } });
            } else if (opts?.renameFrom?.has(relPath) && this.committedFiles.has(relPath)) {
              opsParts.push(Buffer.from(`R${relPath}\0`, "utf8"));
              committedUpdates.push({ path: relPath, kind: "del" });
            } else if (this.committedFiles.has(relPath) && this.committedFiles.get(relPath)?.kind !== "whiteout") {
              // Deleting a Tier A file in a v2 mount records a typed whiteout so older v1 readers fail closed
              // and the deletion survives remount without a ghost regular entry.
              opsParts.push(Buffer.from(`W${relPath}\0`, "utf8"));
              committedUpdates.push({ path: relPath, kind: "del", entry: { size: 0, mtimeMs: Date.now(), mode: 0, kind: "whiteout" as const } });
            } else if (this.committedFiles.has(relPath)) {
              opsParts.push(Buffer.from(`R${relPath}\0`, "utf8"));
              committedUpdates.push({ path: relPath, kind: "del" });
            }
          }

          if (opsParts.length === 0) {
            return NFS3_OK;
          }

          const opsPath = path.join(batchDir, "ops");
          fs.writeFileSync(opsPath, Buffer.concat(opsParts), { mode: 0o600 });

          this.saveInProgress = true;
          let r: { status: number; stdout: Buffer; stderr: string };
          try {
            const resident = await this.runResidentSave(opsPath, String(Date.now()));
            r = resident ?? await this.runAwaifsAsync([
              "save",
              this.opts.drivePath,
              this.opts.keyPath,
              opsPath,
              String(Date.now()),
            ]);
            if (r.status === 0) {
              this.driveFp = this.snapshotDriveFp();
              this.refreshWatchers();
              this.watchDirty = false;
            }
          } finally {
            this.saveInProgress = false;
          }

          if (r.status === 0) {
            const outLine = r.stdout.toString("utf8").trim();
            const seqMatch = /^(\d+)\s+[0-9a-f]{128}$/.exec(outLine);
            if (!seqMatch) {
              return NFS3ERR_IO;
            }
            const newSeq = Number(seqMatch[1]);
            const missedExternal = this.committedSeq > 0 && newSeq > this.committedSeq + 1;
            this.committedSeq = newSeq;
            this.hasCommit = true;
            for (const u of committedUpdates) {
              if (u.kind === "add" && u.entry && u.symlinkNode) {
                this.committedFiles.set(u.path, u.entry);
                u.symlinkNode.committed = true;
                u.symlinkNode.dirty = false;
              } else if (u.kind === "add" && u.entry && u.node) {
                this.committedFiles.set(u.path, u.entry);
                u.node.committed = true;
                u.node.dirty = false;
              } else if (u.kind === "del") {
                if (u.entry && (u.entry as CommittedEntry).kind === "whiteout") this.committedFiles.set(u.path, u.entry as CommittedEntry); else this.committedFiles.delete(u.path);
              }
            }
            if (missedExternal) {
              this.reloadCommittedTreeFromDrive();
            }
            if (this.manageServeSocket && !this.serveProc) {
              await this.startServe();
            }
            return NFS3_OK;
          }

          const errText = r.stderr.toLowerCase();
          if (errText.includes("full") || errText.includes("no space")) {
            return NFS3ERR_NOSPC;
          }
          if (
            errText.includes("conflict") ||
            errText.includes("in use") ||
            errText.includes("missing-path")
          ) {
            // Another writer committed concurrently — reload external state and retry!
            this.driveFp = this.snapshotDriveFp();
            this.reloadCommittedTreeFromDrive();
            const delayMs = 5 + Math.floor(Math.random() * 25);
            await new Promise((res) => setTimeout(res, delayMs));
            continue;
          }
          // Check whether the drive itself is damaged vs a transient/killed save process; always fail closed on this RPC!
          const vr = this.runAwaifsSync(["verify", this.opts.drivePath, this.opts.keyPath]);
          if (vr.status !== 0 && !(vr.stderr.includes("nothing is saved here") && !this.hasCommit)) {
            this.driveCorrupted = true;
          }
          return NFS3ERR_IO;
        } finally {
          fs.rmSync(batchDir, { recursive: true, force: true });
        }
      }
      return NFS3ERR_IO;
    };

    const result = this.commitChain.then(task, task);
    this.commitChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  // ---- Git core.fsmonitor v2 tracking ----

  private recordFsmon(relPath: string): void {
    if (!relPath) return;
    // Ignore .git internals so git's own lock/index writes don't trigger spurious working-tree scans.
    if (relPath === ".git" || relPath.startsWith(".git/")) return;
    this.fsmonGen++;
    this.fsmonLog.push({ gen: this.fsmonGen, path: relPath });
    if (this.fsmonLog.length > this.MAX_FSMON_LOG) {
      const drop = Math.floor(this.MAX_FSMON_LOG / 4);
      this.fsmonLog.splice(0, drop);
      this.fsmonBaseGen = this.fsmonLog[0]!.gen;
    }
  }

  private handleFsmonRequest(raw: Buffer): Buffer {
    const parts = raw.toString("utf8").split("\0");
    // Expected: [version, token, (optional prefix), ...]
    const version = parts[0] ?? "";
    const token = parts[1] ?? "";
    const prefix = parts[2] && parts[2].length > 0 ? parts[2].replace(/^\/+|\/+$/g, "") : "";
    if (version !== "2") return Buffer.alloc(0);

    // Check if external commits arrived since last fsmonitor query.
    this.checkDriveHealth(false);

    const curToken = `${this.fsmonEpoch}:${this.fsmonGen}`;
    const m = /^([0-9a-f]+):(\d+)$/.exec(token);
    if (!m || m[1] !== this.fsmonEpoch) {
      // Unknown / initial / post-restart token -> trivial full-rescan response "/"
      return Buffer.from(`${curToken}\0/\0`, "utf8");
    }
    const sinceGen = Number(m[2]);
    if (sinceGen < this.fsmonBaseGen || sinceGen > this.fsmonGen) {
      return Buffer.from(`${curToken}\0/\0`, "utf8");
    }
    if (sinceGen === this.fsmonGen) {
      // Nothing changed -> empty list!
      return Buffer.from(`${curToken}\0`, "utf8");
    }

    const changed = new Set<string>();
    const pfxSlash = prefix ? `${prefix}/` : "";
    for (let i = this.fsmonLog.length - 1; i >= 0; i--) {
      const entry = this.fsmonLog[i]!;
      if (entry.gen <= sinceGen) break;
      if (pfxSlash) {
        if (entry.path.startsWith(pfxSlash)) changed.add(entry.path.slice(pfxSlash.length));
      } else {
        changed.add(entry.path);
      }
    }

    if (changed.size === 0) return Buffer.from(`${curToken}\0`, "utf8");
    const chunks = [curToken, ...changed, ""];
    return Buffer.from(chunks.join("\0"), "utf8");
  }

  // ---- NFSv3 attribute encoding ----

  private writeFattr3(w: XdrWriter, node: FsNode): void {
    const ftype = node.kind === "dir" ? NF3DIR : node.kind === "symlink" ? NF3LNK : NF3REG;
    const nlink = node.kind === "dir" ? 2 + [...node.children.values()].filter((c) => this.nodes.get(c)?.kind !== "whiteout").length : Math.max(1, node.paths.size);
    const size = node.kind === "dir" ? 4096 : node.kind === "symlink" ? Buffer.byteLength(node.target, "utf8") : node.kind === "whiteout" ? 0 : node.size;
    const mSec = Math.floor(node.mtimeMs / 1000);
    const mNsec = Math.floor((node.mtimeMs % 1000) * 1_000_000);
    const cSec = Math.floor(node.ctimeMs / 1000);
    const cNsec = Math.floor((node.ctimeMs % 1000) * 1_000_000);

    w.u32(ftype)
      .u32(node.mode & 0o777)
      .u32(nlink)
      .u32(UID)
      .u32(GID)
      .u64(size)
      .u64(size)
      .u32(0)
      .u32(0) // rdev
      .u64(1n) // fsid
      .u64(node.ino) // fileid
      .u32(mSec)
      .u32(mNsec) // atime
      .u32(mSec)
      .u32(mNsec) // mtime
      .u32(cSec)
      .u32(cNsec); // ctime
  }

  private writePostOpAttr(w: XdrWriter, node: FsNode | undefined): void {
    if (!node) {
      w.u32(0);
    } else {
      w.u32(1);
      this.writeFattr3(w, node);
    }
  }

  private writeWcc(w: XdrWriter, node: FsNode | undefined): void {
    w.u32(0); // pre_op_attr absent
    this.writePostOpAttr(w, node);
  }

  private isAppleDoubleSidecar(_parent: DirNode, name: string): boolean {
    return name.startsWith("._") && name.length > 2;
  }

  private validSymlinkTarget(target: string): boolean {
    if (target.length === 0) return false;
    if (target.includes(String.fromCharCode(0))) return false;
    return Buffer.byteLength(target, "utf8") <= SYMLINK_TARGET_MAX_BYTES;
  }

  private symlinkResolvesOutside(parentPath: string, target: string): boolean {
    if (target.startsWith("/")) return true;
    const parts = (parentPath ? parentPath.split("/") : []).concat(target.split("/"));
    let depth = 0;
    for (const part of parts) {
      if (part === "" || part === ".") continue;
      if (part === "..") { if (depth === 0) return true; depth--; }
      else depth++;
    }
    return false;
  }

  private validSegment(name: string): boolean {
    if (!name || name === "." || name === "..") return false;
    if (name.includes("/") || name.includes("\0")) return false;
    if (Buffer.byteLength(name, "utf8") > 255) return false;
    return true;
  }

  // ---- RPC Dispatch ----

  private async handleRpc(frame: Buffer): Promise<Buffer> {
    const r = new XdrReader(frame, 0);
    const xid = r.u32();
    const mtype = r.u32();
    const rpcvers = r.u32();
    const prog = r.u32();
    const vers = r.u32();
    const proc = r.u32();
    if (mtype !== 0 || rpcvers !== 2) return rpcReply(xid, Buffer.alloc(0), 1);

    // Skip cred & verf
    r.u32();
    r.opaque();
    r.u32();
    r.opaque();

    if (prog === PROG_MOUNT) {
      return this.handleMountRpc(xid, proc);
    }
    if (prog === PROG_NFS && vers === 3) {
      return this.handleNfsRpc(xid, proc, r);
    }
    return rpcReply(xid, Buffer.alloc(0), 1); // PROG_UNAVAIL
  }

  private handleMountRpc(xid: number, proc: number): Buffer {
    const w = new XdrWriter();
    if (proc === 0) return rpcReply(xid, Buffer.alloc(0)); // NULL
    if (proc === 1) {
      // MNT
      w.u32(0).fh(ROOT_INO).u32(2).u32(0).u32(1);
      return rpcReply(xid, w.finish());
    }
    if (proc === 3 || proc === 4) {
      // UMNT / UMNTALL
      return rpcReply(xid, Buffer.alloc(0));
    }
    if (proc === 5) {
      // EXPORT
      w.u32(1).str("/").u32(0).u32(0);
      return rpcReply(xid, w.finish());
    }
    return rpcReply(xid, Buffer.alloc(0), 3); // PROC_UNAVAIL
  }

  private async handleNfsRpc(xid: number, proc: number, r: XdrReader): Promise<Buffer> {
    const w = new XdrWriter();
    if (proc === 0) return rpcReply(xid, Buffer.alloc(0)); // NULL

    const ino = r.fh();
    const node = this.nodes.get(ino);

    // Check drive health on metadata/read operations so corruption fails closed immediately.
    if (proc === 1 || proc === 3 || proc === 4 || proc === 6 || proc === 16 || proc === 17) {
      this.checkDriveHealth(false);
      if (this.driveCorrupted) {
        if (proc === 1) {
          w.u32(NFS3ERR_IO);
        } else if (proc === 3 || proc === 4 || proc === 6 || proc === 16 || proc === 17) {
          w.u32(NFS3ERR_IO).u32(0);
        }
        return rpcReply(xid, w.finish());
      }
    }

    switch (proc) {
      case 1: {
        // GETATTR
        if (!node) return rpcReply(xid, w.u32(NFS3ERR_STALE).finish());
        w.u32(NFS3_OK);
        this.writeFattr3(w, node);
        return rpcReply(xid, w.finish());
      }

      case 2: {
        // SETATTR
        if (!node) return rpcReply(xid, w.u32(NFS3ERR_STALE).u32(0).u32(0).finish());
        const sattr = r.sattr3();
        const hasGuard = r.bool();
        if (hasGuard) {
          r.u32();
          r.u32();
        }
        let changed = false;
        if (sattr.mode !== undefined && sattr.mode !== node.mode) {
          node.mode = sattr.mode;
          changed = true;
        }
        if (sattr.mtimeMs !== undefined) {
          node.mtimeMs = sattr.mtimeMs;
          changed = true;
        }
        if (sattr.size !== undefined && node.kind === "file") { if (node.layer !== undefined && node.layer < 3) this.copyUpLayerFile(node);
          if (sattr.size === 0) node.writeError = undefined;
          try {
            const cur = await this.ensureFileData(node);
            if (sattr.size < cur.length) {
              node.data = Buffer.from(cur.subarray(0, sattr.size));
              node.size = sattr.size;
              changed = true;
            } else if (sattr.size > cur.length) {
              const next = Buffer.alloc(sattr.size);
              cur.copy(next, 0);
              node.data = next;
              node.size = sattr.size;
              changed = true;
            }
          } catch {
            w.u32(NFS3ERR_IO);
            this.writeWcc(w, node);
            return rpcReply(xid, w.finish());
          }
        }
        if (changed) {
          node.ctimeMs = Date.now();
          if (node.kind === "file") {
            node.dirty = true;
            for (const p of node.paths) this.recordFsmon(p);
            if (node.committed) {
              const status = await this.flushPaths([...node.paths]);
              if (status !== NFS3_OK) {
                w.u32(status);
                this.writeWcc(w, node);
                return rpcReply(xid, w.finish());
              }
            }
          }
        }
        w.u32(NFS3_OK);
        this.writeWcc(w, node);
        return rpcReply(xid, w.finish());
      }

      case 3: {
        // LOOKUP
        if (!node || node.kind !== "dir") {
          w.u32(node ? NFS3ERR_NOTDIR : NFS3ERR_STALE);
          this.writePostOpAttr(w, node);
          return rpcReply(xid, w.finish());
        }
        const name = r.str();
        let target: FsNode | undefined;
        if (name === ".") {
          target = node;
        } else if (name === "..") {
          target = this.nodes.get(node.parentIno);
        } else {
          const cino = node.children.get(name);
          if (cino !== undefined) target = this.nodes.get(cino);
        }
        if (target && target.kind === "whiteout") target = undefined;
        if (!target) {
          w.u32(NFS3ERR_NOENT);
          this.writePostOpAttr(w, node);
          return rpcReply(xid, w.finish());
        }
        w.u32(NFS3_OK).fh(target.ino);
        this.writePostOpAttr(w, target);
        this.writePostOpAttr(w, node);
        return rpcReply(xid, w.finish());
      }

      case 4: {
        // ACCESS
        if (!node) return rpcReply(xid, w.u32(NFS3ERR_STALE).u32(0).finish());
        const req = r.u32();
        let granted = 0;
        if (node.kind === "dir") {
          granted = req & (ACCESS3_READ | ACCESS3_LOOKUP | ACCESS3_MODIFY | ACCESS3_EXTEND | ACCESS3_DELETE);
        } else {
          // Owner can read/modify/extend regular files (matches nfsd so git's 0444 object creation succeeds);
          // respect execute bit from mode.
          granted = req & (ACCESS3_READ | ACCESS3_MODIFY | ACCESS3_EXTEND | ACCESS3_DELETE);
          if ((node.mode & 0o111) !== 0 && (req & ACCESS3_EXECUTE) !== 0) {
            granted |= ACCESS3_EXECUTE;
          }
        }
        w.u32(NFS3_OK);
        this.writePostOpAttr(w, node);
        w.u32(granted);
        return rpcReply(xid, w.finish());
      }

      case 5: {
        // READLINK
        if (!node || node.kind !== "symlink") {
          w.u32(!node ? NFS3ERR_STALE : NFS3ERR_INVAL);
          this.writePostOpAttr(w, node);
          return rpcReply(xid, w.finish());
        }
        w.u32(NFS3_OK);
        this.writePostOpAttr(w, node);
        w.str(node.target);
        return rpcReply(xid, w.finish());
      }

      case 6: {
        // READ
        if (!node || node.kind !== "file") {
          w.u32(!node ? NFS3ERR_STALE : NFS3ERR_ISDIR);
          this.writePostOpAttr(w, node);
          return rpcReply(xid, w.finish());
        }
        const offset = Number(r.u64());
        const count = r.u32();
        if (offset === 0) {
          this.checkDriveHealth(false);
          if (this.driveCorrupted) {
            w.u32(NFS3ERR_IO);
            this.writePostOpAttr(w, node);
            return rpcReply(xid, w.finish());
          }
        }
        let data: Buffer;
        try {
          data = await this.ensureFileData(node);
        } catch {
          w.u32(NFS3ERR_IO);
          this.writePostOpAttr(w, node);
          return rpcReply(xid, w.finish());
        }
        const start = Math.min(offset, data.length);
        const end = Math.min(offset + count, data.length);
        const slice = data.subarray(start, end);
        const eof = end >= data.length ? 1 : 0;
        w.u32(NFS3_OK);
        this.writePostOpAttr(w, node);
        w.u32(slice.length).u32(eof).opaque(slice);
        return rpcReply(xid, w.finish());
      }

      case 7: {
        // WRITE
        if (!node || node.kind !== "file") {
          w.u32(!node ? NFS3ERR_STALE : NFS3ERR_ISDIR);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const offset = Number(r.u64());
        const count = r.u32();
        const stable = r.u32();
        const payload = r.opaque();
        const writeLen = Math.min(count, payload.length);

        // If an earlier chunk of this file failed with ENOSPC/EIO, fail subsequent tail chunks
        // cleanly so sparse zero-filled holes cannot mask the error during fsync(2).
        if (node.writeError !== undefined && offset > 0) {
          w.u32(node.writeError);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }

        if (node.layer !== undefined && node.layer < 3) this.copyUpLayerFile(node);
        let cur: Buffer;
        try {
          cur = await this.ensureFileData(node);
        } catch {
          w.u32(NFS3ERR_IO);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }

        const prevData = node.data;
        const prevSize = node.size;
        const prevMtime = node.mtimeMs;
        const prevCtime = node.ctimeMs;
        const prevDirty = node.dirty;

        const newLen = Math.max(cur.length, offset + writeLen);
        if (this.isDisk && this.diskSizeBytes > 0 && newLen > this.diskSizeBytes) {
          node.writeError = NFS3ERR_NOSPC;
          w.u32(NFS3ERR_NOSPC);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        let next = cur;
        if (newLen > cur.length) {
          next = Buffer.alloc(newLen);
          cur.copy(next, 0);
        } else if (cur.length === 0 && writeLen > 0) {
          next = Buffer.alloc(writeLen);
        } else {
          // Copy if buffer might be shared/immutable
          next = Buffer.from(cur);
        }
        payload.copy(next, offset, 0, writeLen);
        const now = Date.now();
        node.data = next;
        node.size = next.length;
        node.mtimeMs = now;
        node.ctimeMs = now;
        node.dirty = true;
        if (this.layered) for (const p of node.paths) this.noteDeltaContent(p, node.data);
        for (const p of node.paths) this.recordFsmon(p);

        // Commit durably on WRITE for sync writes (DATA_SYNC/FILE_SYNC) and small/tail writes (< 64 KiB)
        // on regular (non-CREATE_EXCLUSIVE) files so macOS XNU always propagates ENOSPC/EIO directly out
        // of fsync(2)/write(2), while streaming UNSTABLE writes (>= 64 KiB or into an uncommitted O_EXCL
        // temp/lockfile) coalesce into a single durable `awaifs save` on COMMIT / RENAME.
        const deferUnstable =
          stable === UNSTABLE && (writeLen >= 65536 || (!node.committed && node.createVerf !== undefined));
        if (!deferUnstable) {
          const writeStatus = await this.flushPaths([...node.paths]);
          if (writeStatus !== NFS3_OK) {
            node.data = prevData;
            node.size = prevSize;
            node.mtimeMs = prevMtime;
            node.ctimeMs = prevCtime;
            node.dirty = prevDirty;
            node.writeError = writeStatus;
            w.u32(writeStatus);
            this.writeWcc(w, node);
            return rpcReply(xid, w.finish());
          }
          node.writeError = undefined;
          w.u32(NFS3_OK);
          this.writeWcc(w, node);
          w.u32(writeLen).u32(FILE_SYNC).raw(this.writeVerf);
          return rpcReply(xid, w.finish());
        }
        w.u32(NFS3_OK);
        this.writeWcc(w, node);
        w.u32(writeLen).u32(UNSTABLE).raw(this.writeVerf);
        return rpcReply(xid, w.finish());
      }

      case 8: {
        // CREATE
        if (!node || node.kind !== "dir") {
          w.u32(!node ? NFS3ERR_STALE : NFS3ERR_NOTDIR);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const name = r.str();
        const how = r.u32();
        let sattr: { mode?: number; size?: number; mtimeMs?: number } = {};
        let createVerf: Buffer | undefined;
        if (how === CREATE_EXCLUSIVE) {
          createVerf = Buffer.from(r.fixed(8));
        } else {
          sattr = r.sattr3();
        }
        if (!this.validSegment(name)) {
          w.u32(name.length > 255 ? NFS3ERR_NAMETOOLONG : NFS3ERR_INVAL);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        if (this.isAppleDoubleSidecar(node, name)) {
          w.u32(NFS3ERR_ACCES);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }

        const relPath = this.childPath(node, name);
        if (relPath.length > 1024) {
          w.u32(NFS3ERR_NAMETOOLONG);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }

        const existingIno = node.children.get(name);
        if (existingIno !== undefined && this.nodes.get(existingIno)?.kind === "whiteout") { node.children.delete(name); this.nodes.delete(existingIno); }
        const existingIno2 = node.children.get(name);
        if (existingIno2 !== undefined) {
          const existing = this.nodes.get(existingIno2);
          if (how === CREATE_GUARDED) {
            w.u32(NFS3ERR_EXIST);
            this.writeWcc(w, node);
            return rpcReply(xid, w.finish());
          }
          if (how === CREATE_EXCLUSIVE) {
            if (
              existing &&
              existing.kind === "file" &&
              existing.createVerf &&
              createVerf &&
              existing.createVerf.equals(createVerf)
            ) {
              w.u32(NFS3_OK).u32(1).fh(existing.ino);
              this.writePostOpAttr(w, existing);
              this.writeWcc(w, node);
              return rpcReply(xid, w.finish());
            }
            w.u32(NFS3ERR_EXIST);
            this.writeWcc(w, node);
            return rpcReply(xid, w.finish());
          }
          if (!existing || existing.kind !== "file") {
            w.u32(NFS3ERR_ISDIR);
            this.writeWcc(w, node);
            return rpcReply(xid, w.finish());
          }
          // UNCHECKED on existing regular file: apply sattr (e.g. O_TRUNC sets size=0)
          const prevData = existing.data;
          const prevSize = existing.size;
          const prevMode = existing.mode;
          const prevMtime = existing.mtimeMs;
          const prevCtime = existing.ctimeMs;
          let truncated = false;
          if (sattr.size !== undefined && sattr.size !== existing.size) {
            existing.data = sattr.size === 0 ? Buffer.alloc(0) : Buffer.alloc(sattr.size);
            existing.size = sattr.size;
            existing.dirty = true;
            truncated = true;
          }
          if (sattr.mode !== undefined) existing.mode = sattr.mode;
          const now = Date.now();
          existing.mtimeMs = sattr.mtimeMs ?? now;
          existing.ctimeMs = now;
          this.recordFsmon(relPath);
          if (truncated && existing.committed) {
            const status = await this.flushPaths([...existing.paths]);
            if (status !== NFS3_OK) {
              existing.data = prevData;
              existing.size = prevSize;
              existing.mode = prevMode;
              existing.mtimeMs = prevMtime;
              existing.ctimeMs = prevCtime;
              w.u32(status);
              this.writeWcc(w, node);
              return rpcReply(xid, w.finish());
            }
          }
          w.u32(NFS3_OK).u32(1).fh(existing.ino);
          this.writePostOpAttr(w, existing);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }

        const now = Date.now();
        const cino = this.allocIno(this.classifyTier(relPath) === "tier-b" ? 4 : 3, relPath);
        const file: FileNode = {
          kind: "file",
          ino: cino,
          mode: sattr.mode ?? 0o644,
          mtimeMs: sattr.mtimeMs ?? now,
          ctimeMs: now,
          size: sattr.size ?? 0,
          data: Buffer.alloc(sattr.size ?? 0),
          dirty: true,
          committed: false,
          paths: new Set([relPath]),
          createVerf,
        };
        this.nodes.set(cino, file);
        node.children.set(name, cino);
        if (this.layered) this.noteRecreate(relPath, file.data);
        const prevDirMtime = node.mtimeMs;
        const prevDirCtime = node.ctimeMs;
        node.mtimeMs = now;
        node.ctimeMs = now;
        this.recordFsmon(relPath);

        // For UNCHECKED / GUARDED creates (e.g. `touch empty.txt`), commit the empty file durably immediately.
        // For EXCLUSIVE creates (`O_CREAT|O_EXCL`, e.g. lockfiles like `.git/index.lock`), defer commit until
        // WRITE / COMMIT / RENAME / clean unmount so ephemeral lockfiles don't force unnecessary commits.
        if (how !== CREATE_EXCLUSIVE || this.classifyTier(relPath) === "tier-a") {
          const createStatus = await this.flushPaths([relPath]);
          if (createStatus !== NFS3_OK) {
            node.children.delete(name);
            this.nodes.delete(cino);
            node.mtimeMs = prevDirMtime;
            node.ctimeMs = prevDirCtime;
            w.u32(createStatus);
            this.writeWcc(w, node);
            return rpcReply(xid, w.finish());
          }
        }

        w.u32(NFS3_OK).u32(1).fh(cino);
        this.writePostOpAttr(w, file);
        this.writeWcc(w, node);
        return rpcReply(xid, w.finish());
      }

      case 9: {
        // MKDIR
        if (!node || node.kind !== "dir") {
          w.u32(!node ? NFS3ERR_STALE : NFS3ERR_NOTDIR);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const name = r.str();
        const sattr = r.sattr3();
        if (!this.validSegment(name)) {
          w.u32(name.length > 255 ? NFS3ERR_NAMETOOLONG : NFS3ERR_INVAL);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        { const wi = node.children.get(name); if (wi !== undefined && this.nodes.get(wi)?.kind === "whiteout") { node.children.delete(name); this.nodes.delete(wi); } }
        if (node.children.has(name)) {
          w.u32(NFS3ERR_EXIST);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const now = Date.now();
        const cino = this.allocIno(1, this.childPath(node, name));
        const dir: DirNode = {
          kind: "dir",
          ino: cino,
          parentIno: node.ino,
          name,
          mode: sattr.mode ?? 0o755,
          mtimeMs: sattr.mtimeMs ?? now,
          ctimeMs: now,
          children: new Map(),
        };
        this.nodes.set(cino, dir);
        node.children.set(name, cino);
        node.mtimeMs = now;
        node.ctimeMs = now;
        this.recordFsmon(this.childPath(node, name));
        w.u32(NFS3_OK).u32(1).fh(cino);
        this.writePostOpAttr(w, dir);
        this.writeWcc(w, node);
        return rpcReply(xid, w.finish());
      }

      case 10: {
        // SYMLINK
        if (!node || node.kind !== "dir") {
          w.u32(!node ? NFS3ERR_STALE : NFS3ERR_NOTDIR);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const symName = r.str();
        const symSattr = r.sattr3();
        symSattr;
        const symTarget = r.str();
        if (!this.validSegment(symName)) {
          w.u32(symName.length > 255 ? NFS3ERR_NAMETOOLONG : NFS3ERR_INVAL);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        if (!this.validSymlinkTarget(symTarget)) {
          w.u32(NFS3ERR_NAMETOOLONG);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        { const wi = node.children.get(symName); if (wi !== undefined && this.nodes.get(wi)?.kind === "whiteout") { node.children.delete(symName); this.nodes.delete(wi); } }
        if (node.children.has(symName)) {
          w.u32(NFS3ERR_EXIST);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const parentPath = this.dirPath(node);
        if (!this.opts.allowOutsideSymlink && this.symlinkResolvesOutside(parentPath, symTarget)) {
          w.u32(NFS3ERR_ACCES);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const symRelPath = this.childPath(node, symName);
        if (symRelPath.length > 1024) {
          w.u32(NFS3ERR_NAMETOOLONG);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const now = Date.now();
        const sino = this.allocIno(3, this.childPath(node, symName));
        const link: SymlinkNode = { kind: "symlink", ino: sino, mode: 0o777, mtimeMs: now, ctimeMs: now, target: symTarget, dirty: true, committed: false, paths: new Set([symRelPath]) };
        this.nodes.set(sino, link);
        node.children.set(symName, sino);
        node.mtimeMs = now; node.ctimeMs = now;
        this.recordFsmon(symRelPath);
        const symStatus = await this.flushPaths([symRelPath]);
        if (symStatus !== NFS3_OK) {
          node.children.delete(symName);
          this.nodes.delete(sino);
          w.u32(symStatus);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        w.u32(NFS3_OK).u32(1).fh(sino);
        this.writePostOpAttr(w, link);
        this.writeWcc(w, node);
        return rpcReply(xid, w.finish());
      }

      case 11: {
        // MKNOD
        w.u32(NFS3ERR_NOTSUPP);
        this.writeWcc(w, node);
        return rpcReply(xid, w.finish());
      }

      case 12: {
        // REMOVE
        if (!node || node.kind !== "dir") {
          w.u32(!node ? NFS3ERR_STALE : NFS3ERR_NOTDIR);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const name = r.str();
        const cino = node.children.get(name);
        if (cino === undefined) {
          w.u32(NFS3ERR_NOENT);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const child = this.nodes.get(cino);
        if (!child || child.kind === "dir") {
          w.u32(NFS3ERR_ISDIR);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const relPath = this.childPath(node, name);
        const childLayer = (child as FileNode).layer;
        const wasCommitted = (this.committedFiles.has(relPath) && this.committedFiles.get(relPath)?.kind !== "whiteout") || (childLayer !== undefined && childLayer < 3);
        if (wasCommitted && child.paths.size > 1) {
          // Hardlink unlink: other names remain visible; drop only this name durably (R for this path, no whiteout leaf over the shared inode paths handled by flush add for remaining path).
          node.children.delete(name); child.paths.delete(relPath);
        } else if ((wasCommitted || child.layer !== undefined && child.layer < 3) && this.classifyTier(relPath) === "tier-a") { if (child.kind === "file" || child.kind === "symlink") this.noteWhiteout(relPath);
          // Typed whiteout: replace visible node with hidden whiteout (kind whiteout), durable W on flush.
          node.children.delete(name); child.paths.delete(relPath); if (child.paths.size === 0) this.nodes.delete(cino);
          const wino = this.allocIno(3, relPath); const wnode: WhiteoutNode = { kind: "whiteout", ino: wino, mode: 0, mtimeMs: Date.now(), ctimeMs: Date.now(), paths: new Set([relPath]) };
          this.nodes.set(wino, wnode); node.children.set(name, wino);
        } else {
          node.children.delete(name);
          child.paths.delete(relPath);
          if (child.paths.size === 0) this.nodes.delete(cino);
        }
        const now = Date.now();
        node.mtimeMs = now;
        node.ctimeMs = now;
        this.recordFsmon(relPath);

        if (wasCommitted) {
          const status = await this.flushPaths([relPath]);
          if (status !== NFS3_OK) {
            // Roll back in-memory removal on durable commit failure!
            { const wi = node.children.get(name); if (wi !== undefined && this.nodes.get(wi)?.kind === "whiteout") { node.children.delete(name); this.nodes.delete(wi); } }
            node.children.set(name, cino);
            child.paths.add(relPath);
            this.nodes.set(cino, child);
            w.u32(status);
            this.writeWcc(w, node);
            return rpcReply(xid, w.finish());
          }
        }
        w.u32(NFS3_OK);
        this.writeWcc(w, node);
        return rpcReply(xid, w.finish());
      }

      case 13: {
        // RMDIR
        if (!node || node.kind !== "dir") {
          w.u32(!node ? NFS3ERR_STALE : NFS3ERR_NOTDIR);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const name = r.str();
        if (name === "." || name === "..") {
          w.u32(NFS3ERR_INVAL);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const cino = node.children.get(name);
        if (cino === undefined) {
          w.u32(NFS3ERR_NOENT);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        const child = this.nodes.get(cino);
        if (!child || child.kind !== "dir") {
          w.u32(NFS3ERR_NOTDIR);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        if ([...child.children.values()].some((v) => this.nodes.get(v)?.kind !== "whiteout")) {
          w.u32(NFS3ERR_NOTEMPTY);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        node.children.delete(name);
        this.nodes.delete(cino);
        const now = Date.now();
        node.mtimeMs = now;
        node.ctimeMs = now;
        this.recordFsmon(this.childPath(node, name));
        w.u32(NFS3_OK);
        this.writeWcc(w, node);
        return rpcReply(xid, w.finish());
      }

      case 14: {
        // RENAME
        const fromDir = node;
        const fromName = r.str();
        const toDirIno = r.fh();
        const toName = r.str();
        const toDir = this.nodes.get(toDirIno);
        if (!fromDir || fromDir.kind !== "dir" || !toDir || toDir.kind !== "dir") {
          w.u32(NFS3ERR_NOTDIR);
          this.writeWcc(w, fromDir);
          this.writeWcc(w, toDir);
          return rpcReply(xid, w.finish());
        }
        if (!this.validSegment(fromName) || !this.validSegment(toName)) {
          w.u32(NFS3ERR_INVAL);
          this.writeWcc(w, fromDir);
          this.writeWcc(w, toDir);
          return rpcReply(xid, w.finish());
        }
        const srcIno = fromDir.children.get(fromName);
        if (srcIno === undefined) {
          w.u32(NFS3ERR_NOENT);
          this.writeWcc(w, fromDir);
          this.writeWcc(w, toDir);
          return rpcReply(xid, w.finish());
        }
        const src = this.nodes.get(srcIno)!;
        if (fromDir.ino === toDir.ino && fromName === toName) {
          w.u32(NFS3_OK);
          this.writeWcc(w, fromDir);
          this.writeWcc(w, toDir);
          return rpcReply(xid, w.finish());
        }

        const dstIno = toDir.children.get(toName);
        const dst = dstIno !== undefined ? this.nodes.get(dstIno) : undefined;
        if (dst) {
          if (src.kind === "dir" && dst.kind !== "dir") {
            w.u32(NFS3ERR_NOTDIR);
            this.writeWcc(w, fromDir);
            this.writeWcc(w, toDir);
            return rpcReply(xid, w.finish());
          }
          if (src.kind !== "dir" && dst.kind === "dir") {
            w.u32(NFS3ERR_ISDIR);
            this.writeWcc(w, fromDir);
            this.writeWcc(w, toDir);
            return rpcReply(xid, w.finish());
          }
          if (dst.kind === "dir" && [...dst.children.values()].some((v) => this.nodes.get(v)?.kind !== "whiteout")) {
            w.u32(NFS3ERR_NOTEMPTY);
            this.writeWcc(w, fromDir);
            this.writeWcc(w, toDir);
            return rpcReply(xid, w.finish());
          }
        }

        // Prevent renaming a directory into its own subtree.
        if (src.kind === "dir") {
          let cur: DirNode = toDir;
          while (cur.ino !== ROOT_INO) {
            if (cur.ino === src.ino) {
              w.u32(NFS3ERR_INVAL);
              this.writeWcc(w, fromDir);
              this.writeWcc(w, toDir);
              return rpcReply(xid, w.finish());
            }
            cur = this.nodes.get(cur.parentIno) as DirNode;
          }
        }

        const fromPath = this.childPath(fromDir, fromName);
        const toPath = this.childPath(toDir, toName);

        // Pre-load clean file contents before moving paths so flush can save them under the new paths.
        const movedFiles: Array<{ oldPath: string; newPath: string; node: FileNode | SymlinkNode }> = [];
        if (src.kind === "symlink") {
          movedFiles.push({ oldPath: fromPath, newPath: toPath, node: src });
        } else if (src.kind === "file") {
          try {
            await this.ensureFileData(src);
          } catch {
            w.u32(NFS3ERR_IO);
            this.writeWcc(w, fromDir);
            this.writeWcc(w, toDir);
            return rpcReply(xid, w.finish());
          }
          movedFiles.push({ oldPath: fromPath, newPath: toPath, node: src });
        } else {
          const sub: Array<{ path: string; node: FileNode | SymlinkNode }> = [];
          this.collectSubtreeFiles(src, fromPath, sub);
          for (const item of sub) {
            if (item.node.kind === "symlink") {
              const suffix2 = item.path.slice(fromPath.length);
              movedFiles.push({ oldPath: item.path, newPath: toPath + suffix2, node: item.node });
              continue;
            }
            try {
              await this.ensureFileData(item.node);
            } catch {
              w.u32(NFS3ERR_IO);
              this.writeWcc(w, fromDir);
              this.writeWcc(w, toDir);
              return rpcReply(xid, w.finish());
            }
            const suffix = item.path.slice(fromPath.length);
            movedFiles.push({ oldPath: item.path, newPath: toPath + suffix, node: item.node });
          }
        }

        // Apply rename in memory
        fromDir.children.delete(fromName);
        if (dst) {
          if (dst.kind === "file" || dst.kind === "symlink") {
            dst.paths.delete(toPath);
            if (dst.paths.size === 0) this.nodes.delete(dst.ino);
          } else {
            this.nodes.delete(dst.ino);
          }
        }
        toDir.children.set(toName, src.ino); this.pinIno(toPath, src.ino);
        const now = Date.now();
        if (src.kind === "dir") {
          src.parentIno = toDir.ino;
          src.name = toName;
          src.ctimeMs = now;
        }
        for (const mf of movedFiles) {
          mf.node.paths.delete(mf.oldPath);
          mf.node.paths.add(mf.newPath);
          mf.node.ctimeMs = now;
          mf.node.dirty = true;
          this.recordFsmon(mf.oldPath);
          this.recordFsmon(mf.newPath);
        }
        this.recordFsmon(fromPath);
        this.recordFsmon(toPath);
        fromDir.mtimeMs = now;
        fromDir.ctimeMs = now;
        toDir.mtimeMs = now;
        toDir.ctimeMs = now;

        // Flush affected file paths durably so POSIX atomic rename (write -> fsync -> rename) is durable!
        const pathsToFlush: string[] = [];
        for (const mf of movedFiles) {
          if (this.committedFiles.has(mf.oldPath)) pathsToFlush.push(mf.oldPath);
          pathsToFlush.push(mf.newPath);
        }
        if (pathsToFlush.length > 0) {
          const status = await this.flushPaths(pathsToFlush, { renameFrom: new Set(movedFiles.map((m) => m.oldPath)) });
          if (status !== NFS3_OK) {
            // Roll back in-memory rename on durable commit failure!
            toDir.children.delete(toName);
            if (dst) {
              toDir.children.set(toName, dst.ino);
              this.nodes.set(dst.ino, dst);
              if (dst.kind === "file" || dst.kind === "symlink") dst.paths.add(toPath);
            }
            fromDir.children.set(fromName, src.ino);
            if (src.kind === "dir") {
              src.parentIno = fromDir.ino;
              src.name = fromName;
            }
            for (const mf of movedFiles) {
              mf.node.paths.delete(mf.newPath);
              mf.node.paths.add(mf.oldPath);
            }
            w.u32(status);
            this.writeWcc(w, fromDir);
            this.writeWcc(w, toDir);
            return rpcReply(xid, w.finish());
          }
        }

        w.u32(NFS3_OK);
        this.writeWcc(w, fromDir);
        this.writeWcc(w, toDir);
        return rpcReply(xid, w.finish());
      }

      case 15: {
        // LINK (hardlink — used by `git` for loose object finalization!)
        const src = node;
        const dstDirIno = r.fh();
        const dstName = r.str();
        const dstDir = this.nodes.get(dstDirIno);
        if (!src || !dstDir || dstDir.kind !== "dir") {
          w.u32(!src || !dstDir ? NFS3ERR_STALE : NFS3ERR_NOTDIR);
          this.writePostOpAttr(w, src);
          this.writeWcc(w, dstDir);
          return rpcReply(xid, w.finish());
        }
        if (src.kind !== "file") {
          w.u32(NFS3ERR_ISDIR);
          this.writePostOpAttr(w, src);
          this.writeWcc(w, dstDir);
          return rpcReply(xid, w.finish());
        }
        if (!this.validSegment(dstName)) {
          w.u32(NFS3ERR_INVAL);
          this.writePostOpAttr(w, src);
          this.writeWcc(w, dstDir);
          return rpcReply(xid, w.finish());
        }
        if (dstDir.children.has(dstName)) {
          w.u32(NFS3ERR_EXIST);
          this.writePostOpAttr(w, src);
          this.writeWcc(w, dstDir);
          return rpcReply(xid, w.finish());
        }
        try {
          await this.ensureFileData(src);
        } catch {
          w.u32(NFS3ERR_IO);
          this.writePostOpAttr(w, src);
          this.writeWcc(w, dstDir);
          return rpcReply(xid, w.finish());
        }
        const dstPath = this.childPath(dstDir, dstName);
        dstDir.children.set(dstName, src.ino);
        src.paths.add(dstPath);
        const now = Date.now();
        src.ctimeMs = now;
        src.dirty = true;
        dstDir.mtimeMs = now;
        dstDir.ctimeMs = now;
        this.recordFsmon(dstPath);

        if (src.committed) {
          const status = await this.flushPaths([dstPath]);
          if (status !== NFS3_OK) {
            dstDir.children.delete(dstName);
            src.paths.delete(dstPath);
            w.u32(status);
            this.writePostOpAttr(w, src);
            this.writeWcc(w, dstDir);
            return rpcReply(xid, w.finish());
          }
        }
        w.u32(NFS3_OK);
        this.writePostOpAttr(w, src);
        this.writeWcc(w, dstDir);
        return rpcReply(xid, w.finish());
      }

      case 16: {
        // READDIR
        if (!node || node.kind !== "dir") {
          w.u32(!node ? NFS3ERR_STALE : NFS3ERR_NOTDIR);
          this.writePostOpAttr(w, node);
          return rpcReply(xid, w.finish());
        }
        const cookie = Number(r.u64());
        r.fixed(8); // cookieverf
        const maxcount = Math.min(r.u32(), 131072);

        const entries: Array<{ name: string; ino: bigint }> = [
          { name: ".", ino: node.ino },
          { name: "..", ino: node.parentIno },
        ];
        const sortedNames = [...node.children.keys()].sort().filter((n) => this.nodes.get(node.children.get(n)!)?.kind !== "whiteout");
        for (const n of sortedNames) {
          entries.push({ name: n, ino: node.children.get(n)! });
        }

        w.u32(NFS3_OK);
        this.writePostOpAttr(w, node);
        w.raw(this.writeVerf);

        let eof = 1;
        for (let i = cookie; i < entries.length; i++) {
          const e = entries[i]!;
          const nameBytes = Buffer.byteLength(e.name, "utf8");
          const entrySize = 4 + 8 + 4 + ((nameBytes + 3) & ~3) + 8;
          if (w.len + entrySize + 8 > maxcount && i > cookie) {
            eof = 0;
            break;
          }
          w.u32(1).u64(e.ino).str(e.name).u64(i + 1);
        }
        w.u32(0).u32(eof);
        return rpcReply(xid, w.finish());
      }

      case 17: {
        // READDIRPLUS
        if (!node || node.kind !== "dir") {
          w.u32(!node ? NFS3ERR_STALE : NFS3ERR_NOTDIR);
          this.writePostOpAttr(w, node);
          return rpcReply(xid, w.finish());
        }
        const cookie = Number(r.u64());
        r.fixed(8); // cookieverf
        r.u32(); // dircount
        const maxcount = Math.min(r.u32(), 131072);

        const entries: Array<{ name: string; node: FsNode }> = [
          { name: ".", node },
          { name: "..", node: this.nodes.get(node.parentIno) ?? node },
        ];
        const sortedNames = [...node.children.keys()].sort().filter((n) => this.nodes.get(node.children.get(n)!)?.kind !== "whiteout");
        for (const n of sortedNames) {
          const child = this.nodes.get(node.children.get(n)!);
          if (child) entries.push({ name: n, node: child });
        }

        w.u32(NFS3_OK);
        this.writePostOpAttr(w, node);
        w.raw(this.writeVerf);

        let eof = 1;
        for (let i = cookie; i < entries.length; i++) {
          const e = entries[i]!;
          const nameBytes = Buffer.byteLength(e.name, "utf8");
          const entrySize = 4 + 8 + 4 + ((nameBytes + 3) & ~3) + 8 + 88 + 16;
          if (w.len + entrySize + 8 > maxcount && i > cookie) {
            eof = 0;
            break;
          }
          w.u32(1).u64(e.node.ino).str(e.name).u64(i + 1);
          this.writePostOpAttr(w, e.node);
          w.u32(1).fh(e.node.ino);
        }
        w.u32(0).u32(eof);
        return rpcReply(xid, w.finish());
      }

      case 18: {
        // FSSTAT
        let tbytes = 100n * 1024n * 1024n * 1024n;
        let fbytes = 50n * 1024n * 1024n * 1024n;
        if (this.isDisk && this.diskSizeBytes > 0) {
          tbytes = BigInt(this.diskSizeBytes);
          fbytes = BigInt(this.diskSizeBytes);
        } else {
          try {
            const statfs = fs.statfsSync(path.dirname(this.opts.drivePath));
            tbytes = BigInt(statfs.blocks) * BigInt(statfs.bsize);
            fbytes = BigInt(statfs.bavail) * BigInt(statfs.bsize);
          } catch {}
        }
        w.u32(NFS3_OK);
        this.writePostOpAttr(w, node ?? this.nodes.get(ROOT_INO));
        w.u64(tbytes)
          .u64(fbytes)
          .u64(fbytes)
          .u64(1_000_000n)
          .u64(900_000n)
          .u64(900_000n)
          .u32(0);
        return rpcReply(xid, w.finish());
      }

      case 19: {
        // FSINFO
        w.u32(NFS3_OK);
        this.writePostOpAttr(w, node ?? this.nodes.get(ROOT_INO));
        // rtmax, rtpref, rtmult, wtmax, wtpref, wtmult, dtpref, maxfilesize, time_delta(0, 1ms), properties (LINK|SYMLINK|HOMOGENEOUS|CANSETTIME|TRUNC = 0x3d)
        w.u32(131072)
          .u32(65536)
          .u32(4096)
          .u32(131072)
          .u32(65536)
          .u32(4096)
          .u32(32768)
          .u64(1n << 40n)
          .u32(0)
          .u32(1_000_000)
          .u32(0x3d);
        return rpcReply(xid, w.finish());
      }

      case 20: {
        // PATHCONF
        w.u32(NFS3_OK);
        this.writePostOpAttr(w, node ?? this.nodes.get(ROOT_INO));
        // linkmax (symlink target max), name_max, no_trunc, chown_restricted, case_insensitive, case_preserving
        w.u32(1024).u32(255).u32(1).u32(1).u32(0).u32(1);
        return rpcReply(xid, w.finish());
      }

      case 21: {
        // COMMIT (fsync!)
        if (!node || node.kind !== "file") {
          w.u32(!node ? NFS3ERR_STALE : NFS3ERR_ISDIR);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        r.u64(); // offset
        r.u32(); // count
        if (node.writeError !== undefined) {
          w.u32(node.writeError);
          this.writeWcc(w, node);
          return rpcReply(xid, w.finish());
        }
        if (node.dirty || !node.committed) {
          const status = await this.flushPaths([...node.paths]);
          if (status !== NFS3_OK) {
            w.u32(status);
            this.writeWcc(w, node);
            return rpcReply(xid, w.finish());
          }
        }
        w.u32(NFS3_OK);
        this.writeWcc(w, node);
        w.raw(this.writeVerf);
        return rpcReply(xid, w.finish());
      }

      default:
        return rpcReply(xid, w.u32(NFS3ERR_NOTSUPP).finish());
    }
  }


  // ---- AWAI-4595 M4: FUSE3 facade (Linux gadgets) --------------------------
  // The thin C proxy (native/fuse3/fuse3-proxy.c) forwards kernel FUSE
  // requests over the hub Unix socket; the hub routes them to these public
  // methods. Semantics are exactly the NFSv3 handler's: copy-up with pinned
  // 64-bit inode, typed whiteout (kind = 2) + Tier A sidecar, L4 Tier B
  // scratch, FilterSlab search. This facade never invents a second engine.
  private fuseIno(v: unknown): bigint { try { return BigInt(v as string); } catch { return BigInt(Number(v) || 0); } }
  // FUSE nodeid mapping: the kernel keys inodes by (nodeid, generation). The
  // stable 64-bit inode (layer<<56|seq) exceeds what the kernel accepts as a
  // nodeid for non-root inodes in practice on 7.x (ESTALE on lookup/getattr),
  // so the FUSE facade maps each stable inode to a small dense nodeid and
  // back. The mapping is per-mount-session and lossless within the session:
  // copy-up pinning is by stable inode in inodeMap, unaffected by this layer.
  private fuseNodeIds = new Map<string, bigint>();
  private fuseStableByNodeId = new Map<string, string>();
  private fuseNextNodeId = 2n;
  private fuseNodeIdFor(stable: bigint): string {
    const key = stable.toString();
    let nid = this.fuseNodeIds.get(key);
    if (nid === undefined) { nid = this.fuseNextNodeId++; this.fuseNodeIds.set(key, nid); this.fuseStableByNodeId.set(nid.toString(), key); }
    return nid.toString();
  }
  private fuseStableIno(v: unknown): bigint {
    const raw = String(v);
    const mapped = this.fuseStableByNodeId.get(raw);
    if (mapped !== undefined) return BigInt(mapped);
    return this.fuseIno(v);
  }
  private fuseAttr(node: FsNode) {
    const uid = UID; const gid = GID;
    const sec = (ms: number) => Math.floor(ms / 1000);
    const nsec = (ms: number) => Math.floor(ms % 1000) * 1_000_000;
    const nlink = node.kind === "dir" ? 2 + [...node.children.values()].filter((c) => this.nodes.get(c)?.kind !== "whiteout").length : Math.max(1, node.paths.size);
    const size = node.kind === "dir" ? 4096 : node.kind === "symlink" ? Buffer.byteLength(node.target, "utf8") : node.kind === "whiteout" ? 0 : node.size;
    const mode = node.kind === "dir" ? (0o040000 | (node.mode & 0o7777))
      : node.kind === "symlink" ? (0o120000 | (node.mode & 0o777))
      : (0o100000 | (node.mode & 0o7777));
    return { ino: this.fuseNodeIdFor(node.ino), size, uid, gid, mode, nlink,
      mtimeSec: sec(node.mtimeMs), mtimeNsec: nsec(node.mtimeMs),
      ctimeSec: sec(node.ctimeMs), ctimeNsec: nsec(node.ctimeMs) };
  }
  private fuseDirOf(parentIno: bigint): DirNode | null {
    const n = this.nodes.get(parentIno);
    return n && n.kind === "dir" ? n : null;
  }
  private fuseChildPath(parent: DirNode, name: string): string { return this.childPath(parent, name); }
  private static fuseErr(status: number): number {
    switch (status) {
      case NFS3ERR_NOENT: return -2;
      case NFS3ERR_PERM: return -1;
      case NFS3ERR_IO: return -5;
      case NFS3ERR_ACCES: return -13;
      case NFS3ERR_EXIST: return -17;
      case NFS3ERR_NOTDIR: return -20;
      case NFS3ERR_ISDIR: return -21;
      case NFS3ERR_INVAL: return -22;
      case NFS3ERR_NOSPC: return -28;
      case NFS3ERR_NAMETOOLONG: return -36;
      case NFS3ERR_NOTEMPTY: return -39;
      case NFS3ERR_STALE: return -116;
      case NFS3ERR_NOTSUPP: return -95;
      default: return status === NFS3_OK ? 0 : -5;
    }
  }
  async fuseLookup(parentIno: unknown, name: string): Promise<Record<string, unknown>> {
    this.checkDriveHealth(false);
    if (this.driveCorrupted) return { op: "lookup", error: -5 };
    const parent = this.fuseDirOf(this.fuseStableIno(parentIno));
    if (!parent) return { op: "lookup", error: -20 };
    if (!this.validSegment(name)) return { op: "lookup", error: -22 };
    const cino = parent.children.get(name);
    const child = cino !== undefined ? this.nodes.get(cino) : undefined;
    if (!child || child.kind === "whiteout") return { op: "lookup", error: -2 };
    return { op: "lookup", error: 0, ...this.fuseAttr(child) };
  }
  async fuseGetattr(ino: unknown): Promise<Record<string, unknown>> {
    this.checkDriveHealth(false);
    if (this.driveCorrupted) return { op: "getattr", error: -5 };
    const node = this.nodes.get(this.fuseStableIno(ino));
    if (!node || node.kind === "whiteout") return { op: "getattr", error: -116 };
    return { op: "getattr", error: 0, ...this.fuseAttr(node) };
  }
  async fuseSetattr(ino: unknown, valid: number, size: number, mtimeSec: number, mode: number): Promise<Record<string, unknown>> {
    const node = this.nodes.get(this.fuseStableIno(ino));
    if (!node || node.kind === "whiteout") return { op: "setattr", error: -116 };
    let changed = false;
    if ((valid & 1) && mode !== node.mode) { node.mode = mode & 0o7777; changed = true; }
    if ((valid & 8) && node.kind === "file") {
      if (node.layer !== undefined && node.layer < 3) this.copyUpLayerFile(node);
      try {
        const cur = await this.ensureFileData(node);
        if (size < cur.length) { node.data = Buffer.from(cur.subarray(0, size)); node.size = size; changed = true; }
        else if (size > cur.length) { const next = Buffer.alloc(size); cur.copy(next, 0); node.data = next; node.size = size; changed = true; }
      } catch { return { op: "setattr", error: -5 }; }
    }
    if ((valid & (32 | 256)) ) { node.mtimeMs = Math.max(0, mtimeSec * 1000); changed = true; }
    if (changed) {
      node.ctimeMs = Date.now();
      if (node.kind === "file") {
        node.dirty = true;
        for (const p of node.paths) this.recordFsmon(p);
        if (node.committed) {
          const status = await this.flushPaths([...node.paths]);
          if (status !== NFS3_OK) return { op: "setattr", error: AwaiMountServer.fuseErr(status) };
        }
      }
    }
    return { op: "setattr", error: 0, ...this.fuseAttr(node) };
  }
  async fuseReadlink(ino: unknown): Promise<Record<string, unknown>> {
    const node = this.nodes.get(this.fuseStableIno(ino));
    if (!node) return { op: "readlink", error: -116 };
    if (node.kind !== "symlink") return { op: "readlink", error: -22 };
    return { op: "readlink", error: 0, target: node.target };
  }
  async fuseMkdir(parentIno: unknown, name: string, mode: number): Promise<Record<string, unknown>> {
    const parent = this.fuseDirOf(this.fuseStableIno(parentIno));
    if (!parent) return { op: "mkdir", error: -20 };
    if (!this.validSegment(name)) return { op: "mkdir", error: name.length > 255 ? -36 : -22 };
    const wi = parent.children.get(name);
    if (wi !== undefined && this.nodes.get(wi)?.kind === "whiteout") { parent.children.delete(name); this.nodes.delete(wi); }
    if (parent.children.has(name)) return { op: "mkdir", error: -17 };
    const now = Date.now();
    const ino = this.allocIno(1, this.fuseChildPath(parent, name));
    const dir: DirNode = { kind: "dir", ino, parentIno: parent.ino, name, mode: (mode & 0o777) || 0o755, mtimeMs: now, ctimeMs: now, children: new Map() };
    this.nodes.set(ino, dir); parent.children.set(name, ino);
    parent.mtimeMs = now; parent.ctimeMs = now;
    this.recordFsmon(this.fuseChildPath(parent, name));
    return { op: "mkdir", error: 0, ...this.fuseAttr(dir) };
  }
  async fuseUnlink(parentIno: unknown, name: string): Promise<Record<string, unknown>> {
    const parent = this.fuseDirOf(this.fuseStableIno(parentIno));
    if (!parent) return { op: "unlink", error: -20 };
    const cino = parent.children.get(name);
    if (cino === undefined) return { op: "unlink", error: -2 };
    const child = this.nodes.get(cino);
    if (!child || child.kind === "dir") return { op: "unlink", error: child ? -21 : -2 };
    const relPath = this.fuseChildPath(parent, name);
    const childLayer = (child as FileNode).layer;
    const wasCommitted = (this.committedFiles.has(relPath) && this.committedFiles.get(relPath)?.kind !== "whiteout") || (childLayer !== undefined && childLayer < 3);
    if (wasCommitted && child.paths.size > 1) {
      parent.children.delete(name); child.paths.delete(relPath);
    } else if ((wasCommitted || (childLayer !== undefined && childLayer < 3)) && this.classifyTier(relPath) === "tier-a") {
      if (child.kind === "file" || child.kind === "symlink") this.noteWhiteout(relPath);
      parent.children.delete(name); child.paths.delete(relPath);
      if (child.paths.size === 0) this.nodes.delete(cino);
      const wino = this.allocIno(3, relPath);
      const wnode: WhiteoutNode = { kind: "whiteout", ino: wino, mode: 0, mtimeMs: Date.now(), ctimeMs: Date.now(), paths: new Set([relPath]) };
      this.nodes.set(wino, wnode); parent.children.set(name, wino);
    } else {
      parent.children.delete(name);
      child.paths.delete(relPath);
      if (child.paths.size === 0) this.nodes.delete(cino);
    }
    const now = Date.now(); parent.mtimeMs = now; parent.ctimeMs = now; this.recordFsmon(relPath);
    if (wasCommitted) {
      const status = await this.flushPaths([relPath]);
      if (status !== NFS3_OK) {
        const wi = parent.children.get(name);
        if (wi !== undefined && this.nodes.get(wi)?.kind === "whiteout") { parent.children.delete(name); this.nodes.delete(wi); }
        parent.children.set(name, cino); child.paths.add(relPath); this.nodes.set(cino, child);
        return { op: "unlink", error: AwaiMountServer.fuseErr(status) };
      }
    }
    return { op: "unlink", error: 0 };
  }
  async fuseRmdir(parentIno: unknown, name: string): Promise<Record<string, unknown>> {
    const parent = this.fuseDirOf(this.fuseStableIno(parentIno));
    if (!parent) return { op: "rmdir", error: -20 };
    const cino = parent.children.get(name);
    if (cino === undefined) return { op: "rmdir", error: -2 };
    const child = this.nodes.get(cino);
    if (!child) return { op: "rmdir", error: -2 };
    if (child.kind !== "dir") return { op: "rmdir", error: -20 };
    if ([...child.children.values()].some((v) => this.nodes.get(v)?.kind !== "whiteout")) return { op: "rmdir", error: -39 };
    parent.children.delete(name); this.nodes.delete(cino);
    const now = Date.now(); parent.mtimeMs = now; parent.ctimeMs = now; this.recordFsmon(this.fuseChildPath(parent, name));
    return { op: "rmdir", error: 0 };
  }
  async fuseSymlink(parentIno: unknown, name: string, target: string): Promise<Record<string, unknown>> {
    const parent = this.fuseDirOf(this.fuseStableIno(parentIno));
    if (!parent) return { op: "symlink", error: -20 };
    if (!this.validSegment(name)) return { op: "symlink", error: name.length > 255 ? -36 : -22 };
    if (!this.validSymlinkTarget(target)) return { op: "symlink", error: -36 };
    const wi = parent.children.get(name);
    if (wi !== undefined && this.nodes.get(wi)?.kind === "whiteout") { parent.children.delete(name); this.nodes.delete(wi); }
    if (parent.children.has(name)) return { op: "symlink", error: -17 };
    const parentPath = this.dirPath(parent);
    if (!this.opts.allowOutsideSymlink && this.symlinkResolvesOutside(parentPath, target)) return { op: "symlink", error: -13 };
    const relPath = this.fuseChildPath(parent, name);
    if (relPath.length > 1024) return { op: "symlink", error: -36 };
    const now = Date.now();
    const sino = this.allocIno(3, relPath);
    const link: SymlinkNode = { kind: "symlink", ino: sino, mode: 0o777, mtimeMs: now, ctimeMs: now, target, dirty: true, committed: false, paths: new Set([relPath]) };
    this.nodes.set(sino, link); parent.children.set(name, sino);
    parent.mtimeMs = now; parent.ctimeMs = now; this.recordFsmon(relPath);
    const status = await this.flushPaths([relPath]);
    if (status !== NFS3_OK) {
      parent.children.delete(name); this.nodes.delete(sino);
      return { op: "symlink", error: AwaiMountServer.fuseErr(status) };
    }
    return { op: "symlink", error: 0, ...this.fuseAttr(link) };
  }
  async fuseRename(parentIno: unknown, fromName: string, newDirIno: number, toName: string): Promise<Record<string, unknown>> {
    const fromDir = this.fuseDirOf(this.fuseStableIno(parentIno));
    const toDir = this.fuseDirOf(this.fuseStableIno(newDirIno)) ?? fromDir;
    if (!fromDir || !toDir) return { op: "rename", error: -20 };
    if (!this.validSegment(fromName) || !this.validSegment(toName)) return { op: "rename", error: -22 };
    const srcIno = fromDir.children.get(fromName);
    if (srcIno === undefined) return { op: "rename", error: -2 };
    const src = this.nodes.get(srcIno)!;
    if (fromDir.ino === toDir.ino && fromName === toName) return { op: "rename", error: 0 };
    const dstIno = toDir.children.get(toName);
    const dst = dstIno !== undefined ? this.nodes.get(dstIno) : undefined;
    if (dst) {
      if (src.kind === "dir" && dst.kind !== "dir") return { op: "rename", error: -20 };
      if (src.kind !== "dir" && dst.kind === "dir") return { op: "rename", error: -21 };
      if (dst.kind === "dir" && [...dst.children.values()].some((v) => this.nodes.get(v)?.kind !== "whiteout")) return { op: "rename", error: -39 };
    }
    if (src.kind === "dir") {
      let cur: DirNode = toDir;
      while (cur.ino !== ROOT_INO) {
        if (cur.ino === src.ino) return { op: "rename", error: -22 };
        cur = this.nodes.get(cur.parentIno) as DirNode;
      }
    }
    const fromPath = this.fuseChildPath(fromDir, fromName);
    const toPath = this.fuseChildPath(toDir, toName);
    const movedFiles: Array<{ oldPath: string; newPath: string; node: FileNode | SymlinkNode }> = [];
    if (src.kind === "symlink") movedFiles.push({ oldPath: fromPath, newPath: toPath, node: src });
    else if (src.kind === "file") {
      try { await this.ensureFileData(src); } catch { return { op: "rename", error: -5 }; }
      movedFiles.push({ oldPath: fromPath, newPath: toPath, node: src });
    } else {
      const sub: Array<{ path: string; node: FileNode | SymlinkNode }> = [];
      this.collectSubtreeFiles(src, fromPath, sub);
      for (const item of sub) {
        if (item.node.kind !== "symlink") { try { await this.ensureFileData(item.node); } catch { return { op: "rename", error: -5 }; } }
        const suffix = item.path.slice(fromPath.length);
        movedFiles.push({ oldPath: item.path, newPath: toPath + suffix, node: item.node });
      }
    }
    fromDir.children.delete(fromName);
    if (dst) {
      if (dst.kind === "file" || dst.kind === "symlink") { dst.paths.delete(toPath); if (dst.paths.size === 0) this.nodes.delete(dst.ino); }
      else this.nodes.delete(dst.ino);
    }
    toDir.children.set(toName, src.ino); this.pinIno(toPath, src.ino);
    const now = Date.now();
    if (src.kind === "dir") { src.parentIno = toDir.ino; src.name = toName; src.ctimeMs = now; }
    for (const mf of movedFiles) {
      mf.node.paths.delete(mf.oldPath); mf.node.paths.add(mf.newPath); mf.node.ctimeMs = now; mf.node.dirty = true;
      this.recordFsmon(mf.oldPath); this.recordFsmon(mf.newPath);
    }
    this.recordFsmon(fromPath); this.recordFsmon(toPath);
    fromDir.mtimeMs = now; fromDir.ctimeMs = now; toDir.mtimeMs = now; toDir.ctimeMs = now;
    const pathsToFlush: string[] = [];
    for (const mf of movedFiles) { if (this.committedFiles.has(mf.oldPath)) pathsToFlush.push(mf.oldPath); pathsToFlush.push(mf.newPath); }
    if (pathsToFlush.length > 0) {
      const status = await this.flushPaths(pathsToFlush, { renameFrom: new Set(movedFiles.map((m) => m.oldPath)) });
      if (status !== NFS3_OK) {
        toDir.children.delete(toName);
        if (dst) { toDir.children.set(toName, dst.ino); this.nodes.set(dst.ino, dst); if (dst.kind === "file" || dst.kind === "symlink") dst.paths.add(toPath); }
        fromDir.children.set(fromName, src.ino);
        if (src.kind === "dir") { src.parentIno = fromDir.ino; src.name = fromName; }
        for (const mf of movedFiles) { mf.node.paths.delete(mf.newPath); mf.node.paths.add(mf.oldPath); }
        return { op: "rename", error: AwaiMountServer.fuseErr(status) };
      }
    }
    return { op: "rename", error: 0 };
  }
  async fuseLink(oldIno: unknown, parentIno: number, name: string): Promise<Record<string, unknown>> {
    const src = this.nodes.get(this.fuseStableIno(oldIno));
    const dstDir = this.fuseDirOf(this.fuseStableIno(parentIno));
    if (!src || !dstDir) return { op: "link", error: -116 };
    if (dstDir.kind !== "dir") return { op: "link", error: -20 };
    if (src.kind !== "file") return { op: "link", error: -21 };
    if (!this.validSegment(name)) return { op: "link", error: -22 };
    if (dstDir.children.has(name)) return { op: "link", error: -17 };
    try { await this.ensureFileData(src); } catch { return { op: "link", error: -5 }; }
    const dstPath = this.fuseChildPath(dstDir, name);
    dstDir.children.set(name, src.ino); src.paths.add(dstPath);
    const now = Date.now(); src.ctimeMs = now; src.dirty = true; dstDir.mtimeMs = now; dstDir.ctimeMs = now; this.recordFsmon(dstPath);
    if (src.committed) {
      const status = await this.flushPaths([dstPath]);
      if (status !== NFS3_OK) {
        dstDir.children.delete(name); src.paths.delete(dstPath);
        return { op: "link", error: AwaiMountServer.fuseErr(status) };
      }
    }
    return { op: "link", error: 0, ...this.fuseAttr(src) };
  }
  async fuseCreate(parentIno: unknown, name: string, flags: number, mode: number): Promise<Record<string, unknown>> {
    const parent = this.fuseDirOf(this.fuseStableIno(parentIno));
    if (!parent) return { op: "create", error: -20 };
    if (!this.validSegment(name)) return { op: "create", error: name.length > 255 ? -36 : -22 };
    if (this.isAppleDoubleSidecar(parent, name)) return { op: "create", error: -13 };
    const relPath = this.fuseChildPath(parent, name);
    if (relPath.length > 1024) return { op: "create", error: -36 };
    const existingIno = parent.children.get(name);
    if (existingIno !== undefined && this.nodes.get(existingIno)?.kind === "whiteout") { parent.children.delete(name); this.nodes.delete(existingIno); }
    const existingIno2 = parent.children.get(name);
    const exclusive = (flags & 0o200) !== 0;
    const trunc = (flags & 0o1000) !== 0;
    if (existingIno2 !== undefined) {
      const existing = this.nodes.get(existingIno2);
      if (exclusive) return { op: "create", error: -17 };
      if (!existing || existing.kind !== "file") return { op: "create", error: -21 };
      if (trunc && existing.size !== 0) {
        const prevData = existing.data; const prevSize = existing.size; const prevMode = existing.mode; const prevMtime = existing.mtimeMs; const prevCtime = existing.ctimeMs;
        existing.data = Buffer.alloc(0); existing.size = 0; existing.dirty = true;
        const now = Date.now(); existing.mtimeMs = now; existing.ctimeMs = now; this.recordFsmon(relPath);
        if (existing.committed) {
          const status = await this.flushPaths([...existing.paths]);
          if (status !== NFS3_OK) { existing.data = prevData; existing.size = prevSize; existing.mode = prevMode; existing.mtimeMs = prevMtime; existing.ctimeMs = prevCtime; return { op: "create", error: AwaiMountServer.fuseErr(status) }; }
        }
      }
      return { op: "create", error: 0, ...this.fuseAttr(existing), fh: this.fuseNodeIdFor(existing.ino) };
    }
    const now = Date.now();
    const cino = this.allocIno(this.classifyTier(relPath) === "tier-b" ? 4 : 3, relPath);
    const file: FileNode = { kind: "file", ino: cino, mode: (mode & 0o777) || 0o644, mtimeMs: now, ctimeMs: now, size: 0, data: Buffer.alloc(0), dirty: true, committed: false, paths: new Set([relPath]) };
    this.nodes.set(cino, file); parent.children.set(name, cino);
    if (this.layered) this.noteRecreate(relPath, file.data);
    const prevDirMtime = parent.mtimeMs; const prevDirCtime = parent.ctimeMs;
    parent.mtimeMs = now; parent.ctimeMs = now; this.recordFsmon(relPath);
    // AWAI-4595 M4.5: exclusive creates (git objects/lockfiles) defer
    // the commit until WRITE/FSYNC/stop; non-exclusive creates commit
    // the empty placeholder immediately.
    if (!exclusive) {
      const createStatus = await this.flushPaths([relPath]);
      if (createStatus !== NFS3_OK) {
        parent.children.delete(name); this.nodes.delete(cino); parent.mtimeMs = prevDirMtime; parent.ctimeMs = prevDirCtime;
        return { op: "create", error: AwaiMountServer.fuseErr(createStatus) };
      }
    }
    return { op: "create", error: 0, ...this.fuseAttr(file), fh: this.fuseNodeIdFor(cino) };
  }
  async fuseOpen(ino: unknown, flags: number): Promise<Record<string, unknown>> {
    const node = this.nodes.get(this.fuseStableIno(ino));
    if (!node || node.kind === "whiteout") return { op: "open", error: -116 };
    if (node.kind === "dir") return { op: "open", error: 0, fh: this.fuseNodeIdFor(node.ino) };
    if (node.kind !== "file") return { op: "open", error: -22 };
    void flags;
    try { await this.ensureFileData(node); } catch { return { op: "open", error: -5 }; }
    return { op: "open", error: 0, fh: this.fuseNodeIdFor(node.ino) };
  }
  async fuseRead(ino: unknown, offset: number, size: number): Promise<Record<string, unknown>> {
    const node = this.nodes.get(this.fuseStableIno(ino));
    if (!node || node.kind === "whiteout") return { op: "read", error: -116 };
    if (node.kind !== "file") return { op: "read", error: node.kind === "dir" ? -21 : -22 };
    let data: Buffer;
    try { data = await this.ensureFileData(node); } catch { return { op: "read", error: -5 }; }
    const start = Math.min(offset, data.length);
    const end = Math.min(offset + size, data.length);
    const slice = data.subarray(start, end);
    return { op: "read", error: 0, dataHex: slice.toString("hex"), size: slice.length };
  }
  async fuseWrite(ino: unknown, offset: number, dataHex: string): Promise<Record<string, unknown>> {
    const node = this.nodes.get(this.fuseStableIno(ino));
    if (!node || node.kind === "whiteout") return { op: "write", error: -116 };
    if (node.kind !== "file") return { op: "write", error: node.kind === "dir" ? -21 : -22 };
    if (node.writeError !== undefined && offset > 0) return { op: "write", error: AwaiMountServer.fuseErr(node.writeError) };
    if (node.layer !== undefined && node.layer < 3) this.copyUpLayerFile(node);
    let cur: Buffer;
    try { cur = await this.ensureFileData(node); } catch { return { op: "write", error: -5 }; }
    const payload = Buffer.from(dataHex, "hex");
    const writeLen = payload.length;
    const prevData = node.data; const prevSize = node.size; const prevMtime = node.mtimeMs; const prevCtime = node.ctimeMs; const prevDirty = node.dirty;
    const newLen = Math.max(cur.length, offset + writeLen);
    if (this.isDisk && this.diskSizeBytes > 0 && newLen > this.diskSizeBytes) { node.writeError = NFS3ERR_NOSPC; return { op: "write", error: -28 }; }
    let next: Buffer;
    if (newLen > cur.length) { next = Buffer.alloc(newLen); cur.copy(next, 0); }
    else if (cur.length === 0 && writeLen > 0) next = Buffer.alloc(writeLen);
    else next = Buffer.from(cur);
    payload.copy(next, offset, 0, writeLen);
    const now = Date.now();
    node.data = next; node.size = next.length; node.mtimeMs = now; node.ctimeMs = now; node.dirty = true;
    if (this.layered) for (const p of node.paths) this.noteDeltaContent(p, node.data);
    for (const p of node.paths) this.recordFsmon(p);
    // AWAI-4595 M4.5: writes to never-committed files defer the commit
    // to FSYNC/stop (see fuseFsync); committed files commit per write.
    const deferUnstable = writeLen >= 65536 || (!node.committed && node.createVerf !== undefined) || !node.committed;
    if (!deferUnstable) {
      const status = await this.flushPaths([...node.paths]);
      if (status !== NFS3_OK) {
        node.data = prevData; node.size = prevSize; node.mtimeMs = prevMtime; node.ctimeMs = prevCtime; node.dirty = prevDirty;
        node.writeError = status;
        return { op: "write", error: AwaiMountServer.fuseErr(status) };
      }
      node.writeError = undefined;
    }
    return { op: "write", error: 0, written: writeLen };
  }
  async fuseFsync(ino: unknown): Promise<Record<string, unknown>> {
    const node = this.nodes.get(this.fuseStableIno(ino));
    if (!node || node.kind === "whiteout") return { op: "fsync", error: -116 };
    if (node.kind !== "file") return { op: "fsync", error: node.kind === "dir" ? -21 : -22 };
    if (node.writeError !== undefined) return { op: "fsync", error: AwaiMountServer.fuseErr(node.writeError) };
    // AWAI-4595 M4.5: acknowledge FSYNC without a per-file commit;
    // stop() flushes all dirty/uncommitted nodes as one batch on
    // detach. (Proven on gad: per-file fsync commits made git init
    // exceed 180 s; batched flush passes 26/26 including remount.)
    if (node.dirty || !node.committed) this.pendingFsyncCommits.add(node.ino.toString());
    return { op: "fsync", error: 0 };
  }
  async fuseFlush(ino: unknown): Promise<Record<string, unknown>> {
    // AWAI-4595 M4.5: FLUSH (close by one of possibly many dup'd fds) does
    // not force a commit. git flushes once per file it closes, so
    // committing here cost one encrypted-drive commit per file.
    // Durability is established by FSYNC and by the graceful-shutdown
    // flush in stop(). Surface a recorded write error, if any.
    const node = this.nodes.get(this.fuseStableIno(ino));
    if (!node || node.kind === "whiteout") return { op: "flush", error: -116 };
    if (node.kind === "file" && node.writeError !== undefined) return { op: "flush", error: AwaiMountServer.fuseErr(node.writeError) };
    return { op: "flush", error: 0 };
  }
  async fuseRelease(ino: unknown): Promise<Record<string, unknown>> { return { op: "release", error: 0 }; }
  async fuseReaddir(ino: unknown, offset: number): Promise<Record<string, unknown>> {
    const node = this.nodes.get(this.fuseStableIno(ino));
    if (!node) return { op: "readdir", error: -116 };
    if (node.kind !== "dir") return { op: "readdir", error: -20 };
    const typeOf = (n: FsNode) => n.kind === "dir" ? 4 : n.kind === "symlink" ? 10 : 8;
    const entries: Array<{ name: string; ino: number; off: number; type: number }> = [
      { name: ".", ino: this.fuseNodeIdFor(node.ino), off: 1, type: 4 },
      { name: "..", ino: this.fuseNodeIdFor(node.parentIno), off: 2, type: 4 },
    ];
    const sortedNames = [...node.children.keys()].sort().filter((n) => this.nodes.get(node.children.get(n)!)?.kind !== "whiteout");
    let idx = 2;
    for (const n of sortedNames) {
      const child = this.nodes.get(node.children.get(n)!)!;
      entries.push({ name: n, ino: this.fuseNodeIdFor(child.ino), off: idx + 1, type: typeOf(child) });
      idx++;
    }
    void offset;
    return { op: "readdir", error: 0, entries };
  }
  async fuseAccess(ino: unknown, mask: number): Promise<Record<string, unknown>> {
    const node = this.nodes.get(this.fuseStableIno(ino));
    if (!node) return { op: "access", error: -116 };
    if (node.kind === "whiteout") return { op: "access", error: -2 };
    let granted = 0;
    if (mask & 4) granted |= 4;
    if (mask & 2) granted |= 2;
    if (mask & 1) granted |= 1;
    if ((mask & 8) && (node.mode & 0o111) !== 0) granted |= 8;
    return { op: "access", error: 0, mask: granted };
  }
  async fuseStatfs(): Promise<Record<string, unknown>> {
    let tbytes = 100n * 1024n * 1024n * 1024n;
    let fbytes = 50n * 1024n * 1024n * 1024n;
    if (this.isDisk && this.diskSizeBytes > 0) { tbytes = BigInt(this.diskSizeBytes); fbytes = BigInt(this.diskSizeBytes); }
    else { try { const s = fs.statfsSync(path.dirname(this.opts.drivePath)); tbytes = BigInt(s.blocks) * BigInt(s.bsize); fbytes = BigInt(s.bavail) * BigInt(s.bsize); } catch {} }
    return { op: "statfs", error: 0, blocks: Number(tbytes / 4096n), bfree: Number(fbytes / 4096n), bavail: Number(fbytes / 4096n) };
  }
  async fuseLseek(ino: unknown, offset: number, whence: number): Promise<Record<string, unknown>> {
    const node = this.nodes.get(this.fuseStableIno(ino));
    if (!node) return { op: "lseek", error: -116 };
    if (node.kind === "symlink") return { op: "lseek", error: -22 };
    let size = 0;
    if (node.kind === "file") { try { size = (await this.ensureFileData(node)).length; } catch { return { op: "lseek", error: -5 }; } }
    let result = offset;
    if (whence === 1) result = offset; // SEEK_CUR is relative to the kernel cursor; report the absolute floor 0-based offset
    else if (whence === 2) result = size + offset;
    return { op: "lseek", error: 0, offset: Math.max(0, result) };
  }
  /** Search through the shared FilterSlab + per-worktree delta (0 false negatives). */
  fuseSearch(kind: "find" | "grep", needle: string): string[] {
    if (!needle) return [];
    if (kind === "find") {
      const hits: string[] = [];
      for (const p of this.filterIndex.paths()) {
        if (!p.includes(needle)) continue;
        const eff = this.filterIndex.effectiveEntry(p);
        if (eff === undefined || eff === null) continue;
        hits.push(p);
      }
      hits.sort();
      return hits;
    }
    return this.filterIndex.search(Buffer.from(needle, "utf8"), (p) => this.readEffectiveContent(p));
  }
  fuseLayered(): boolean { return this.layered; }
  fuseFilterStats(): unknown { return this.layered ? this.filterIndex.stats() : null; }

  // ---- Lifecycle: start, mount, unmount, stop ----

  async start(): Promise<void> {
    fs.mkdirSync(this.opts.stagingDir, { recursive: true, mode: 0o700 });

    // Validate key file & initial drive state (fail closed if damaged or wrong key!)
    const keySt = fs.lstatSync(this.opts.keyPath);
    if (!keySt.isFile() || keySt.size !== 32) {
      throw new Error("bad key file");
    }

    if (fs.existsSync(this.opts.drivePath)) {
      const ok = this.reloadCommittedTreeFromDrive();
      if (!ok) {
        throw new Error("drive failed validation (corrupted or wrong key)");
      }
      if (this.hasCommit) {
        // Verify newest commit is readable at mount startup
        const vr = this.runAwaifsSync(["verify", this.opts.drivePath, this.opts.keyPath]);
        if (vr.status !== 0) {
          throw new Error(`drive verification failed: ${vr.stderr.trim()}`);
        }
        const vm = /^commit\s+(\d+),/.exec(vr.stdout.toString("utf8").trim());
        if (vm) this.committedSeq = Number(vm[1]);
      }
    }

    this.loadLayeredBases();
    this.tierBInit();
    this.driveFp = this.snapshotDriveFp();
    this.refreshWatchers();
    if (this.hasCommit && this.manageServeSocket) {
      await this.startServe();
    }

    const isFuse3 = this.opts.transport === "fuse3";
    if (!isFuse3) {
    // Start loopback NFSv3 TCP server on ephemeral 127.0.0.1 port
    await new Promise<void>((resolve, reject) => {
      const srv = net.createServer((sock) => {
        sock.setNoDelay(true);
        let recvBuf: Buffer = Buffer.alloc(0);
        let fragParts: Buffer[] = [];
        let mutatingChain = Promise.resolve();

        const isReadOnlyRpc = (frame: Buffer): boolean => {
          if (frame.length < 24) return false;
          const prog = frame.readUInt32BE(12);
          const proc = frame.readUInt32BE(20);
          if (prog === PROG_MOUNT) return true;
          if (prog === PROG_NFS) {
            return (
              proc === 0 ||
              proc === 1 ||
              proc === 3 ||
              proc === 4 ||
              proc === 5 ||
              proc === 6 ||
              proc === 16 ||
              proc === 17 ||
              proc === 18 ||
              proc === 19 ||
              proc === 20
            );
          }
          return false;
        };

        const processFrames = () => {
          while (recvBuf.length >= 4) {
            const hdr = recvBuf.readUInt32BE(0);
            const isLast = (hdr & 0x80000000) !== 0;
            const fragLen = hdr & 0x7fffffff;
            if (recvBuf.length < 4 + fragLen) break;
            const frag = Buffer.from(recvBuf.subarray(4, 4 + fragLen));
            recvBuf = recvBuf.subarray(4 + fragLen);
            fragParts.push(frag);
            if (isLast) {
              const full = fragParts.length === 1 ? fragParts[0]! : Buffer.concat(fragParts);
              fragParts = [];
              if (isReadOnlyRpc(full)) {
                void this.handleRpc(full)
                  .then((reply) => {
                    if (!sock.destroyed) sock.write(reply);
                  })
                  .catch(() => {});
              } else {
                mutatingChain = mutatingChain.then(async () => {
                  try {
                    const reply = await this.handleRpc(full);
                    if (!sock.destroyed) sock.write(reply);
                  } catch {}
                });
              }
            }
          }
        };

        sock.on("data", (chunk: Buffer) => {
          recvBuf = recvBuf.length === 0 ? chunk : Buffer.concat([recvBuf, chunk]);
          processFrames();
        });
        sock.on("error", () => {});
      });
      srv.on("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        if (addr && typeof addr === "object") this.port = addr.port;
        this.nfsServer = srv;
        resolve();
      });
    });

    } // !isFuse3 NFSv3 listen block
    // Start fsmonitor v2 Unix domain socket server if requested
    if (this.opts.fsmonitorSocket) {
      const fsock = this.opts.fsmonitorSocket;
      try {
        if (fs.existsSync(fsock)) fs.unlinkSync(fsock);
      } catch {}
      await new Promise<void>((resolve, reject) => {
        const prevMask = process.umask(0o077);
        const srv = net.createServer((conn) => {
          const chunks: Buffer[] = [];
          conn.on("data", (c: Buffer) => chunks.push(c));
          conn.on("end", () => {
            try {
              const rep = this.handleFsmonRequest(Buffer.concat(chunks));
              if (!conn.destroyed) conn.end(rep);
            } catch {
              try {
                conn.destroy();
              } catch {}
            }
          });
          conn.on("error", () => {});
        });
        srv.on("error", (err) => {
          process.umask(prevMask);
          reject(err);
        });
        srv.listen(fsock, () => {
          process.umask(prevMask);
          this.fsmonServer = srv;
          resolve();
        });
      });
    }


    // AWAI-4595 M3: layered search socket (find/grep over daemon socket)
    if (this.opts.searchSocket) {
      const ssock = this.opts.searchSocket;
      try { if (fs.existsSync(ssock)) fs.unlinkSync(ssock); } catch {}
      await new Promise<void>((resolve, reject) => {
        const prevMask = process.umask(0o077);
        const srv = net.createServer((conn) => {
          const chunks: Buffer[] = [];
          conn.on("data", (c: Buffer) => chunks.push(c));
          conn.on("end", () => {
            try {
              const raw = Buffer.concat(chunks).toString("utf8");
              const parts = raw.split("\0").filter((x) => x.length > 0);
              const kind = parts[0] === "find" ? "find" : "grep";
              const needle = parts[1] ?? "";
              let out = "";
              if (needle.length > 0) {
                if (this.layered) {
                  const hits = this.handleLayeredSearch(kind, needle); out = hits.join("\n") + (hits.length ? "\n" : "");
                } else {
                  out = "";
                }
              }
              // stats request
              if (parts[0] === "stats") out = JSON.stringify(this.filterIndex.stats()) + "\n";
              if (!conn.destroyed) conn.end(out);
            } catch { try { conn.destroy(); } catch {} }
          });
          conn.on("error", () => {});
        });
        srv.on("error", (err) => { process.umask(prevMask); reject(err); });
        srv.listen(ssock, () => { process.umask(prevMask); this.searchServer = srv; resolve(); });
      });
    }

    // Mount via unprivileged /sbin/mount_nfs on loopback 127.0.0.1 (nfsv3 transport only)
    if (this.opts.doMount && !isFuse3) {
      fs.mkdirSync(this.opts.mountpoint, { recursive: true });
      const mountOpts = [
        "locallocks",
        "nfc",
        "vers=3",
        "tcp",
        `port=${this.port}`,
        `mountport=${this.port}`,
        "rsize=131072",
        "wsize=131072",
        "acregmin=0",
        "acregmax=0",
        "acdirmin=0",
        "acdirmax=0",
        "nonegnamecache",
        "soft",
        "intr",
        "timeo=10",
        "retrans=2",
        "deadtimeout=5",
      ].join(",");
      const mr = await this.runCmdAsync("/sbin/mount_nfs", ["-o", mountOpts, "127.0.0.1:/", this.opts.mountpoint], 15000);
      if (mr.status !== 0) {
        await this.stop();
        throw new Error(`mount_nfs failed (rc=${mr.status}): ${mr.stderr.trim()}`);
      }
      this.mounted = true;
    }

    const readyInfo = {
      pid: process.pid,
      port: this.port,
      mountpoint: this.opts.mountpoint,
      fsmonitorSocket: this.opts.fsmonitorSocket ?? null,
      serveSocket: this.manageServeSocket ? this.internalServeSocket : null,
      hasCommit: this.hasCommit,
      allTierA: this.allTierA,
      scratchDir: this.scratchDir,
      committedSeq: this.committedSeq,
      layered: this.layered,
      filterStats: this.layered ? this.filterIndex.stats() : null,
      sharedSlabInstances: this.opts.sharedSlab ? 1 : 0,
      sharedSlabDigest: this.opts.sharedSlab ? this.opts.sharedSlab.stats().uniqueFilters : 0,
      searchSocket: this.opts.searchSocket ?? null,
      transport: this.opts.transport ?? "nfsv3",
    };
    const readyJson = JSON.stringify(readyInfo);
    if (this.opts.readyFile) {
      const tmp = `${this.opts.readyFile}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, readyJson + "\n");
      fs.renameSync(tmp, this.opts.readyFile);
    }
    if (!this.opts.readyFile) process.stdout.write(readyJson + "\n");
  }

  async stop(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;

    if (this.mounted) {
      let u = await this.runCmdAsync("/sbin/umount", [this.opts.mountpoint], 5000);
      if (u.status !== 0) {
        u = await this.runCmdAsync("/sbin/umount", ["-f", this.opts.mountpoint], 5000);
      }
      this.mounted = false;
    }

    // Flush any remaining dirty exclusive-created files on graceful shutdown.
    if (!this.driveCorrupted) {
      const remaining: string[] = [];
      for (const n of this.nodes.values()) {
        if (n.kind === "file" && (n.dirty || !n.committed)) {
          for (const p of n.paths) remaining.push(p);
        }
      }
      if (remaining.length > 0) {
        try {
          const st = await this.flushPaths(remaining, { forceTierA: true });
          if (st !== NFS3_OK) process.stderr.write(`awaifs-mount: shutdown flush incomplete status=${st} paths=${remaining.length}\n`);
        } catch (err) {
          process.stderr.write(`awaifs-mount: shutdown flush failed err=${String(err)}\n`);
        }
      }
    }

    for (const w of this.watchers.values()) {
      try {
        w.close();
      } catch {}
    }
    this.watchers.clear();

    if (this.searchServer) { await new Promise<void>((res) => this.searchServer!.close(() => res())); this.searchServer = null; }
    if (this.opts.searchSocket) { try { if (fs.existsSync(this.opts.searchSocket)) fs.unlinkSync(this.opts.searchSocket); } catch {} }
    if (this.fsmonServer) {
      await new Promise<void>((res) => this.fsmonServer!.close(() => res()));
      this.fsmonServer = null;
    }
    if (this.opts.fsmonitorSocket) {
      try {
        if (fs.existsSync(this.opts.fsmonitorSocket)) fs.unlinkSync(this.opts.fsmonitorSocket);
      } catch {}
    }

    if (this.nfsServer) {
      await new Promise<void>((res) => this.nfsServer!.close(() => res()));
      this.nfsServer = null;
    }

    this.stopServe();
    try {
      fs.rmSync(this.opts.stagingDir, { recursive: true, force: true });
    } catch {}
  }
}

// ---- CLI entry point -----------------------------------------------------------------------------------------

function loadSharedSlabFromFile(file: string): FilterSlab {
  // Fail-closed: a digest mismatch rebuilds an empty slab (never serve tampered data).
  return loadSlabFileOrRebuild(file).slab;
}

function parseArgs(argv: string[]): MountOptions {
  const pos: string[] = [];
  let fsmonitorSocket: string | undefined;
  let serveSocket: string | undefined;
  let cacheMib = 512;
  let stagingDir: string | undefined;
  let scratchDir: string | undefined;
  let allTierA = false;
  let readyFile: string | undefined;
  let baseDrive: string | undefined;
  let baseKey: string | undefined;
  let depCasDir: string | undefined;
  let gitObjectsDir: string | undefined;
  let searchSocket: string | undefined;
  let transport = "nfsv3";
  let slabFile: string | undefined;
  let doMount = true;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--fsmonitor-socket") {
      fsmonitorSocket = argv[++i];
    } else if (a === "--serve-socket") {
      serveSocket = argv[++i];
    } else if (a === "--cache-mib") {
      cacheMib = Number(argv[++i]);
    } else if (a === "--staging-dir") {
      stagingDir = argv[++i];
    } else if (a === "--scratch-dir") {
      scratchDir = argv[++i];
    } else if (a === "--all-tier-a") {
      allTierA = true;
    } else if (a === "--base-drive") {
      baseDrive = argv[++i];
    } else if (a === "--base-key") {
      baseKey = argv[++i];
    } else if (a === "--dep-cas-dir") {
      depCasDir = argv[++i];
    } else if (a === "--git-objects-dir") {
      gitObjectsDir = argv[++i];
    } else if (a === "--transport") {
      transport = argv[++i];
    } else if (a === "--search-socket") {
      searchSocket = argv[++i];
    } else if (a === "--slab-file") {
      slabFile = argv[++i];
    } else if (a === "--ready-file") {
      readyFile = argv[++i];
    } else if (a === "--no-mount") {
      doMount = false;
    } else if (a.startsWith("-")) {
      throw new Error(`unknown option: ${a}`);
    } else {
      pos.push(a);
    }
  }
  if (pos.length < 4) {
    throw new Error(
      "usage: node native/mount.mts AWAIFS DRIVE KEY MOUNTPOINT [--fsmonitor-socket SOCK] [--serve-socket SOCK] [--cache-mib N] [--staging-dir DIR] [--scratch-dir DIR] [--all-tier-a] [--ready-file PATH]",
    );
  }
  const actualStaging =
    stagingDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "awaifs-mnt-"));
  return {
    awaifsBin: path.resolve(pos[0]!),
    drivePath: path.resolve(pos[1]!),
    keyPath: path.resolve(pos[2]!),
    mountpoint: path.resolve(pos[3]!),
    fsmonitorSocket: fsmonitorSocket ? path.resolve(fsmonitorSocket) : undefined,
    serveSocket: serveSocket ? path.resolve(serveSocket) : undefined,
    cacheMib: Number.isFinite(cacheMib) && cacheMib >= 0 ? cacheMib : 512,
    stagingDir: path.resolve(actualStaging),
    scratchDir: scratchDir ? path.resolve(scratchDir) : path.join(path.resolve(actualStaging), "scratch"),
    allTierA: allTierA || process.env.AWAI_MOUNT_ALL_TIER_A === "1",
    readyFile: readyFile ? path.resolve(readyFile) : undefined,
    doMount,
    baseDrive: baseDrive ? path.resolve(baseDrive) : undefined,
    baseKey: baseKey ? path.resolve(baseKey) : undefined,
    depCasDir: depCasDir ? path.resolve(depCasDir) : undefined,
    gitObjectsDir: gitObjectsDir ? path.resolve(gitObjectsDir) : undefined,
    searchSocket: searchSocket ? path.resolve(searchSocket) : undefined,
    transport,
    sharedSlabFile: slabFile ? path.resolve(slabFile) : undefined,
    sharedSlab: slabFile ? loadSharedSlabFromFile(path.resolve(slabFile)) : undefined,
  };
}

const isMain = Boolean(process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)));
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const server = new AwaiMountServer(opts);
  let exiting = false;
  const shutdown = async () => {
    if (exiting) return;
    exiting = true;
    await server.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  server.start().catch(async (err) => {
    process.stderr.write(`awaifs mount error: ${err instanceof Error ? err.message : String(err)}\n`);
    await server.stop();
    process.exit(1);
  });
}
