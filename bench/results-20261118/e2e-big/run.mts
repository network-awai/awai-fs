#!/usr/bin/env node
// Historical reproduction runner for bench/results-20261118/e2e-big (AWAI-3378).
// Original checkout: /Users/junkawasaki/github/wt/claude/awai-3378-w1-lazy/otehon/wnfs-cljc

import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface E2eBigOptions {
  help: boolean;
  dryRun: boolean;
  root: string;
  outDir: string;
  sizesGiB: number[];
}

export function usage(): string {
  return [
    "Usage: node bench/results-20261118/e2e-big/run.mts [--root <dir>] [--out-dir <dir>] [--dry-run] [--help]",
    "",
    "Runs the 2 GiB and 4 GiB seal + LAZY=1 read e2e benchmark harness.",
    "",
    "Options:",
    "  --root <dir>     Repository root (default: AWAI_FS_ROOT or repo root)",
    "  --out-dir <dir>  Working/output directory (default: E2E_BIG_DIR or <root>/.agent-output/e2e-big)",
    "  --dry-run        Print the planned commands without running them",
    "  -h, --help       Show this help text",
  ].join("\n");
}

export function parseE2eBigArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): E2eBigOptions {
  let help = false;
  let dryRun = false;
  let root = env.AWAI_FS_ROOT ?? resolve(import.meta.dirname, "../../..");
  let outDir = env.E2E_BIG_DIR ?? "";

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
    outDir: outDir || join(root, ".agent-output", "e2e-big"),
    sizesGiB: [2, 4],
  };
}

function runTimed(
  cwd: string,
  args: readonly string[],
  stdoutPath: string,
  stderrPath: string,
  extraEnv: Record<string, string> = {},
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

export function buildE2eBigPlan(opts: E2eBigOptions) {
  const nbbCli = join(opts.root, "node_modules", "nbb", "cli.js");
  return opts.sizesGiB.map((g) => ({
    sizeGiB: g,
    seal: {
      cmd: [process.execPath, nbbCli, "-cp", "src:bench", "bench/e2e.cljs", "seal", join(opts.outDir, `src${g}.bin`), join(opts.outDir, `store${g}`), join(opts.outDir, `state${g}.json`)],
      stdout: join(opts.outDir, `seal${g}.out`),
      stderr: join(opts.outDir, `seal${g}.time`),
    },
    read: {
      env: { LAZY: "1" },
      cmd: [process.execPath, nbbCli, "-cp", "src:bench", "bench/e2e.cljs", "read", "x", join(opts.outDir, `store${g}`), join(opts.outDir, `state${g}.json`)],
      stdout: join(opts.outDir, `read${g}.out`),
      stderr: join(opts.outDir, `read${g}.time`),
    },
    cleanupStore: join(opts.outDir, `store${g}`),
  }));
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let opts: E2eBigOptions;
  try {
    opts = parseE2eBigArgs(argv);
  } catch (err) {
    console.error(`e2e-big/run.mts: ${(err as Error).message}`);
    console.error(usage());
    return 2;
  }

  if (opts.help) {
    console.log(usage());
    return 0;
  }

  const steps = buildE2eBigPlan(opts);
  if (opts.dryRun) {
    console.log(JSON.stringify({ dryRun: true, root: opts.root, outDir: opts.outDir, steps }, null, 2));
    return 0;
  }

  mkdirSync(opts.outDir, { recursive: true });
  for (const step of steps) {
    const sealStatus = runTimed(opts.root, step.seal.cmd, step.seal.stdout, step.seal.stderr);
    if (sealStatus !== 0) return sealStatus;
    const readStatus = runTimed(opts.root, step.read.cmd, step.read.stdout, step.read.stderr, step.read.env);
    if (readStatus !== 0) return readStatus;
    rmSync(step.cleanupStore, { recursive: true, force: true });
  }
  writeFileSync(join(opts.outDir, "done"), "finished\n", "utf8");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
