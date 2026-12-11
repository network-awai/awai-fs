import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

import { buildCompileCommand, parseCompileArgs } from "../bench/compile.mts";
import { parseParallelLabelsArgs } from "../bench/parallel-labels.mts";
import { parseProfileRunsArgs } from "../bench/profile-runs.mts";
import { buildE2eBigPlan, parseE2eBigArgs } from "../bench/results-20261118/e2e-big/run.mts";
import { buildE2eShaPlan, parseE2eShaArgs } from "../bench/results-20261118/e2e-sha/run.mts";
import { buildFinderPlan, parseFinderBuildArgs } from "../macos/finder/build.mts";
import { buildFinderCheckPlan, parseFinderCheckArgs } from "../macos/finder/check.mts";
import { buildNativeCommand, parseNativeBuildArgs } from "../native/build.mts";
import { evaluateHygiene, REQUIRED_FILES } from "../scripts/check-hygiene.mts";

const repoRoot = resolve(import.meta.dirname, "..");

function runScript(relPath: string, args: readonly string[], env?: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [join(repoRoot, relPath), ...args], {
    cwd: repoRoot,
    env: env ? { ...process.env, ...env } : process.env,
    encoding: "utf8",
  });
}

const ALL_MIGRATED_SCRIPTS = [
  "bench/compile.mts",
  "bench/parallel-labels.mts",
  "bench/profile-runs.mts",
  "bench/results-20261118/e2e-big/run.mts",
  "bench/results-20261118/e2e-sha/run.mts",
  "macos/finder/build.mts",
  "macos/finder/check.mts",
  "native/build.mts",
  "scripts/check-hygiene.mts",
] as const;

test("every migrated .mts script supports --help with exit code 0", () => {
  for (const script of ALL_MIGRATED_SCRIPTS) {
    const res = runScript(script, ["--help"]);
    assert.equal(res.status, 0, `${script} --help exited with ${res.status}: ${res.stderr}`);
    assert.match(res.stdout, /Usage:/, `${script} --help should print Usage:`);
  }
});

test("bench/compile.mts parses args and supports --dry-run", () => {
  const parsed = parseCompileArgs(["--dry-run", "--", "--debug"]);
  assert.equal(parsed.dryRun, true);
  assert.deepEqual(parsed.extraArgs, ["--debug"]);
  const cmd = buildCompileCommand(parsed.extraArgs);
  assert.equal(cmd.command, "clojure");
  assert.equal(cmd.args.at(-1), "--debug");

  const res = runScript("bench/compile.mts", ["--dry-run"]);
  assert.equal(res.status, 0, res.stderr);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.command, "clojure");
  assert.ok(payload.args.includes("graph"));
});

test("bench/parallel-labels.mts parses env/flags and runs --dry-run cleanly", () => {
  const parsed = parseParallelLabelsArgs(["--dry-run", "--workers", "1,2"], { LABELS: "64" });
  assert.equal(parsed.total, 64);
  assert.deepEqual(parsed.workerCounts, [1, 2]);
  assert.throws(() => parseParallelLabelsArgs(["--labels", "0"]), /Invalid label count/);

  const res = runScript("bench/parallel-labels.mts", ["--dry-run", "--labels", "16", "--workers", "1,2"]);
  assert.equal(res.status, 0, res.stderr);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.labels, 16);
  assert.deepEqual(payload.workerCounts, [1, 2]);
});

test("bench/profile-runs.mts validates positional args and supports --dry-run", () => {
  const fileOpts = parseProfileRunsArgs(["--dry-run", "disk", "5", "out.jsonl", "file", "1024"]);
  assert.equal(fileOpts.kind, "disk");
  assert.equal(fileOpts.runs, 5);
  assert.equal(fileOpts.source, "file");

  const smallOpts = parseProfileRunsArgs(["batch", "3", "out.jsonl", "small", "100", "4096"]);
  assert.equal(smallOpts.source, "small");
  assert.equal(smallOpts.y, "4096");

  assert.throws(() => parseProfileRunsArgs(["disk", "5", "out.jsonl", "small", "100"]), /requires <count> <bytes-each>/);
  assert.throws(() => parseProfileRunsArgs(["disk", "-1", "out.jsonl", "file", "1024"]), /Invalid runs count/);

  const res = runScript("bench/profile-runs.mts", ["--dry-run", "disk", "2", ".agent-output/test.jsonl", "file", "1024"]);
  assert.equal(res.status, 0, res.stderr);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.minFreeGiB, 51);
});

