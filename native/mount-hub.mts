#!/usr/bin/env node
// AWAI-4595 M3.5: shared multi-mount hub (native/mount-hub.mts).
//
// One Node process hosts N isolated AwaiMountServer instances (loopback
// NFSv3 127.0.0.1:<port_i> each) behind a single Unix control socket.
// The hub starts exactly ONE shared RO L1 awaifs serve child for the base
// drive, builds ONE shared immutable L1+L2 FilterSlab (persisted to a
// deterministic .slab cache with a SHA-256 header, verified fail-closed),
// and hands that same slab instance to every attached worktree, so the
// FilterSlab exists exactly once in memory instead of once per mount.
//
// Clients drive the hub with worktree-ctl.mts attach-worktree /
// detach-worktree / stats over --hub-socket <path>, or directly with the
// JSON-lines control protocol documented in docs/mount-v2.md (M3.5).
// Single-mount CLI behaviour in mount.mts is unchanged (AWAI-4420/M2/M3).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AwaiMountServer } from "./mount.mts";
import {
  FilterSlab,
  loadSlabFileOrRebuild,
  saveSlabFileAtomic,
} from "./filter-slab.mts";

export interface HubAttachRequest {
  mountPath: string;
  deltaDrive: string;
  transport?: string;
  fuseSocket?: string;
  scratchDir?: string;
  stagingDir?: string;
  fsmonitorSocket?: string;
  searchSocket?: string;
  cacheMib?: number;
}

export interface HubAttachResult {
  ok: boolean;
  mountPath?: string;
  port?: number;
  fuseSocket?: string;
  filterStats?: unknown;
  error?: string;
}

export interface HubStats {
  sharedSlabInstances: number;
  mountedWorktrees: number;
  sharedEntries: number;
  sharedUniqueFilters: number;
  sharedDedupHits: number;
  intraSlabDedupRatio: number;
  sharedSlabBytes: number;
  deltaEntries: number;
  whiteouts: number;
  effectiveEntries: number;
  slabFileLoaded: string;
  slabFileDigest: string;
  mounts: Array<{ mountPath: string; port: number }>;
}

export interface HubOptions {
  awaifsBin: string;
  fuseProxyBin?: string;
  fusermount3Bin?: string;
  keyPath: string;
  baseDrive: string;
  baseKey: string;
  depCasDir?: string;
  gitObjectsDir?: string;
  slabFile: string;
  controlSocket: string;
  hubRoot: string;
  cacheMib: number;
}

interface AttachedMount {
  server: AwaiMountServer;
  mountPath: string;
  transport?: string;
  fuseSocket?: string;
  fuseProxyProc?: ReturnType<typeof spawn> | null;
  fuseParentProc?: ReturnType<typeof spawn> | null;
}

export class MountHub {
  readonly opts: HubOptions;
  readonly sharedSlab: FilterSlab;
  readonly slabLoadStatus: string;
  readonly slabLoadError?: string;
  private readonly mounts = new Map<string, AttachedMount>();
  private controlServer: net.Server | null = null;
  private baseServeProc: ReturnType<typeof spawn> | null = null;
  private baseServeSocket: string;
  private shuttingDown = false;
  private attachCounter = 0;

  constructor(opts: HubOptions) {
    this.opts = opts;
    this.baseServeSocket = path.join(opts.hubRoot, "base-serve.sock");
    // Fail-closed .slab load: a digest mismatch rebuilds an empty slab and
    // the hub re-interns from the verified L1/L2 contents below. Tampered
    // data is never served.
    const loaded = loadSlabFileOrRebuild(opts.slabFile);
    this.sharedSlab = loaded.slab;
    this.slabLoadStatus = loaded.status;
    this.slabLoadError = loaded.error;
  }

