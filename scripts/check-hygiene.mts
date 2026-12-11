#!/usr/bin/env node
// Repository hygiene verifier for network-awai/awai-fs:
// - 0 tracked .sh files
// - 0 tracked .mjs files
// - 0 tracked package-lock.json / yarn.lock files
// - root & osdk/ pnpm-lock.yaml present
// - osdk/ontology.mts present
// - all 8 migrated .mts scripts present

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const REQUIRED_FILES = [
  "pnpm-lock.yaml",
  "osdk/pnpm-lock.yaml",
  "osdk/ontology.mts",
  "bench/compile.mts",
  "bench/parallel-labels.mts",
  "bench/profile-runs.mts",
  "bench/results-20261118/e2e-big/run.mts",
  "bench/results-20261118/e2e-sha/run.mts",
  "macos/finder/build.mts",
  "macos/finder/check.mts",
  "native/build.mts",
] as const;

export interface HygieneOptions {
  help: boolean;
  json: boolean;
  root: string;
}

export interface HygieneReport {
  ok: boolean;
  root: string;
  source: "git" | "fs";
  trackedCount: number;
  forbiddenSh: string[];
  forbiddenMjs: string[];
  forbiddenLocks: string[];
  missingRequired: string[];
}

export function usage(): string {
  return [
    "Usage: node scripts/check-hygiene.mts [--root <dir>] [--json] [--help]",
    "",
    "Verifies zero .sh, zero .mjs, zero package-lock.json/yarn.lock, pnpm-lock.yaml",
    "presence, osdk/ontology.mts presence, and all 8 migrated .mts scripts.",
  ].join("\n");
}

export function parseHygieneArgs(argv: readonly string[]): HygieneOptions {
  let help = false;
  let json = false;
  let root = resolve(import.meta.dirname, "..");

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--root") {
      const next = argv[++i];
      if (!next) throw new Error("--root requires a directory path");
      root = resolve(next);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return { help, json, root };
}

const SKIP_DIRS = new Set([".git", "node_modules", ".agent-output", ".shadow-cljs", "target"]);

function walkFiles(root: string, relDir = ""): string[] {
  const dir = relDir ? join(root, relDir) : root;
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      results.push(...walkFiles(root, relDir ? `${relDir}/${entry.name}` : entry.name));
    } else if (entry.isFile()) {
      results.push(relDir ? `${relDir}/${entry.name}` : entry.name);
    }
  }
  return results.sort();
}

function listTrackedFiles(root: string): { source: "git" | "fs"; files: string[] } {
  if (existsSync(join(root, ".git"))) {
    const out = execFileSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    const files = out
      .split("\0")
      .filter((p) => p.length > 0)
      .sort();
    return { source: "git", files };
  }
  return { source: "fs", files: walkFiles(root) };
}

export function evaluateHygiene(root: string): HygieneReport {
  const { source, files } = listTrackedFiles(root);
  const forbiddenSh = files.filter((f) => f.endsWith(".sh"));
  const forbiddenMjs = files.filter((f) => f.endsWith(".mjs"));
  const forbiddenLocks = files.filter((f) => {
    const base = basename(f);
    return base === "package-lock.json" || base === "yarn.lock";
  });
  const missingRequired = REQUIRED_FILES.filter((rel) => !existsSync(join(root, rel)));

  const ok =
    forbiddenSh.length === 0 &&
    forbiddenMjs.length === 0 &&
    forbiddenLocks.length === 0 &&
    missingRequired.length === 0;

  return {
    ok,
    root,
    source,
    trackedCount: files.length,
    forbiddenSh,
    forbiddenMjs,
    forbiddenLocks,
    missingRequired,
  };
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let opts: HygieneOptions;
  try {
    opts = parseHygieneArgs(argv);
  } catch (err) {
    console.error(`scripts/check-hygiene.mts: ${(err as Error).message}`);
    console.error(usage());
    return 2;
  }

  if (opts.help) {
    console.log(usage());
    return 0;
  }

  const report = evaluateHygiene(opts.root);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.ok) {
    console.log(
      `hygiene OK (${report.source}, ${report.trackedCount} files): 0 .sh, 0 .mjs, 0 npm/yarn locks, ${REQUIRED_FILES.length}/${REQUIRED_FILES.length} required files present`,
    );
  } else {
    console.error("hygiene FAILED:");
    if (report.forbiddenSh.length > 0) console.error(`  forbidden .sh: ${report.forbiddenSh.join(", ")}`);
    if (report.forbiddenMjs.length > 0) console.error(`  forbidden .mjs: ${report.forbiddenMjs.join(", ")}`);
    if (report.forbiddenLocks.length > 0) console.error(`  forbidden lockfiles: ${report.forbiddenLocks.join(", ")}`);
    if (report.missingRequired.length > 0) console.error(`  missing required: ${report.missingRequired.join(", ")}`);
  }

  return report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
