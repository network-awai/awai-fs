#!/usr/bin/env node
// AWAI-4395: run one case N times.
// Usage: node bench/profile-runs.mts <store-kind> <runs> <out.jsonl> file <bytes> | small <count> <bytes-each>
// Stops when less than 50 GiB is free. Stores are deleted after each run.

import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, rmSync, statfsSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export interface ProfileRunsOptions {
  help: boolean;
  dryRun: boolean;
  kind?: string;
  runs?: number;
  out?: string;
  source?: "file" | "small";
  x?: string;
  y?: string;
}

export function usage(): string {
  return [
    "Usage:",
    "  node bench/profile-runs.mts [--dry-run] <store-kind> <runs> <out.jsonl> file <bytes>",
    "  node bench/profile-runs.mts [--dry-run] <store-kind> <runs> <out.jsonl> small <count> <bytes-each>",
    "",
    "Stops with exit code 3 when 50 GiB or less is free on the current filesystem.",
    "Temporary stores are deleted after each run.",
  ].join("\n");
}

export function parseProfileRunsArgs(argv: readonly string[]): ProfileRunsOptions {
  let help = false;
  let dryRun = false;
  const positional: string[] = [];

  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else {
      positional.push(arg);
    }
  }

  if (help) {
    return { help: true, dryRun };
  }

  if (positional.length < 5) {
    throw new Error("Expected at least 5 positional arguments");
  }

  const [kind, runsRaw, out, source, x, y] = positional;
  const runs = Number(runsRaw);
  if (!Number.isInteger(runs) || runs < 0) {
    throw new Error(`Invalid runs count: ${runsRaw}`);
  }
  if (source !== "file" && source !== "small") {
    throw new Error(`Source mode must be 'file' or 'small', got '${source}'`);
  }
  if (source === "small" && !y) {
    throw new Error("Source mode 'small' requires <count> <bytes-each>");
  }

  return { help: false, dryRun, kind, runs, out, source, x, y };
}

export function getFreeGiB(targetPath = "."): number {
  const stats = statfsSync(targetPath);
  const availBytes = Number(stats.bavail) * Number(stats.bsize);
  return Math.floor(availBytes / 1073741824);
}

function runNbb(args: readonly string[], appendStdoutTo?: string): number {
  const nbbArgs = ["node_modules/nbb/cli.js", "-cp", "src:bench", "bench/profile.cljs", ...args];
  let outFd: number | undefined;
  try {
    if (appendStdoutTo) {
      outFd = openSync(appendStdoutTo, "a");
    }
    const result = spawnSync(process.execPath, nbbArgs, {
      stdio: ["inherit", outFd !== undefined ? outFd : "inherit", "inherit"],
    });
    if (result.error) {
      console.error(`bench/profile-runs.mts: failed to execute node: ${result.error.message}`);
      return 1;
    }
    return result.status ?? 1;
  } finally {
    if (outFd !== undefined) {
      closeSync(outFd);
    }
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let opts: ProfileRunsOptions;
  try {
    opts = parseProfileRunsArgs(argv);
  } catch (err) {
    console.error(`bench/profile-runs.mts: ${(err as Error).message}`);
    console.error(usage());
    return 2;
  }

  if (opts.help) {
    console.log(usage());
    return 0;
  }

  const kind = opts.kind!;
  const runs = opts.runs!;
  const out = opts.out!;
  const source = opts.source!;
  let x = opts.x!;
  const y = opts.y;

  const work = join(".agent-output", `profile-${process.pid}`);
  if (opts.dryRun) {
    const plan = {
      dryRun: true,
      kind,
      runs,
      out,
      source,
      x,
      ...(y !== undefined ? { y } : {}),
      workDir: work,
      minFreeGiB: 51,
    };
    console.log(JSON.stringify(plan, null, 2));
    return 0;
  }

  mkdirSync(work, { recursive: true });
  mkdirSync(dirname(out), { recursive: true });

  const cleanup = () => {
    rmSync(work, { recursive: true, force: true });
  };

  try {
    if (source === "file") {
      const sourceFile = join(work, "source");
      const genStatus = runNbb(["gen", sourceFile, x]);
      if (genStatus !== 0) return genStatus;
      x = sourceFile;
    }

    for (let i = 0; i < runs; i++) {
      const freeGiB = getFreeGiB(".");
      if (!(freeGiB > 50)) {
        console.error(`stopped: ${freeGiB} GiB free`);
        return 3;
      }

      const storeDir = join(work, "store");
      const stateFile = join(work, "state.json");
      const sealArgs = ["seal", kind, storeDir, stateFile, source, x];
      if (y !== undefined) sealArgs.push(y);
      const sealStatus = runNbb(sealArgs, out);
      if (sealStatus !== 0) return sealStatus;

      if (!existsSync(stateFile)) {
        return 0; // refused by an admission bound
      }

      const readStatus = runNbb(["read", kind, storeDir, stateFile], out);
      if (readStatus !== 0) return readStatus;

      rmSync(storeDir, { recursive: true, force: true });
      rmSync(stateFile, { force: true });
    }
    return 0;
  } finally {
    cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