  /** ONE shared RO L1 awaifs serve child for the whole hub. */
  async startBaseServe(): Promise<boolean> {
    if (this.baseServeProc) return true;
    try { if (fs.existsSync(this.baseServeSocket)) fs.unlinkSync(this.baseServeSocket); } catch {}
    const p = spawn(
      this.opts.awaifsBin,
      ["serve", this.opts.baseDrive, this.opts.baseKey, this.baseServeSocket],
      { stdio: "ignore", env: { ...process.env, AWAI_CACHE_MIB: String(this.opts.cacheMib) } },
    );
    this.baseServeProc = p;
    p.on("exit", () => { if (this.baseServeProc === p) this.baseServeProc = null; });
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (fs.existsSync(this.baseServeSocket)) {
        const probe = spawnSync(this.opts.awaifsBin, ["ask", this.baseServeSocket, "find", "/"], {
          encoding: "utf8", timeout: 4000,
          env: { ...process.env, AWAI_CACHE_MIB: String(this.opts.cacheMib) },
        });
        if (probe.status === 0) return true;
      }
      await new Promise((res) => setTimeout(res, 20));
    }
    return false;
  }

  stopBaseServe(): void {
    if (this.baseServeProc) {
      try { spawnSync(this.opts.awaifsBin, ["ask", this.baseServeSocket, "stop"], { timeout: 3000 }); } catch {}
      try { this.baseServeProc.kill("SIGTERM"); } catch {}
      this.baseServeProc = null;
    }
    try { if (fs.existsSync(this.baseServeSocket)) fs.unlinkSync(this.baseServeSocket); } catch {}
  }

  /** Persist the shared slab to the deterministic .slab cache (fsync+rename). */
  persistSlab(): string {
    return saveSlabFileAtomic(this.opts.slabFile, this.sharedSlab);
  }

  async attach(req: HubAttachRequest): Promise<HubAttachResult> {
    const mountPath = path.resolve(req.mountPath);
    if (this.mounts.has(mountPath)) {
      return { ok: false, mountPath, error: "already-attached" };
    }
    const hubIndex = this.attachCounter++;
    const stagingDir = req.stagingDir
      ? path.resolve(req.stagingDir)
      : path.join(this.opts.hubRoot, "stage-" + hubIndex);
    const scratchDir = req.scratchDir
      ? path.resolve(req.scratchDir)
      : path.join(this.opts.hubRoot, "scratch-" + hubIndex);
    if (!fs.existsSync(path.resolve(req.deltaDrive))) {
      fs.mkdirSync(path.resolve(req.deltaDrive), { recursive: true, mode: 0o700 });
      fs.mkdirSync(path.join(path.resolve(req.deltaDrive), "blocks"), { recursive: true, mode: 0o700 });
    }
    fs.mkdirSync(mountPath, { recursive: true, mode: 0o700 });
    const transport = (req.transport ?? "nfsv3").toLowerCase();
    const fuseSocket = req.fuseSocket
      ? path.resolve(req.fuseSocket)
      : transport === "fuse3" ? path.join(this.opts.hubRoot, "fuse-" + hubIndex + ".sock") : undefined;
    const server = new AwaiMountServer({
      awaifsBin: this.opts.awaifsBin,
      drivePath: path.resolve(req.deltaDrive),
      keyPath: this.opts.keyPath,
      mountpoint: mountPath,
      fsmonitorSocket: req.fsmonitorSocket ? path.resolve(req.fsmonitorSocket) : undefined,
      cacheMib: req.cacheMib ?? this.opts.cacheMib,
      stagingDir,
      scratchDir,
      doMount: true,
      baseDrive: this.opts.baseDrive,
      baseKey: this.opts.baseKey,
      depCasDir: this.opts.depCasDir ? path.resolve(this.opts.depCasDir) : undefined,
      gitObjectsDir: this.opts.gitObjectsDir ? path.resolve(this.opts.gitObjectsDir) : undefined,
      searchSocket: req.searchSocket ? path.resolve(req.searchSocket) : undefined,
      sharedSlab: this.sharedSlab,
      sharedSlabFile: this.opts.slabFile,
      transport,
      readyFile: path.join(stagingDir, 'ready.json'),
    });
    try {
      await server.start();
    } catch (err) {
      try { await server.stop(); } catch {}
      return { ok: false, mountPath, error: (err as Error).message };
    }
    if (transport === "fuse3") {
      const launched = await this.launchFuse3({ server, mountPath, fuseSocket: fuseSocket! });
      if (!launched.ok) {
        try { await server.stop(); } catch {}
        return { ok: false, mountPath, error: launched.error };
      }
      this.mounts.set(mountPath, { server, mountPath, transport, fuseSocket, fuseProxyProc: launched.proxy ?? null, fuseParentProc: launched.parent ?? null });
      return { ok: true, mountPath, port: server.port, fuseSocket };
    }
    this.mounts.set(mountPath, { server, mountPath, transport });
    return { ok: true, mountPath, port: server.port };
  }

  async detach(mountPathRaw: string): Promise<{ ok: boolean; error?: string }> {
    const mountPath = path.resolve(mountPathRaw);
    const entry = this.mounts.get(mountPath);
    if (!entry) return { ok: false, error: "not-attached" };
    this.mounts.delete(mountPath);
    await this.stopFuse3(entry).catch(() => {});
    try { await entry.server.stop(); } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
    return { ok: true };
  }

  stats(): HubStats {
    const s = this.sharedSlab.stats();
    // delta/whiteout counts are per-worktree and exposed exactly on each
    // mount's --search-socket "stats" response. The hub-level view reports
    // the shared slab fields (the M3.5 acceptance surface) plus the attached
    // mount count, and sums per-mount searchable state when counters are
    // readable through the server filter stats accessor below.
    let deltaEntries = 0;
    let whiteouts = 0;
    let effectiveEntries = 0;
    const sharedPathSet = new Set<string>();
    for (const m of this.mounts.values()) {
      const fsAny = (m.server as unknown as { filterIndex?: { stats(): { deltaEntries: number; whiteouts: number; effectiveEntries: number; sharedEntries: number }; sharedPaths(): string[] } }).filterIndex;
      if (fsAny) {
        const st = fsAny.stats();
        deltaEntries += st.deltaEntries;
        whiteouts += st.whiteouts;
        effectiveEntries += st.effectiveEntries;
        for (const p of fsAny.sharedPaths()) sharedPathSet.add(p);
      }
    }
    const sharedEntries = this.mounts.size > 0 ? sharedPathSet.size : s.internCalls;
    const denom = Math.max(1, sharedEntries + s.dedupHits);
    let slabDigest = "";
    try { slabDigest = this.persistSlab(); } catch {}
    return {
      sharedSlabInstances: 1,
      mountedWorktrees: this.mounts.size,
      sharedEntries,
      sharedUniqueFilters: s.uniqueFilters,
      sharedDedupHits: s.dedupHits,
      intraSlabDedupRatio: Math.round((1 - s.uniqueFilters / denom) * 1000000) / 1000000,
      sharedSlabBytes: s.slabBytes,
      deltaEntries,
      whiteouts,
      effectiveEntries,
      slabFileLoaded: this.slabLoadStatus,
      slabFileDigest: slabDigest,
      mounts: [...this.mounts.values()].map((m) => ({ mountPath: m.mountPath, port: m.server.port })),
    };
  }

  private async launchFuse3(opts: { server: AwaiMountServer; mountPath: string; fuseSocket: string }): Promise<{ ok: boolean; error?: string; proxy?: ReturnType<typeof spawn>; parent?: ReturnType<typeof spawn> }> {
    const proxyBin = this.opts.fuseProxyBin;
    const fusermount3 = this.opts.fusermount3Bin ?? "fusermount3";
    if (!proxyBin) return { ok: false, error: "fuse3-proxy-bin-missing" };
    const sock = opts.fuseSocket;
    try { if (fs.existsSync(sock)) fs.unlinkSync(sock); } catch {}
    const fuseSrv = net.createServer((conn) => {
      let buf = "";
      let chain: Promise<void> = Promise.resolve();
      conn.on("data", (chunk) => {
        buf = (buf as string) + chunk.toString("utf8");
        let idx: number;
        while ((idx = (buf as string).indexOf("\n")) >= 0) {
          const line = (buf as string).slice(0, idx);
          buf = (buf as string).slice(idx + 1);
          if (!line.trim()) continue;
          chain = chain.then(async () => {
            try {
              const parsed = JSON.parse(line) as Record<string, unknown>;
              const reply = await this.handleFuse3Request(opts.server, parsed);
              if (!conn.destroyed) conn.write(JSON.stringify(reply) + "\n");
            } catch (err) {
              try { if (!conn.destroyed) conn.write(JSON.stringify({ op: "error", error: -5, message: (err as Error).message }) + "\n"); } catch {}
            }
          });
        }
      });
      conn.on("error", () => {});
    });
    (this as unknown as { _fuseServers?: Map<string, net.Server> })._fuseServers ??= new Map();
    (this as unknown as { _fuseServers: Map<string, net.Server> })._fuseServers.set(opts.mountPath, fuseSrv);
    await new Promise<void>((resolve, reject) => {
      fuseSrv.on("error", reject);
      fuseSrv.listen(sock, () => resolve());
    });
    // The real parent is native/fuse3/fusermount-parent.py (python3 socketpair +
    // SCM_RIGHTS). Node has no socketpair/SCM_RIGHTS primitive, so the hub
    // delegates the fd handoff to that typed helper.
    const parentBin = this.opts.fusermount3Bin?.includes("parent") ? this.opts.fusermount3Bin : "python3";
    const helper = path.join(import.meta.dirname, "fuse3", "fusermount-parent.py");
    const parent = spawn(parentBin, [helper, proxyBin, opts.mountPath, sock, fusermount3], { stdio: ["ignore", "pipe", "pipe"] });
    let stderrBuf = "";
    parent.stderr?.on("data", (d) => { stderrBuf += d.toString(); });
    const ready = await new Promise<boolean>((resolve) => {
      const to = setTimeout(() => resolve(false), 15000);
      parent.stdout?.on("data", (d) => {
        if (d.toString().includes("ready")) { clearTimeout(to); resolve(true); }
      });
      parent.on("exit", () => { clearTimeout(to); resolve(false); });
    });
    if (!ready) {
      try { parent.kill("SIGKILL"); } catch {}
      try { fuseSrv.close(); } catch {}
      (this as unknown as { _fuseServers: Map<string, net.Server> })._fuseServers.delete(opts.mountPath);
      return { ok: false, error: "fusermount3-failed:" + stderrBuf.slice(0, 400) };
    }
    return { ok: true, parent };
  }
  private async stopFuse3(entry: AttachedMount): Promise<void> {
    const servers = (this as unknown as { _fuseServers?: Map<string, net.Server> })._fuseServers;
    const srv = servers?.get(entry.mountPath);
    if (srv) { try { srv.close(); } catch {} servers!.delete(entry.mountPath); }
    if (entry.fuseProxyProc) { try { entry.fuseProxyProc.kill("SIGTERM"); } catch {} entry.fuseProxyProc = null; }
    if (entry.fuseParentProc) { try { (entry.fuseParentProc as ReturnType<typeof spawn>).kill("SIGTERM"); } catch {} entry.fuseParentProc = null; }
    // Reap any leftover mount through fusermount3 -u (rootless; never -f bursts).
    try { spawnSync(this.opts.fusermount3Bin ?? "fusermount3", ["-u", entry.mountPath], { timeout: 8000 }); } catch {}
  }
  async handleFuse3Request(server: AwaiMountServer, req: Record<string, unknown>): Promise<Record<string, unknown>> {
    const op = String(req.op ?? "");
    const ino: unknown = req.ino ?? 1;
    switch (op) {
      case "lookup": return server.fuseLookup(ino, String(req.name ?? ""));
      case "getattr": return server.fuseGetattr(ino);
      case "setattr": return server.fuseSetattr(ino, Number(req.valid ?? 0), Number(req.size ?? 0), Number(req.mtimeSec ?? 0), Number(req.mode ?? 0));
      case "readlink": return server.fuseReadlink(ino);
      case "mkdir": return server.fuseMkdir(ino, String(req.name ?? ""), Number(req.mode ?? 0o755));
      case "unlink": return server.fuseUnlink(ino, String(req.name ?? ""));
      case "rmdir": return server.fuseRmdir(ino, String(req.name ?? ""));
      case "symlink": return server.fuseSymlink(ino, String(req.name ?? ""), String(req.target ?? ""));
      case "rename": return server.fuseRename(ino, String(req.name ?? ""), (req.newDir ?? ino), String(req.newName ?? ""));
      case "link": return server.fuseLink((req.oldIno ?? ino), ino, String(req.name ?? ""));
      case "create": return server.fuseCreate(ino, String(req.name ?? ""), Number(req.flags ?? 0), Number(req.mode ?? 0o644));
      case "open": return server.fuseOpen(ino, Number(req.flags ?? 0));
      case "read": return server.fuseRead(ino, Number(req.offset ?? 0), Number(req.size ?? 0));
      case "write": return server.fuseWrite(ino, Number(req.offset ?? 0), String(req.dataHex ?? ""));
      case "fsync": return server.fuseFsync(ino);
      case "flush": return server.fuseFlush(ino);
      case "release": return server.fuseRelease(ino);
      case "readdir": return server.fuseReaddir(ino, Number(req.offset ?? 0));
      case "access": return server.fuseAccess(ino, Number(req.mask ?? 0));
      case "statfs": return server.fuseStatfs();
      case "lseek": return server.fuseLseek(ino, Number(req.offset ?? 0), Number(req.whence ?? 0));
      case "error": return { op: "error", error: Number(req.error ?? -38) };
      default: return { op, error: -38 };
    }
  }

  async handleRequest(req: Record<string, unknown>): Promise<Record<string, unknown>> {
    const action = String(req.action ?? "");
    if (action === "fuse3-request") {
      const mountPath = path.resolve(String(req.mountPath ?? ""));
      const entry = this.mounts.get(mountPath);
      if (!entry) return { ok: false, action, error: "not-attached" };
      const reply = await this.handleFuse3Request(entry.server, (req.fuse ?? {}) as Record<string, unknown>);
      return { ok: true, action, mountPath, fuse: reply };
    }
    if (action === "attach-worktree") {
      const r = await this.attach({
        mountPath: String(req.mountPath ?? ""),
        deltaDrive: String(req.deltaDrive ?? ""),
        transport: req.transport ? String(req.transport) : undefined,
        fuseSocket: req.fuseSocket ? String(req.fuseSocket) : undefined,
        scratchDir: req.scratchDir ? String(req.scratchDir) : undefined,
        stagingDir: req.stagingDir ? String(req.stagingDir) : undefined,
        fsmonitorSocket: req.fsmonitorSocket ? String(req.fsmonitorSocket) : undefined,
        searchSocket: req.searchSocket ? String(req.searchSocket) : undefined,
        cacheMib: req.cacheMib ? Number(req.cacheMib) : undefined,
      });
      return { ok: r.ok, action, mountPath: r.mountPath, port: r.port ?? null, fuseSocket: (r as HubAttachResult & { fuseSocket?: string }).fuseSocket ?? null, transport: req.transport ? String(req.transport) : "nfsv3", error: r.error ?? null };
    }
    if (action === "detach-worktree") {
      const r = await this.detach(String(req.mountPath ?? ""));
      return { ok: r.ok, action, error: r.error ?? null };
    }
    if (action === "stats") {
      return { ok: true, action, stats: this.stats() };
    }
    return { ok: false, action, error: "unknown-action" };
  }

  async startControlSocket(): Promise<void> {
    const sock = this.opts.controlSocket;
    try { if (fs.existsSync(sock)) fs.unlinkSync(sock); } catch {}
    fs.mkdirSync(path.dirname(sock), { recursive: true, mode: 0o700 });
    await new Promise<void>((resolve, reject) => {
      const prevMask = process.umask(0o077);
      const srv = net.createServer((conn) => {
        const chunks: Buffer[] = [];
        let answered = false;
        const answer = async (rawText: string) => {
          if (answered) return;
          answered = true;
          try {
            const line = rawText.split("\n")[0]!.trim();
            const parsed = line ? (JSON.parse(line) as Record<string, unknown>) : {};
            const reply = await this.handleRequest(parsed);
            if (!conn.destroyed) conn.end(JSON.stringify(reply) + "\n");
          } catch (err) {
            try { if (!conn.destroyed) { conn.write(JSON.stringify({ ok: false, error: (err as Error).message }) + "\n"); conn.end(); } } catch {}
          }
        };
        conn.on("data", (c: Buffer) => {
          chunks.push(c);
          const rawSoFar = Buffer.concat(chunks).toString("utf8");
          if (rawSoFar.includes("\n")) void answer(rawSoFar);
        });
        conn.on("end", () => { void answer(Buffer.concat(chunks).toString("utf8")); });
        conn.on("error", () => {});
      });
      srv.on("error", (err) => { process.umask(prevMask); reject(err); });
      srv.listen(sock, () => { process.umask(prevMask); this.controlServer = srv; resolve(); });
    });
  }

  async stop(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    for (const mountPath of [...this.mounts.keys()]) {
      await this.detach(mountPath).catch(() => {});
    }
    // Deterministic .slab cache write happens through attach of the first
    // worktree (mount.mts shared slab hook) and explicitly on shutdown.
    try { this.persistSlab(); } catch {}
    this.stopBaseServe();
    if (this.controlServer) {
      await new Promise<void>((res) => this.controlServer!.close(() => res()));
      this.controlServer = null;
    }
    try { if (fs.existsSync(this.opts.controlSocket)) fs.unlinkSync(this.opts.controlSocket); } catch {}
  }
}

