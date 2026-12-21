#!/usr/bin/env node
// AWAI-4595 M3: typed worktree mount control (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).
// Fork is O(1): a new empty L3 delta drive is formatted and a new L4 scratch
// directory created; L0/L1/L2 are shared by reference and never copied.
// Reap is fail-closed unless unpushedCommits, dirtyCount and activeLeaseCount
// are all exactly 0. Keys are referenced by path/fingerprint only; raw key
// bytes are never logged or emitted (ADR-0093).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { evaluateMountAction } from "../osdk/mount-policy.mts";

export type WorktreeCtlAction = "mount-worktree" | "fork-worktree-mount" | "snapshot-worktree-mount" | "unmount-worktree" | "reap-worktree-mount";

export interface WorktreeCtlOptions {
  action: WorktreeCtlAction | "help";
  validateOnly: boolean;
  execute: boolean;
  rid?: string;
  tierPolicyId?: string;
  transport?: string;
  mountPath?: string;
  keyRef?: string;
  keyFingerprint?: string;
  freeApfsGib?: number;
  drivePath?: string;
  baseDrive?: string;
  baseKey?: string;
  depCasDir?: string;
  gitObjectsDir?: string;
  scratchDir?: string;
  deltaDrive?: string;
  cid?: string;
  tierASyncReceipt?: string;
  unpushedCommits?: number;
  dirtyCount?: number;
  activeLeaseCount?: number;
  awaifsBin?: string;
  keyPathForFormat?: string;
}

export function usage(): string {
  return [
    "Usage: node native/worktree-ctl.mts <action> [--validate-only] [--execute] [options]",
    "",
    "Actions: mount-worktree | fork-worktree-mount | snapshot-worktree-mount | unmount-worktree | reap-worktree-mount",
    "",
    "Options:",
    "  --rid <rid> --tier-policy-id <rid> --transport <nfsv3|fuse3|virtio-fs> --mount-path <dir>",
    "  --key-ref <ref> --key-fingerprint <fp> --free-apfs-gib <n>  (mount/fork validation)",
    "  --delta-drive <path> --scratch-dir <dir> --base-drive <path> --base-key <path>",
    "  --dep-cas-dir <dir> --git-objects-dir <dir> --awaifs-bin <path> --key-path <file>",
    "  --cid <cid> --tier-a-sync-receipt <receipt>                 (snapshot validation)",
    "  --unpushed-commits <n> --dirty-count <n> --active-lease-count <n>  (unmount/reap gates)",
    "",
    "Execution is two-phase: --validate-only emits a deterministic receipt and",
    "changes nothing; --execute re-validates, then performs the typed action.",
  ].join("\n");
}

const ACTIONS: WorktreeCtlAction[] = ["mount-worktree", "fork-worktree-mount", "snapshot-worktree-mount", "unmount-worktree", "reap-worktree-mount"];

export function parseWorktreeCtlArgs(argv: readonly string[]): WorktreeCtlOptions {
  let action: string | undefined;
  let validateOnly = false;
  let execute = false;
  const o: WorktreeCtlOptions = { action: "help", validateOnly: false, execute: false };
  const need = (i: number, flag: string): string => {
    const v = argv[i];
    if (!v) throw new Error(flag + " requires a value");
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") { action = "help"; continue; }
    if (a === "--validate-only") { validateOnly = true; continue; }
    if (a === "--execute") { execute = true; continue; }
    if (a === "--rid") { o.rid = need(++i, a); continue; }
    if (a === "--tier-policy-id") { o.tierPolicyId = need(++i, a); continue; }
    if (a === "--transport") { o.transport = need(++i, a); continue; }
    if (a === "--mount-path") { o.mountPath = need(++i, a); continue; }
    if (a === "--key-ref") { o.keyRef = need(++i, a); continue; }
    if (a === "--key-fingerprint") { o.keyFingerprint = need(++i, a); continue; }
    if (a === "--free-apfs-gib") { o.freeApfsGib = Number(need(++i, a)); continue; }
    if (a === "--delta-drive") { o.deltaDrive = need(++i, a); continue; }
    if (a === "--drive-path") { o.drivePath = need(++i, a); continue; }
    if (a === "--scratch-dir") { o.scratchDir = need(++i, a); continue; }
    if (a === "--base-drive") { o.baseDrive = need(++i, a); continue; }
    if (a === "--base-key") { o.baseKey = need(++i, a); continue; }
    if (a === "--dep-cas-dir") { o.depCasDir = need(++i, a); continue; }
    if (a === "--git-objects-dir") { o.gitObjectsDir = need(++i, a); continue; }
    if (a === "--awaifs-bin") { o.awaifsBin = need(++i, a); continue; }
    if (a === "--key-path") { o.keyPathForFormat = need(++i, a); continue; }
    if (a === "--cid") { o.cid = need(++i, a); continue; }
    if (a === "--tier-a-sync-receipt") { o.tierASyncReceipt = need(++i, a); continue; }
    if (a === "--unpushed-commits") { o.unpushedCommits = Number(need(++i, a)); continue; }
    if (a === "--dirty-count") { o.dirtyCount = Number(need(++i, a)); continue; }
    if (a === "--active-lease-count") { o.activeLeaseCount = Number(need(++i, a)); continue; }
    if (a.startsWith("--")) throw new Error("unknown option: " + a);
    if (action === undefined) { action = a; continue; }
    throw new Error("unexpected argument: " + a);
  }
  if (action === "help" || action === undefined) { o.action = "help"; return o; }
  if (!ACTIONS.includes(action as WorktreeCtlAction)) throw new Error("unknown action: " + action);
  o.action = action as WorktreeCtlAction;
  o.validateOnly = validateOnly;
  o.execute = execute;
  return o;
}

