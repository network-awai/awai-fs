#!/usr/bin/env node
// Builds native/awaifs.kotoba. AMU is a checkout of kotoba-lang/amu; OUT is the program to make.

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface NativeBuildOptions {
  help: boolean;
  dryRun: boolean;
  amu: string;
  out: string;
}

export function usage(): string {
  return [
    "Usage: AMU=<kotoba-lang/amu checkout> OUT=<binary-path> node native/build.mts [--amu <dir>] [--out <path>] [--dry-run] [--help]",
    "",
    "Compiles native/awaifs.kotoba with Amu (--runtime-profile amu-program-metal).",
    "",
    "Options:",
    "  --amu <dir>   Override AMU environment variable",
    "  --out <path>  Override OUT environment variable",
    "  --dry-run     Validate AMU/OUT and print the compile command without running amu",
    "  -h, --help    Show this help text",
  ].join("\n");
}

export function parseNativeBuildArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): NativeBuildOptions {
  let help = false;
  let dryRun = false;
  let amu = env.AMU ?? "";
  let out = env.OUT ?? "";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--amu") {
      const next = argv[++i];
      if (!next) throw new Error("--amu requires a path");
      amu = next;
    } else if (arg === "--out") {
      const next = argv[++i];
      if (!next) throw new Error("--out requires a path");
      out = next;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!help) {
    if (!amu) throw new Error("AMU environment variable (or --amu) is required");
    if (!out) throw new Error("OUT environment variable (or --out) is required");
  }

  return { help, dryRun, amu, out };
}

export function buildNativeCommand(opts: Pick<NativeBuildOptions, "amu" | "out">) {
  return {
    command: join(opts.amu, "bin", "amu"),
    args: [
      "compile",
      join(import.meta.dirname, "awaifs.kotoba"),
      "--runtime-profile",
      "amu-program-metal",
      "-o",
      opts.out,
    ],
  };
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let opts: NativeBuildOptions;
  try {
    opts = parseNativeBuildArgs(argv);
  } catch (err) {
    console.error(`native/build.mts: ${(err as Error).message}`);
    console.error(usage());
    return 2;
  }

  if (opts.help) {
    console.log(usage());
    return 0;
  }

  const plan = buildNativeCommand(opts);
  if (opts.dryRun) {
    console.log(JSON.stringify({ dryRun: true, ...plan }, null, 2));
    return 0;
  }

  const result = spawnSync(plan.command, plan.args, { stdio: "inherit" });
  if (result.error) {
    console.error(`native/build.mts: failed to spawn ${plan.command}: ${result.error.message}`);
    return 127;
  }
  return result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