export function hubRequest(
  socketPath: string,
  request: Record<string, unknown>,
  timeoutMs = 60000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const conn = net.createConnection(socketPath);
    const chunks: Buffer[] = [];
    let settled = false;
    const timer = setTimeout(() => { try { conn.destroy(); } catch {} reject(new Error("hub-request-timeout")); }, timeoutMs);
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : { ok: false, error: "empty-reply" });
      } catch (err) { reject(err as Error); }
    };
    conn.on("connect", () => { conn.write(JSON.stringify(request) + "\n"); });
    conn.on("data", (c: Buffer) => { chunks.push(c); if (Buffer.concat(chunks).includes(10)) { try { conn.end(); } catch {} finish(); } });
    conn.on("end", () => {
      finish();
    });
    conn.on("error", (err) => { clearTimeout(timer); reject(err); });
  });
}

export function parseHubArgs(argv: readonly string[]): HubOptions {
  let awaifsBin = "";
  let keyPath = "";
  let baseDrive = "";
  let baseKey = "";
  let depCasDir: string | undefined;
  let gitObjectsDir: string | undefined;
  let slabFile = "";
  let controlSocket = "";
  let hubRoot = "";
  let fuseProxyBin: string | undefined;
  let fusermount3Bin: string | undefined;
  let cacheMib = 128;
  const need = (i: number, flag: string): string => {
    const v = argv[i];
    if (!v) throw new Error(flag + " requires a value");
    return v;
  };
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--base-drive") baseDrive = path.resolve(need(++i, a));
    else if (a === "--base-key") baseKey = path.resolve(need(++i, a));
    else if (a === "--dep-cas-dir") depCasDir = path.resolve(need(++i, a));
    else if (a === "--git-objects-dir") gitObjectsDir = path.resolve(need(++i, a));
    else if (a === "--slab-file") slabFile = path.resolve(need(++i, a));
    else if (a === "--hub-socket" || a === "--control-socket") controlSocket = path.resolve(need(++i, a));
    else if (a === "--hub-root") hubRoot = path.resolve(need(++i, a));
    else if (a === "--cache-mib") cacheMib = Number(need(++i, a));
    else if (a === "--fuse-proxy-bin") fuseProxyBin = path.resolve(need(++i, a));
    else if (a === "--fusermount3-bin") fusermount3Bin = need(++i, a);
    else if (a.startsWith("-")) throw new Error("unknown option: " + a);
    else pos.push(a);
  }
  if (pos.length >= 2 && !awaifsBin) { awaifsBin = path.resolve(pos[0]!); keyPath = path.resolve(pos[1]!); }
  if (!awaifsBin || !keyPath) throw new Error("usage: node native/mount-hub.mts AWAIFS KEY --base-drive <drive> --base-key <key> --slab-file <path> --hub-socket <path> --hub-root <dir> [--dep-cas-dir <dir>] [--git-objects-dir <dir>] [--cache-mib N]");
  if (!baseDrive || !baseKey) throw new Error("--base-drive and --base-key are required");
  if (!slabFile) throw new Error("--slab-file is required");
  if (!controlSocket) throw new Error("--hub-socket is required");
  if (!hubRoot) throw new Error("--hub-root is required");
  return { awaifsBin, keyPath, baseDrive, baseKey, depCasDir, gitObjectsDir, slabFile, controlSocket, hubRoot, cacheMib, fuseProxyBin, fusermount3Bin };
}

