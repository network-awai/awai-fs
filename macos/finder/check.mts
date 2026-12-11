#!/usr/bin/env node
// Checks the extension's code against a synthetic drive. Nothing is signed or registered.

import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface FinderCheckOptions {
  help: boolean;
  dryRun: boolean;
}

export function usage(): string {
  return [
    "Usage: node macos/finder/check.mts [--dry-run] [--help]",
    "",
    "Checks the Finder File Provider extension code against a synthetic drive.",
    "Nothing is signed or registered.",
    "",
    "Options:",
    "  --dry-run    Validate arguments and print check plan without running xcrun or GUI/TCC",
    "  -h, --help   Show this help text",
  ].join("\n");
}

export function parseFinderCheckArgs(argv: readonly string[]): FinderCheckOptions {
  let help = false;
  let dryRun = false;

  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return { help, dryRun };
}

export function buildFinderCheckPlan() {
  const repoRoot = resolve(import.meta.dirname, "../..");
  return {
    repoRoot,
    swiftCompile: [
      "xcrun",
      "swiftc",
      "-swift-version",
      "5",
      "-target",
      "arm64-apple-macos15.0",
      "-framework",
      "FileProvider",
      "-o",
      "<work>/checks",
      "macos/finder/Service.swift",
      "<work>/program/main.swift",
    ],
    syntheticFixtureCount: 1205,
    saveDrive: [process.execPath, "node_modules/nbb/cli.js", "-cp", "src:bench", "bench/graph.cljs", "save-dir", "<work>/drive", "<work>/source"],
    serviceStart: [process.execPath, "node_modules/nbb/cli.js", "-cp", "src", "macos/finder/service.cljs", "<work>/drive", "<work>/key", "<work>/state"],
    runChecks: ["<work>/checks", "<work>/state", "<work>/source"],
  };
}

function populateSyntheticSource(sourceDir: string): void {
  for (let i = 0; i < 1200; i++) {
    const subDir = i < 700 ? "flat" : join(`d${i % 5}`, "e");
    const dirPath = join(sourceDir, subDir);
    mkdirSync(dirPath, { recursive: true });
    writeFileSync(join(dirPath, `f${i}`), randomBytes(i % 700));
  }
  writeFileSync(join(sourceDir, "big.bin"), randomBytes(1_000_000));
  writeFileSync(join(sourceDir, "empty"), Buffer.alloc(0));
  writeFileSync(join(sourceDir, "日本語.txt"), "こんにちは", "utf8");
  writeFileSync(join(sourceDir, "d1.txt"), "beside d1", "utf8");
  writeFileSync(join(sourceDir, "a b?c&d"), "x", "utf8");
}

function runChecked(bin: string, args: readonly string[], cwd: string): void {
  const result = spawnSync(bin, args, { cwd, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status ?? 1}): ${bin} ${args.join(" ")}`);
  }
}

async function waitForNonEmptyFile(filePath: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (statSync(filePath).size > 0) return;
    } catch {
      // Wait until service writes state file
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for service state file: ${filePath}`);
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let opts: FinderCheckOptions;
  try {
    opts = parseFinderCheckArgs(argv);
  } catch (err) {
    console.error(`macos/finder/check.mts: ${(err as Error).message}`);
    console.error(usage());
    return 2;
  }

  if (opts.help) {
    console.log(usage());
    return 0;
  }

  const plan = buildFinderCheckPlan();
  if (opts.dryRun) {
    console.log(JSON.stringify({ dryRun: true, ...plan }, null, 2));
    return 0;
  }

  if (process.platform !== "darwin") {
    console.error("macos/finder/check.mts: macOS (darwin) is required unless --dry-run is set");
    return 1;
  }

  const work = mkdtempSync(join(tmpdir(), "awai-finder-check-"));
  let server: ReturnType<typeof spawn> | undefined;

  try {
    mkdirSync(join(work, "program"), { recursive: true });
    copyFileSync(
      join(plan.repoRoot, "macos", "finder", "checks.swift"),
      join(work, "program", "main.swift"),
    );

    runChecked(
      "xcrun",
      [
        "swiftc",
        "-swift-version",
        "5",
        "-target",
        "arm64-apple-macos15.0",
        "-framework",
        "FileProvider",
        "-o",
        join(work, "checks"),
        "macos/finder/Service.swift",
        join(work, "program", "main.swift"),
      ],
      plan.repoRoot,
    );

    const sourceDir = join(work, "source");
    populateSyntheticSource(sourceDir);

    runChecked(
      process.execPath,
      ["node_modules/nbb/cli.js", "-cp", "src:bench", "bench/graph.cljs", "save-dir", join(work, "drive"), sourceDir],
      plan.repoRoot,
    );

    const keyPath = join(work, "key");
    writeFileSync(keyPath, Buffer.alloc(32, 0x09), { mode: 0o600 });

    const statePath = join(work, "state");
    server = spawn(
      process.execPath,
      ["node_modules/nbb/cli.js", "-cp", "src", "macos/finder/service.cljs", join(work, "drive"), keyPath, statePath],
      { cwd: plan.repoRoot, stdio: "inherit" },
    );

    await waitForNonEmptyFile(statePath);
    runChecked(join(work, "checks"), [statePath, sourceDir], plan.repoRoot);
    return 0;
  } finally {
    if (server && !server.killed) {
      server.kill("SIGTERM");
    }
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main());
}