test("bench/results-20261118 e2e-big and e2e-sha runners support --dry-run", () => {
  const bigOpts = parseE2eBigArgs(["--dry-run", "--root", repoRoot, "--out-dir", "/tmp/e2e-big"]);
  const bigPlan = buildE2eBigPlan(bigOpts);
  assert.equal(bigPlan.length, 2);
  assert.deepEqual(
    bigPlan.map((s) => s.sizeGiB),
    [2, 4],
  );
  assert.equal(bigPlan[0].read.env.LAZY, "1");

  const bigRes = runScript("bench/results-20261118/e2e-big/run.mts", ["--dry-run"]);
  assert.equal(bigRes.status, 0, bigRes.stderr);
  assert.equal(JSON.parse(bigRes.stdout).dryRun, true);

  const shaOpts = parseE2eShaArgs(["--dry-run", "--root", repoRoot, "--out-dir", "/tmp/e2e-sha"]);
  const shaPlan = buildE2eShaPlan(shaOpts);
  assert.equal(shaPlan.seal.env.CID_HASH, "sha256");
  assert.equal(shaPlan.read.env.LAZY, "1");

  const shaRes = runScript("bench/results-20261118/e2e-sha/run.mts", ["--dry-run"]);
  assert.equal(shaRes.status, 0, shaRes.stderr);
  assert.equal(JSON.parse(shaRes.stdout).dryRun, true);
});

test("macos/finder/build.mts supports --dry-run (unsigned & signed) without invoking macOS GUI/Keychain/TCC", () => {
  const unsigned = buildFinderPlan(parseFinderBuildArgs(["--dry-run"]));
  assert.equal(unsigned.team, "UNSIGNED");
  assert.equal(unsigned.signed, false);
  assert.equal(unsigned.codesignCommands.length, 0);
  assert.equal(Object.keys(unsigned.plistFiles).length, 4);

  const signed = buildFinderPlan(parseFinderBuildArgs(["--dry-run", "Developer ID", "TEAM123"]));
  assert.equal(signed.team, "TEAM123");
  assert.equal(signed.signed, true);
  assert.equal(signed.codesignCommands.length, 3);
  assert.match(signed.plistFiles[".agent-output/finder/app.entitlements"], /TEAM123\.network\.awai\.fs\.finder/);

  const res = runScript("macos/finder/build.mts", ["--dry-run"]);
  assert.equal(res.status, 0, res.stderr);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.appPath, ".agent-output/finder/AwaiFSFinder.app");
  assert.equal(payload.signed, false);
});

test("macos/finder/check.mts supports --dry-run without invoking xcrun/GUI/TCC", () => {
  const opts = parseFinderCheckArgs(["--dry-run"]);
  assert.equal(opts.dryRun, true);
  assert.throws(() => parseFinderCheckArgs(["--bogus"]), /Unknown option/);

  const plan = buildFinderCheckPlan();
  assert.equal(plan.syntheticFixtureCount, 1205);

  const res = runScript("macos/finder/check.mts", ["--dry-run"]);
  assert.equal(res.status, 0, res.stderr);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.syntheticFixtureCount, 1205);
});

test("native/build.mts enforces AMU and OUT and supports --dry-run", () => {
  assert.throws(() => parseNativeBuildArgs([], {}), /AMU environment variable/);
  assert.throws(() => parseNativeBuildArgs([], { AMU: "/tmp/amu" }), /OUT environment variable/);

  const opts = parseNativeBuildArgs(["--dry-run"], { AMU: "/tmp/amu", OUT: "/tmp/awaifs" });
  const cmd = buildNativeCommand(opts);
  assert.equal(cmd.command, "/tmp/amu/bin/amu");
  assert.ok(cmd.args.includes("amu-program-metal"));
  assert.equal(cmd.args.at(-1), "/tmp/awaifs");

  const missing = runScript("native/build.mts", ["--dry-run"], { AMU: "", OUT: "" });
  assert.equal(missing.status, 2);

  const ok = runScript("native/build.mts", ["--dry-run"], { AMU: "/tmp/amu", OUT: "/tmp/awaifs" });
  assert.equal(ok.status, 0, ok.stderr);
  const payload = JSON.parse(ok.stdout);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.command, "/tmp/amu/bin/amu");
});

test("scripts/check-hygiene.mts passes on repository and catches forbidden files in synthetic dirs", () => {
  const res = runScript("scripts/check-hygiene.mts", ["--json"]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.ok, true);
  assert.deepEqual(report.forbiddenSh, []);
  assert.deepEqual(report.forbiddenMjs, []);
  assert.deepEqual(report.forbiddenLocks, []);
  assert.deepEqual(report.missingRequired, []);

  const scratch = mkdtempSync(join(tmpdir(), "awai-fs-hygiene-"));
  try {
    for (const rel of REQUIRED_FILES) {
      const full = join(scratch, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, "// placeholder\n", "utf8");
    }
    assert.equal(evaluateHygiene(scratch).ok, true);

    writeFileSync(join(scratch, "legacy.sh"), "#!/bin/sh\n", "utf8");
    writeFileSync(join(scratch, "legacy.mjs"), "export {};\n", "utf8");
    writeFileSync(join(scratch, "package-lock.json"), "{}\n", "utf8");

    const bad = evaluateHygiene(scratch);
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.forbiddenSh, ["legacy.sh"]);
    assert.deepEqual(bad.forbiddenMjs, ["legacy.mjs"]);
    assert.deepEqual(bad.forbiddenLocks, ["package-lock.json"]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
