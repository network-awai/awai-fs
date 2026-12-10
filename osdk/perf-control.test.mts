import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PERF_STAGES, replayPerfLedger, type Metric, type PerfAction } from "./perf-control.mts";

const metric = (name: string, value: number | "unknown"): Metric => ({ name, value, unit: "", samples: value === "unknown" ? 0 : 5 });
const run = (runId: string, stageId: string, metrics: Metric[]): PerfAction => ({
  action: "record-bench-run", runId, stageId, commitSha: "abcdef1", command: "bench", resultPath: "r.jsonl",
  measuredAt: "2026-12-10T00:00:00Z", metrics,
});
const pullRequest = { url: "https://github.com/network-awai/awai-fs/pull/9", mergeCommit: "a".repeat(40), mergedAt: "2026-12-10T00:00:00Z" };
const replay = (...actions: unknown[]) => replayPerfLedger(actions.map((a) => JSON.stringify(a)).join("\n"));
const good = run("r1", "F1", [metric("file.seal.rate", 25), metric("committed.lost", 0)]);
const advance = { action: "advance-stage", stageId: "F1", runId: "r1", pullRequest };

test("the checked-in ledger replays", () => {
  replayPerfLedger(readFileSync(new URL("./perf-ledger.jsonl", import.meta.url), "utf8"));
});

test("advance-stage needs a passing measurement of that stage and a merged pull request", () => {
  assert.equal(replay(good, advance).accepted.get("F1")?.runId, "r1");
  for (const [metrics, why] of [
    [[metric("file.seal.rate", 19.9), metric("committed.lost", 0)], "below the target"],
    [[metric("file.seal.rate", 25), metric("committed.lost", "unknown")], "unknown"],
    [[metric("file.seal.rate", 25)], "missing"],
  ] as const) {
    assert.throws(() => replay(run("r1", "F1", [...metrics]), advance), /PERF_ACCEPTANCE_NOT_MET/, why);
  }
  assert.throws(() => replay(advance), /PERF_UNKNOWN_RUN/);
  assert.throws(() => replay({ ...good, stageId: "F0" }, advance), /PERF_RUN_OF_OTHER_STAGE/);
  for (const bad of [{ url: "https://github.com/other/repo/pull/9" }, { mergeCommit: "" }, { mergedAt: "" }]) {
    assert.throws(() => replay(good, { ...advance, pullRequest: { ...pullRequest, ...bad } }), /PERF_MERGED_PULL_REQUEST_REQUIRED/);
  }
  assert.throws(() => replay(run("r", "F8", []), { ...advance, stageId: "F8", runId: "r" }), /PERF_ACCEPTANCE_NOT_DEFINED/);
  assert.throws(() => replay({ ...good, stageId: "toString" }), /PERF_UNKNOWN_STAGE/);
});

test("an open blocker stops a stage until a decision resolves it", () => {
  const open = { action: "open-blocker", blockerId: "b1", stageId: "F1", summary: "waiting" };
  const resolve = { action: "resolve-blocker", blockerId: "b1", decisionId: "d1", summary: "approved" };
  assert.throws(() => replay(good, open, advance), /PERF_STAGE_BLOCKED/);
  assert.throws(() => replay(open, { ...resolve, decisionId: "" }), /PERF_DECISION_REQUIRED/);
  assert.throws(() => replay(resolve), /PERF_NO_OPEN_BLOCKER/);
  assert(replay(good, open, resolve, advance).accepted.has("F1"));
});

test("an unmeasured value is unknown, never a number", () => {
  for (const bad of [{ value: 0, samples: 0 }, { value: null, samples: 5 }, { value: "unknown", samples: 5 }, { value: 1 }]) {
    assert.throws(() => replay(run("r", "F0", [{ name: "x", unit: "", ...bad } as unknown as Metric])), /PERF_UNMEASURED_VALUE/);
  }
  assert.throws(() => replay({ ...good, commitSha: "" }), /PERF_COMMIT_REQUIRED/);
});

test("only the step with the largest measured share can be the bottleneck", () => {
  const shares = run("r", "F0", [metric("share.fsync", 40), metric("share.label", 42), metric("share.hamt", "unknown")]);
  const set = (name: string) => ({ action: "set-bottleneck", stageId: "F0", runId: "r", name });
  assert.equal(replay(shares, set("label")).bottlenecks.get("F0")?.name, "label");
  for (const name of ["fsync", "hamt"]) assert.throws(() => replay(shares, set(name)), /PERF_NOT_THE_BOTTLENECK/);
});

test("stages match the Linear plan", () => {
  assert.deepEqual(Object.keys(PERF_STAGES), ["F0", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8"]);
});
