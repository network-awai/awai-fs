#!/usr/bin/env node
// Historical reproduction runner for bench/results-20261118/e2e-sha (AWAI-3394).
// Original checkout: /Users/junkawasaki/github/wt/claude/awai-3394-sha256/otehon/wnfs-cljc

import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface E2eShaOptions {
  help: boolean;
  dryRun: boolean;
  root: string;
  outDir: string;
  cidHash: string;
}

export function usage(): string {
  return [
    "Usage: node bench/results-20261118/e2e-sha/run.mts [--root <dir>] [--out-dir <dir>] [--dry-run] [--help]",
    "",
    "Runs the CID_HASH=sha256 seal + LAZY=1 read e2e benchmark harness.",
    "",
    "Options:",
    "  --root <dir>     Repository root (default: AWAI_FS_ROOT or repo root)",
    "  --out-dir <dir>  Working/output directory (default: E2E_SHA_DIR or <root>/.agent-output/e2e-sha)",
    "  --dry-run        Print the planned commands without running them",
    "  -h, --help       Show this help text",
  ].join("\n");
}

export function parseE2eShaArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): E2eShaOptions {
  let help = false;
  let dryRun = false;
  let root = env.AWAI_FS_ROOT ?? resolve(import.meta.dirname, "../../..");
  let outDir = env.E2E_SHA_DIR ?? "";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--root") {
      const next = argv[++i];
      if (!next) throw new Error("--root requires a directory path");
      root = resolve(next);
    } else if (arg === "--out-dir") {
      const next = argv[++i];
      if (!next) throw new Error("--out-dir requires a directory path");
      outDir = resolve(next);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    help,
    dryRun,
    root,
    outDir: outDir || join(root, ".agent-output", "e2e-sha"),
    cidHash: env.CID_HASH ?? "sha256",
  };
}

function runTimed(
  cwd: string,
  args: readonly string[],
  stdoutPath: string,
  stderrPath: string,
  extraEnv: Record<string, string>,
): number {
  const timeFlag = process.platform === "darwin" ? "-l" : "-v";
  const outFd = openSync(stdoutPath, "w");
  const errFd = openSync(stderrPath, "w");
  try {
    const result = spawnSync("/usr/bin/time", [timeFlag, ...args], {
      cwd,
      env: { ...process.env, ...extraEnv },
      stdio: ["ignore", outFd, errFd],
    });
    if (result.error) {
      throw result.error;
    }
    return result.status ?? 1;
  } finally {
    closeSync(outFd);
    closeSync(errFd);
  }
}

export function buildE2eShaPlan(opts: E2eShaOptions) {
  const nbbCli = join(opts.root, "node_modules", "nbb", "cli.js");
  return {
    seal: {
      env: { CID_HASH: opts.cidHash },
      cmd: [process.execPath, nbbCli, "-cp", "src:bench", "bench/e2e.cljs", "seal", join(opts.outDir, "src.bin"), join(opts.outDir, "store"), join(opts.outDir, "state.json")],
      stdout: join(opts.outDir, "seal.out"),
      stderr: join(opts.outDir, "seal.time"),
    },
    read: {
      env: { CID_HASH: opts.cidHash, LAZY: "1" },
      cmd: [process.execPath, nbbCli, "-cp", "src:bench", "bench/e2e.cljs", "read", "x", join(opts.outDir, "store"), join(opts.outDir, "state.json")],
      stdout: join(opts.outDir, "read.out"),
      stderr: join(opts.outDir, "read.time"),
    },
  };
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let opts: E2eShaOptions;
  try {
    opts = parseE2eShaArgs(argv);
  } catch (err) {
    console.error(`e2e-sha/run.mts: ${(err as Error).message}`);
    console.error(usage());
    return 2;
  }

  if (opts.help) {
    console.log(usage());
    return 0;
  }

  const plan = buildE2eShaPlan(opts);
  if (opts.dryRun) {
    console.log(JSON.stringify({ dryRun: true, root: opts.root, outDir: opts.outDir, plan }, null, 2));
    return 0;
  }

  mkdirSync(opts.outDir, { recursive: true });
  const sealStatus = runTimed(opts.root, plan.seal.cmd, plan.seal.stdout, plan.seal.stderr, plan.seal.env);
  if (sealStatus !== 0) return sealStatus;
  const readStatus = runTimed(opts.root, plan.read.cmd, plan.read.stdout, plan.read.stderr, plan.read.env);
  if (readStatus !== 0) return readStatus;
  writeFileSync(join(opts.outDir, "done"), "finished\n", "utf8");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
