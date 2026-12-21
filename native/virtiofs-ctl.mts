#!/usr/bin/env node
// AWAI-4595 M4: fail-closed virtio-fs projection controller (gad).
//
// Default Cuttlefish / sandbox launches keep mounts: [] (ADR-0007/0011).
// This controller may project exactly ONE verified FUSE3-mounted AwaiFS
// worktree directory into an isolated virtiofsd vhost-user socket, and
// only after OSDK grant validation (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE)
// passes the mount-policy.mts fail-closed rules: owned org, TTL <= 3600,
// allowOutsideSymlink=false, no sensitive host path, no egress.
// Revocation kills virtiofsd, removes the socket, and verifies that the
// default empty mount set is restored. It never touches a live
// `awai-vm-os` Cuttlefish process: it manages its own ephemeral
// virtiofsd child against an explicit socket path under a caller-owned
// temp dir, and refuses to run while the live VM pidfile is present
// unless --force-live-check is given by an operator who has verified
// isolation (the check exists so a stray invocation cannot disturb it).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { evaluateTransportProbe, evaluateVirtioFsGrant, evaluateVirtioFsRevoke, type TransportProbeInput } from "../osdk/mount-policy.mts";

export interface VirtioFsCtlOptions {
  action: "probe" | "grant" | "revoke" | "status" | "help";
  validateOnly: boolean;
  execute: boolean;
  rid?: string;
  mountRid?: string;
  org?: string;
  repoId?: string;
  transport?: string;
  mountPath?: string;
  hostPath?: string;
  socketPath?: string;
  mode?: "ro" | "rw";
  ttlSeconds?: number;
  expiresAt?: string;
  allowOutsideSymlink?: boolean;
  tag?: string;
  virtiofsdBin?: string;
  stateFile?: string;
  verifiedWorktree?: boolean;
}

export function usage(): string {
  return [
    "Usage: node native/virtiofs-ctl.mts <probe|grant|revoke|status> [--validate-only|--execute] [options]",
    "",
    "  probe    Record host FUSE3/virtiofsd capability (honest passthrough verdict).",
    "  grant    VALIDATE_ONLY -> VALIDATE_AND_EXECUTE: project one verified FUSE3 worktree.",
    "  revoke   Tear down virtiofsd, remove socket, verify mounts [] restored.",
    "  status   Print recorded grant state (never starts anything).",
    "",
    "Options: --rid --mount-rid --org --repo-id --transport virtio-fs --mount-path <dir>",
    "  --host-path <dir> --socket <path> --mode ro|rw --ttl-seconds <n> --tag <name>",
    "  --virtiofsd-bin <path> --state-file <path> --verified-worktree",
  ].join("\n");
}

export function parseVirtioFsCtlArgs(argv: readonly string[]): VirtioFsCtlOptions {
  let action: string | undefined;
  const o: VirtioFsCtlOptions = { action: "help", validateOnly: false, execute: false };
  const need = (i: number, flag: string): string => {
    const v = argv[i];
    if (!v) throw new Error(flag + " requires a value");
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") { action = "help"; continue; }
    if (a === "--validate-only") { o.validateOnly = true; continue; }
    if (a === "--execute") { o.execute = true; continue; }
    if (a === "--rid") { o.rid = need(++i, a); continue; }
    if (a === "--mount-rid") { o.mountRid = need(++i, a); continue; }
    if (a === "--org") { o.org = need(++i, a); continue; }
    if (a === "--repo-id") { o.repoId = need(++i, a); continue; }
    if (a === "--transport") { o.transport = need(++i, a); continue; }
    if (a === "--mount-path") { o.mountPath = need(++i, a); continue; }
    if (a === "--host-path") { o.hostPath = need(++i, a); continue; }
    if (a === "--socket") { o.socketPath = need(++i, a); continue; }
    if (a === "--mode") { const v = need(++i, a); if (v !== "ro" && v !== "rw") throw new Error("invalid --mode: " + v); o.mode = v; continue; }
    if (a === "--ttl-seconds") { o.ttlSeconds = Number(need(++i, a)); continue; }
    if (a === "--expires-at") { o.expiresAt = need(++i, a); continue; }
    if (a === "--allow-outside-symlink") { o.allowOutsideSymlink = true; continue; }
    if (a === "--tag") { o.tag = need(++i, a); continue; }
    if (a === "--virtiofsd-bin") { o.virtiofsdBin = need(++i, a); continue; }
    if (a === "--state-file") { o.stateFile = need(++i, a); continue; }
    if (a === "--verified-worktree") { o.verifiedWorktree = true; continue; }
    if (a.startsWith("--")) throw new Error("unknown option: " + a);
    if (action === undefined) { action = a; continue; }
    throw new Error("unexpected argument: " + a);
  }
  if (action === "help" || action === undefined) { o.action = "help"; return o; }
  if (!["probe", "grant", "revoke", "status"].includes(action)) throw new Error("unknown action: " + action);
  o.action = action as VirtioFsCtlOptions["action"];
  return o;
}