export function usage(): string {
  return [
    "Usage: node native/mount-hub.mts AWAIFS KEY --base-drive <drive> --base-key <key> --slab-file <path> --hub-socket <path> --hub-root <dir> [--dep-cas-dir <dir>] [--git-objects-dir <dir>] [--cache-mib N]",
    "",
    "One hub process, ONE shared RO L1 awaifs serve child, ONE shared immutable",
    "L1+L2 FilterSlab (SHA-256 verified .slab cache), N worktree mounts.",
    "Control: worktree-ctl.mts attach-worktree|detach-worktree|stats --hub-socket <path> ...",
  ].join("\n");
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let opts: HubOptions;
  try {
    opts = parseHubArgs(argv);
  } catch (err) {
    console.error("mount-hub: " + (err as Error).message);
    console.error(usage());
    return 2;
  }
  fs.mkdirSync(opts.hubRoot, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(opts.slabFile), { recursive: true, mode: 0o700 });
  const hub = new MountHub(opts);
  await hub.startBaseServe();
  await hub.startControlSocket();
  const ready = {
    pid: process.pid,
    hubSocket: opts.controlSocket,
    slabFile: opts.slabFile,
    slabLoadStatus: hub.slabLoadStatus,
    slabLoadError: hub.slabLoadError ?? null,
    baseServeSocket: path.join(opts.hubRoot, "base-serve.sock"),
    sharedSlabInstances: 1,
  };
  process.stdout.write(JSON.stringify(ready) + "\n");
  process.on("SIGTERM", () => { void hub.stop().then(() => process.exit(0)); });
  process.on("SIGINT", () => { void hub.stop().then(() => process.exit(0)); });
  return await new Promise<number>((resolve) => {
    const tick = () => { if (hub["shuttingDown"]) resolve(0); else setTimeout(tick, 500); };
    tick();
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code)).catch((err) => {
    console.error("mount-hub: " + (err as Error).message);
    process.exit(1);
  });
}
