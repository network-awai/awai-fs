#!/usr/bin/env node
// Builds .agent-output/compiled/graph.cjs. Needs the clojure CLI (JVM), and libraries installed flat:
// pnpm install --ignore-scripts --lockfile=false --node-linker=hoisted

import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export interface CompileOptions {
  help: boolean;
  dryRun: boolean;
  extraArgs: string[];
}

export const CLOJURE_SDEPS =
  '{:paths ["src" "bench"] :deps {thheller/shadow-cljs {:mvn/version "3.5.13"}}}';

export function usage(): string {
  return [
    "Usage: node bench/compile.mts [--dry-run] [--help] [-- <extra-shadow-cljs-args>]",
    "",
    "Builds .agent-output/compiled/graph.cjs via clojure + shadow-cljs.",
    "",
    "Options:",
    "  --dry-run    Print the planned clojure command without executing it",
    "  -h, --help   Show this help text",
  ].join("\n");
}

export function parseCompileArgs(argv: readonly string[]): CompileOptions {
  let help = false;
  let dryRun = false;
  const extraArgs: string[] = [];
  let passthrough = false;

  for (const arg of argv) {
    if (passthrough) {
      extraArgs.push(arg);
      continue;
    }
    if (arg === "--") {
      passthrough = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    extraArgs.push(arg);
  }

  return { help, dryRun, extraArgs };
}

export function buildCompileCommand(extraArgs: readonly string[] = []): {
  command: string;
  args: string[];
} {
  return {
    command: "clojure",
    args: [
      "-Sdeps",
      CLOJURE_SDEPS,
      "-M",
      "-m",
      "shadow.cljs.devtools.cli",
      "release",
      "graph",
      ...extraArgs,
    ],
  };
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const opts = parseCompileArgs(argv);
  if (opts.help) {
    console.log(usage());
    return 0;
  }

  const plan = buildCompileCommand(opts.extraArgs);
  if (opts.dryRun) {
    console.log(JSON.stringify({ dryRun: true, ...plan }, null, 2));
    return 0;
  }

  const result = spawnSync(plan.command, plan.args, { stdio: "inherit" });
  if (result.error) {
    console.error(`bench/compile.mts: failed to spawn ${plan.command}: ${result.error.message}`);
    return 127;
  }
  return result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