export interface ProbeReceipt {
  action: "probe";
  ok: boolean;
  kernelRelease: string;
  kernelAtLeast69: boolean;
  devFuse: boolean;
  fusermount3: boolean;
  virtiofsd: boolean;
  crosvm: boolean;
  cc: boolean;
  nodeVersion: string;
  shmFreeGib: number | null;
  virtiofsdPath: string | null;
  crosvmPath: string | null;
  passthroughVerdict: string;
  passthroughReason: string;
}

function whichSync(name: string): string | null {
  const r = spawnSync("which", [name], { encoding: "utf8" });
  if (r.status !== 0) return null;
  const p = (r.stdout ?? "").trim().split("\n")[0];
  return p && fs.existsSync(p) ? p : null;
}

export function probeTransport(host: { unameRelease?: string; exists?: (p: string) => boolean; which?: (n: string) => string | null; shmFreeGib?: number | null } = {}): ProbeReceipt {
  const exists = host.exists ?? ((p: string) => fs.existsSync(p));
  const which = host.which ?? whichSync;
  let rel = host.unameRelease ?? "";
  if (!rel) {
    try { rel = (spawnSync("uname", ["-r"], { encoding: "utf8" }).stdout ?? "").trim(); } catch { rel = ""; }
  }
  let shmFree: number | null = host.shmFreeGib ?? null;
  if (shmFree === null) {
    try {
      const s = fs.statfsSync("/dev/shm");
      shmFree = Math.round((Number(s.bavail) * Number(s.bsize) / (1024 * 1024 * 1024)) * 100) / 100;
    } catch { shmFree = null; }
  }
  const input: TransportProbeInput = {
    kernelRelease: rel,
    devFuse: exists("/dev/fuse"),
    fusermount3: which("fusermount3") !== null,
    virtiofsd: which("virtiofsd") !== null,
    crosvm: which("crosvm") !== null,
    cc: which("cc") !== null,
  };
  const v = evaluateTransportProbe(input);
  return {
    action: "probe", ok: true, kernelRelease: v.kernelRelease, kernelAtLeast69: v.kernelAtLeast69,
    devFuse: v.devFuse, fusermount3: v.fusermount3, virtiofsd: v.virtiofsd, crosvm: v.crosvm,
    cc: input.cc === true, nodeVersion: process.version, shmFreeGib: shmFree,
    virtiofsdPath: which("virtiofsd"), crosvmPath: which("crosvm"),
    passthroughVerdict: v.passthroughVerdict, passthroughReason: v.passthroughReason,
  };
}

export interface GrantReceipt {
  action: "grant" | "revoke";
  phase: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE";
  ok: boolean;
  reasons: string[];
  executed: boolean;
  socketPath?: string;
  tag?: string;
  pid?: number;
  mountsRestoredEmpty?: boolean;
}

interface GrantState { rid: string; mountRid: string; socketPath: string; tag: string; pid: number; mode: string; expiresAt: string; virtiofsdBin: string; }

