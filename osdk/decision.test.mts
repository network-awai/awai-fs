import assert from "node:assert/strict";
import test from "node:test";
import { CONFIRMATION, decide, type DecisionInput } from "./decision.mts";
import { replayPerfLedger } from "./perf-control.mts";

const basic: DecisionInput = { kind: "code-change", userData: "untouched", reversible: "yes", tests: "pass", olderProgramsRead: "yes", worse: "no" };

test("a basic change goes ahead without asking", () => assert.deepEqual(decide(basic), { rule: "basic", outcome: "proceed" }));

test("what is the owner's stays the owner's, however good the numbers", () => {
  for (const kind of CONFIRMATION.rules[0].when.kind) assert.equal(decide({ ...basic, kind }).outcome, "ask-owner", kind);
  for (const change of [{ userData: "touched" }, { reversible: "no" }, { olderProgramsRead: "no" }] as const) {
    assert.equal(decide({ ...basic, ...change }).outcome, "ask-owner");
    assert.equal(decide({ ...basic, ...change, tests: "fail" }).outcome, "ask-owner");
  }
});

test("a failed or unmeasured change is not adopted", () => {
  for (const change of [{ tests: "fail" }, { tests: "unknown" }, { worse: "yes" }, { worse: "unknown" }] as const) {
    assert.equal(decide({ ...basic, ...change }).outcome, "do-not-adopt");
  }
});

test("anything the table does not know goes to the owner", () => {
  assert.equal(decide({ ...basic, kind: "something-else" }).rule, "default");
  assert.equal(decide({ ...basic, tests: "PASS" } as unknown as DecisionInput).rule, "default");
  assert.equal(decide({ kind: "code-change" } as DecisionInput).rule, "default");
});

test("the ledger takes a decision only as the table makes it, with the run it rests on", () => {
  const run = { action: "record-bench-run", runId: "r", stageId: "F8", commitSha: "abcdef1", command: "b", resultPath: "r", measuredAt: "2026-12-11T00:00:00Z", metrics: [] };
  const line = { action: "decide", decisionId: "d", summary: "s", runId: "r", input: basic, rule: "basic", outcome: "proceed" };
  const replay = (...actions: unknown[]) => replayPerfLedger(actions.map((a) => JSON.stringify(a)).join("\n"));
  assert.equal(replay(run, line).decisions.get("d"), "proceed");
  assert.throws(() => replay(line), /PERF_UNKNOWN_RUN/);
  assert.throws(() => replay(run, line, line), /PERF_DUPLICATE_DECISION/);
  assert.throws(() => replay(run, { ...line, input: { ...basic, kind: "signing" } }), /PERF_NOT_THE_TABLES_DECISION/);
  assert.throws(() => replay(run, { ...line, rule: "worse" }), /PERF_NOT_THE_TABLES_DECISION/);
});

test("the agent's judgement settles what is not the owner's", () => {
  const choice: DecisionInput = { ...basic, kind: "design-choice" };
  assert.equal(decide(choice).outcome, "ask-owner");
  assert.equal(decide({ ...choice, agent: "adopt" }).outcome, "proceed");
  assert.equal(decide({ ...choice, agent: "adopt", tests: "unknown" }).outcome, "do-not-adopt");
  assert.equal(decide({ ...basic, olderProgramsRead: "no", agent: "reject" }).outcome, "do-not-adopt");
  for (const change of [{ kind: "signing" }, { userData: "touched" }, { reversible: "no" }, { olderProgramsRead: "no" }, { kind: "something-else" }] as const) {
    assert.equal(decide({ ...choice, ...change, agent: "adopt" }).outcome, "ask-owner");
  }
  for (const kind of CONFIRMATION.rules[0].when.kind) assert.equal(decide({ ...basic, kind, agent: "reject" }).outcome, "ask-owner", kind);
});

test("the ledger wants the agent's reason", () => {
  const run = { action: "record-bench-run", runId: "r", stageId: "F8", commitSha: "abcdef1", command: "b", resultPath: "r", measuredAt: "2026-12-11T00:00:00Z", metrics: [] };
  const line = { action: "decide", decisionId: "d", summary: "s", runId: "r", input: { ...basic, agent: "reject" }, rule: "agent-turns-down", outcome: "do-not-adopt" };
  const replay = (...actions: unknown[]) => replayPerfLedger(actions.map((a) => JSON.stringify(a)).join("\n"));
  assert.throws(() => replay(run, line), /PERF_REASON_REQUIRED/);
  assert.equal(replay(run, { ...line, reason: "why" }).decisions.get("d"), "do-not-adopt");
});