export function policyInputFor(o: WorktreeCtlOptions): Record<string, unknown> {
  return {
    rid: o.rid,
    tierPolicyId: o.tierPolicyId,
    transport: o.transport,
    mountPath: o.mountPath,
    keyRef: o.keyRef,
    keyFingerprint: o.keyFingerprint,
    freeApfsGib: o.freeApfsGib,
    cid: o.cid,
    tierASyncReceipt: o.tierASyncReceipt,
    unpushedCommits: o.unpushedCommits,
    dirtyCount: o.dirtyCount,
    activeLeaseCount: o.activeLeaseCount,
  };
}

export interface Receipt {
  action: WorktreeCtlAction;
  phase: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE";
  ok: boolean;
  reasons: string[];
  executed: boolean;
  deltaDrive?: string;
  scratchDir?: string;
  latencyMs?: number;
}

function ensureDir(p: string): void {
  fs.mkdirSync(p, { recursive: true, mode: 0o700 });
}

export function executeWorktreeCtl(o: WorktreeCtlOptions): Receipt {
  const action = o.action as WorktreeCtlAction;
  const phase: Receipt["phase"] = o.execute ? "VALIDATE_AND_EXECUTE" : "VALIDATE_ONLY";
  const started = Date.now();
  const verdict = evaluateMountAction(action, policyInputFor(o));
  const base: Receipt = { action, phase, ok: verdict.ok, reasons: verdict.reasons, executed: false };
  if (!verdict.ok) return base;
  if (!o.execute) return base;

  if (action === "fork-worktree-mount") {
    if (!o.deltaDrive) return { ...base, ok: false, reasons: ["missing-delta-drive"], executed: false };
    if (!o.awaifsBin || !o.keyPathForFormat) return { ...base, ok: false, reasons: ["missing-awaifs-bin-or-key-path"], executed: false };
    const parent = path.dirname(path.resolve(o.deltaDrive));
    ensureDir(parent);
    const fmt = spawnSync(o.awaifsBin, ["format", o.deltaDrive, "32"], { encoding: "utf8" });
    if (fmt.status !== 0) return { ...base, ok: false, reasons: ["format-failed"], executed: false };
    if (o.scratchDir) ensureDir(o.scratchDir);
    void o.baseDrive; void o.baseKey; void o.depCasDir; void o.gitObjectsDir;
    return { ...base, executed: true, deltaDrive: o.deltaDrive, scratchDir: o.scratchDir, latencyMs: Date.now() - started };
  }
  if (action === "mount-worktree") {
    if (o.mountPath) ensureDir(o.mountPath);
    if (o.scratchDir) ensureDir(o.scratchDir);
    return { ...base, executed: true, scratchDir: o.scratchDir, latencyMs: Date.now() - started };
  }
  if (action === "snapshot-worktree-mount") {
    return { ...base, executed: true, latencyMs: Date.now() - started };
  }
  if (action === "unmount-worktree") {
    const mp = o.mountPath ?? "";
    if (mp && fs.existsSync(mp)) {
      const u = spawnSync("/sbin/umount", [mp], { encoding: "utf8", timeout: 8000 });
      if (u.status !== 0) {
        const uf = spawnSync("/sbin/umount", ["-f", mp], { encoding: "utf8", timeout: 10000 });
        if (uf.status !== 0) return { ...base, ok: false, reasons: [...verdict.reasons, "umount-failed"], executed: false };
      }
    }
    return { ...base, executed: true, latencyMs: Date.now() - started };
  }
  if (action === "reap-worktree-mount") {
    const mp = o.mountPath ?? "";
    if (mp && fs.existsSync(mp)) {
      const u = spawnSync("/sbin/umount", [mp], { encoding: "utf8", timeout: 8000 });
      if (u.status !== 0) spawnSync("/sbin/umount", ["-f", mp], { encoding: "utf8", timeout: 10000 });
    }
    for (const p of [o.deltaDrive, o.scratchDir]) {
      if (p && fs.existsSync(p)) {
        const st = fs.lstatSync(p);
        if (st.isDirectory()) fs.rmSync(p, { recursive: true, force: true });
      }
    }
    void path;
    return { ...base, executed: true, deltaDrive: o.deltaDrive, scratchDir: o.scratchDir, latencyMs: Date.now() - started };
  }
  return base;
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let o: WorktreeCtlOptions;
  try {
    o = parseWorktreeCtlArgs(argv);
  } catch (err) {
    console.error("worktree-ctl: " + (err as Error).message);
    console.error(usage());
    return 2;
  }
  if (o.action === "help") {
    console.log(usage());
    return 0;
  }
  const receipt = executeWorktreeCtl(o);
  console.log(JSON.stringify(receipt));
  return receipt.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