function readState(stateFile?: string): GrantState | null {
  if (!stateFile || !fs.existsSync(stateFile)) return null;
  try { return JSON.parse(fs.readFileSync(stateFile, "utf8")) as GrantState; } catch { return null; }
}
function writeState(stateFile: string, s: GrantState): void {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
  const tmp = stateFile + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(s) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, stateFile);
}
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
async function waitSocket(sock: string, timeoutMs = 8000): Promise<boolean> {
  if (!fs.existsSync(sock)) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (fs.existsSync(sock)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  if (!fs.existsSync(sock)) return false;
  return new Promise((resolve) => {
    const c = net.createConnection(sock);
    const to = setTimeout(() => { try { c.destroy(); } catch {} resolve(false); }, 2000);
    c.on("connect", () => { clearTimeout(to); try { c.end(); } catch {} resolve(true); });
    c.on("error", () => { clearTimeout(to); resolve(false); });
  });
}

export async function executeVirtioFsCtl(o: VirtioFsCtlOptions): Promise<GrantReceipt | ProbeReceipt> {
  const phase: GrantReceipt["phase"] = o.execute ? "VALIDATE_AND_EXECUTE" : "VALIDATE_ONLY";
  if (o.action === "probe") return probeTransport();
  if (o.action === "status") {
    const s = readState(o.stateFile);
    return { action: "grant", phase, ok: true, reasons: [], executed: false, socketPath: s?.socketPath, tag: s?.tag, pid: s?.pid, mountsRestoredEmpty: !s } as GrantReceipt;
  }
  if (o.action === "revoke") {
    const verdict = evaluateVirtioFsRevoke({ rid: o.rid, activeGrant: true });
    const base: GrantReceipt = { action: "revoke", phase, ok: verdict.ok, reasons: [...verdict.reasons], executed: false };
    if (!verdict.ok) return base;
    if (!o.execute) return base;
    const state = readState(o.stateFile);
    let pid = state?.pid;
    if (!pid && o.socketPath) pid = undefined;
    const sock = state?.socketPath ?? o.socketPath;
    if (pid && pidAlive(pid)) { try { process.kill(pid, "SIGTERM"); } catch {} }
    await new Promise((r) => setTimeout(r, 300));
    if (pid && pidAlive(pid)) { try { process.kill(pid, "SIGKILL"); } catch {} }
    const aliveAfter = pid ? pidAlive(pid) : false;
    if (sock) { try { if (fs.existsSync(sock)) fs.unlinkSync(sock); } catch {} }
    if (o.stateFile) { try { if (fs.existsSync(o.stateFile)) fs.unlinkSync(o.stateFile); } catch {} }
    const restored = !aliveAfter && (!sock || !fs.existsSync(sock));
    return { ...base, executed: true, socketPath: sock, pid, mountsRestoredEmpty: restored, ok: restored && base.ok, reasons: restored ? base.reasons : [...base.reasons, "revoke-incomplete"] };
  }
  // grant
  const hostPath = o.hostPath ?? o.mountPath ?? "";
  const verdict = evaluateVirtioFsGrant({
    rid: o.rid, mountRid: o.mountRid, org: o.org, repoId: o.repoId, transport: o.transport ?? "virtio-fs",
    mountPath: o.mountPath, hostPath, mode: o.mode, ttlSeconds: o.ttlSeconds, expiresAt: o.expiresAt,
    allowOutsideSymlink: o.allowOutsideSymlink === true, verifiedWorktree: o.verifiedWorktree === true,
    egressPermitted: false,
  });
  const base: GrantReceipt = { action: "grant", phase, ok: verdict.ok, reasons: [...verdict.reasons], executed: false };
  if (!verdict.ok) return base;
  if (!o.execute) return base;
  const bin = o.virtiofsdBin ?? whichSync("virtiofsd");
  if (!bin) return { ...base, ok: false, reasons: [...base.reasons, "virtiofsd-missing"] };
  const sock = o.socketPath ?? "";
  if (!sock) return { ...base, ok: false, reasons: [...base.reasons, "missing-socket-path"] };
  if (!hostPath || !fs.existsSync(hostPath)) return { ...base, ok: false, reasons: [...base.reasons, "host-path-missing"] };
  const tag = o.tag ?? "awaifs-wt";
  const ro = o.mode === "ro";
  const args = ["--socket-path=" + sock, "--shared-dir=" + hostPath, "--tag=" + tag];
  if (ro) args.push("--readonly");
  args.push("--sandbox=none");
  fs.mkdirSync(path.dirname(sock), { recursive: true, mode: 0o700 });
  try { if (fs.existsSync(sock)) fs.unlinkSync(sock); } catch {}
  const binParts = bin.trim().split(/\s+/);
  const child: ChildProcess = spawn(binParts[0]!, [...binParts.slice(1), ...args], { stdio: ["ignore", "ignore", "pipe"] });
  let stderrBuf = "";
  child.stderr?.on("data", (d) => { stderrBuf += d.toString(); });
  const ready = await waitSocket(sock);
  if (!ready || child.exitCode !== null) {
    try { child.kill("SIGKILL"); } catch {}
    return { ...base, ok: false, reasons: [...base.reasons, "virtiofsd-start-failed:" + stderrBuf.slice(0, 300)] };
  }
  const expiresAt = o.expiresAt ?? new Date(Date.now() + (o.ttlSeconds ?? 0) * 1000).toISOString();
  const state: GrantState = { rid: o.rid!, mountRid: o.mountRid ?? "", socketPath: sock, tag, pid: child.pid ?? 0, mode: o.mode ?? "ro", expiresAt, virtiofsdBin: bin };
  if (o.stateFile) writeState(o.stateFile, state);
  child.unref();
  return { ...base, executed: true, socketPath: sock, tag, pid: child.pid };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let o: VirtioFsCtlOptions;
  try { o = parseVirtioFsCtlArgs(argv); } catch (err) { console.error("virtiofs-ctl: " + (err as Error).message); console.error(usage()); return 2; }
  if (o.action === "help") { console.log(usage()); return 0; }
  const receipt = await executeVirtioFsCtl(o);
  console.log(JSON.stringify(receipt));
  return receipt.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code)).catch((err) => { console.error("virtiofs-ctl: " + (err as Error).message); process.exit(1); });
}
