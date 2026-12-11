// Rules for the AwaiFS performance work (AWAI-4397). The ledger (perf-ledger.jsonl) is append-only: one action per
// line. Replaying it gives the current state, and any line that breaks a rule is refused.
import { readFileSync } from "node:fs";
import { decide, type DecisionInput, type Outcome } from "./decision.mts";

export interface Metric {
  readonly name: string;
  readonly value: number | "unknown";
  readonly unit: string;
  readonly samples: number;
}

interface Acceptance {
  readonly metric: string;
  readonly atLeast?: number;
  readonly atMost?: number;
}

export type PerfAction =
  | {
      readonly action: "record-bench-run";
      readonly runId: string;
      readonly stageId: string;
      readonly commitSha: string;
      readonly command: string;
      readonly resultPath: string;
      readonly measuredAt: string;
      readonly metrics: readonly Metric[];
    }
  | { readonly action: "set-bottleneck"; readonly stageId: string; readonly runId: string; readonly name: string }
  | { readonly action: "decide"; readonly decisionId: string; readonly summary: string; readonly runId: string; readonly input: DecisionInput; readonly rule: string; readonly outcome: Outcome; readonly reason?: string }
  | { readonly action: "open-blocker"; readonly blockerId: string; readonly stageId: string; readonly summary: string }
  | { readonly action: "resolve-blocker"; readonly blockerId: string; readonly decisionId: string; readonly summary: string }
  | {
      readonly action: "advance-stage";
      readonly stageId: string;
      readonly runId: string;
      readonly pullRequest: { readonly url: string; readonly mergeCommit: string; readonly mergedAt: string };
    };

type BenchRun = Extract<PerfAction, { action: "record-bench-run" }>;

// Numbers from the owner's plan of 2026-12-10. Stages without machine-checkable numbers yet cannot be accepted.
export const PERF_STAGES: Readonly<Record<string, { linearIssue: string; acceptance: readonly Acceptance[] }>> = {
  F0: { linearIssue: "AWAI-4395", acceptance: [{ metric: "file.seal.cv", atMost: 10 }, { metric: "file.read.cv", atMost: 10 }] },
  F1: { linearIssue: "AWAI-4396", acceptance: [{ metric: "file.seal.rate", atLeast: 20 }, { metric: "committed.lost", atMost: 0 }] },
  F2: { linearIssue: "AWAI-4398", acceptance: [{ metric: "update.p95", atMost: 50 }, { metric: "tree.files", atLeast: 100_000 }] },
  F3: { linearIssue: "AWAI-4399", acceptance: [{ metric: "resave.growth", atMost: 1 }] },
  F4: { linearIssue: "AWAI-4400", acceptance: [{ metric: "file.seal.rate", atLeast: 300 }, { metric: "file.read.rate", atLeast: 500 }] },
  F5: { linearIssue: "AWAI-4401", acceptance: [{ metric: "search.p95", atMost: 100 }, { metric: "index.rebuild", atMost: 60 }] },
  F6: { linearIssue: "AWAI-4402", acceptance: [{ metric: "git.overhead", atMost: 5 }, { metric: "build.overhead", atMost: 5 }] },
  F7: { linearIssue: "AWAI-4403", acceptance: [{ metric: "oracle.differences", atMost: 0 }, { metric: "file.seal.rate", atLeast: 617 }, { metric: "file.read.rate", atLeast: 978 }] },
  // Slower than no encrypted store at any step. Even so, it is not a claim to be the world's fastest.
  F8: { linearIssue: "AWAI-4404", acceptance: [{ metric: "stores.compared", atLeast: 5 }, { metric: "steps.slower", atMost: 0 }, { metric: "steps.compared", atLeast: 8 }] },
};

export interface PerfState {
  readonly runs: Map<string, BenchRun>;
  readonly bottlenecks: Map<string, { readonly runId: string; readonly name: string }>;
  readonly decisions: Map<string, Outcome>;
  readonly blockers: Map<string, { readonly stageId: string; readonly open: boolean }>;
  readonly accepted: Map<string, { readonly runId: string; readonly pullRequest: string }>;
}

function refuse(code: string, detail: string): never {
  throw new Error(`${code}: ${detail}`);
}

function stage(stageId: string) {
  return Object.hasOwn(PERF_STAGES, stageId) ? PERF_STAGES[stageId] : refuse("PERF_UNKNOWN_STAGE", stageId);
}

function runOf(state: PerfState, stageId: string, runId: string): BenchRun {
  const run = state.runs.get(runId);
  if (!run) refuse("PERF_UNKNOWN_RUN", runId);
  if (run.stageId !== stageId) refuse("PERF_RUN_OF_OTHER_STAGE", `${runId} belongs to ${run.stageId}`);
  return run;
}

export function applyPerfAction(state: PerfState, action: PerfAction): void {
  switch (action.action) {
    case "record-bench-run": {
      stage(action.stageId);
      if (state.runs.has(action.runId)) refuse("PERF_DUPLICATE_RUN", action.runId);
      if (!/^[0-9a-f]{7,40}$/.test(action.commitSha)) refuse("PERF_COMMIT_REQUIRED", action.runId);
      const names = new Set<string>();
      for (const metric of action.metrics) {
        if (names.has(metric.name)) refuse("PERF_DUPLICATE_METRIC", metric.name);
        names.add(metric.name);
        if (metric.value === "unknown" ? metric.samples !== 0 : !Number.isFinite(metric.value) || !(metric.samples > 0)) {
          refuse("PERF_UNMEASURED_VALUE", `${metric.name}: a number needs samples; an unmeasured value is "unknown"`);
        }
      }
      state.runs.set(action.runId, action);
      return;
    }
    case "set-bottleneck": {
      stage(action.stageId);
      const run = runOf(state, action.stageId, action.runId);
      const shares = run.metrics.filter((m) => m.name.startsWith("share.") && m.value !== "unknown");
      const largest = shares.sort((a, b) => Number(b.value) - Number(a.value))[0];
      if (largest?.name !== `share.${action.name}`) {
        refuse("PERF_NOT_THE_BOTTLENECK", `${action.name}; the largest share is ${largest?.name ?? "unknown"}`);
      }
      state.bottlenecks.set(action.stageId, { runId: action.runId, name: action.name });
      return;
    }
    case "decide": {
      if (state.decisions.has(action.decisionId)) refuse("PERF_DUPLICATE_DECISION", action.decisionId);
      if (!state.runs.has(action.runId)) refuse("PERF_UNKNOWN_RUN", action.runId);
      if (action.input.agent && !action.reason?.trim()) refuse("PERF_REASON_REQUIRED", action.decisionId);
      const { rule, outcome } = decide(action.input);
      if (rule !== action.rule || outcome !== action.outcome) refuse("PERF_NOT_THE_TABLES_DECISION", `${action.decisionId}; the table says ${outcome} (${rule})`);
      state.decisions.set(action.decisionId, outcome);
      return;
    }
    case "open-blocker": {
      stage(action.stageId);
      if (state.blockers.has(action.blockerId)) refuse("PERF_DUPLICATE_BLOCKER", action.blockerId);
      state.blockers.set(action.blockerId, { stageId: action.stageId, open: true });
      return;
    }
    case "resolve-blocker": {
      const blocker = state.blockers.get(action.blockerId);
      if (!blocker?.open) refuse("PERF_NO_OPEN_BLOCKER", action.blockerId);
      if (!action.decisionId) refuse("PERF_DECISION_REQUIRED", action.blockerId);
      state.blockers.set(action.blockerId, { ...blocker, open: false });
      return;
    }
    case "advance-stage": {
      const { acceptance } = stage(action.stageId);
      const run = runOf(state, action.stageId, action.runId);
      if (acceptance.length === 0) refuse("PERF_ACCEPTANCE_NOT_DEFINED", action.stageId);
      for (const { metric, atLeast, atMost } of acceptance) {
        const value = run.metrics.find((m) => m.name === metric)?.value ?? "unknown";
        if (value === "unknown" || (atLeast !== undefined && value < atLeast) || (atMost !== undefined && value > atMost)) {
          refuse("PERF_ACCEPTANCE_NOT_MET", `${action.stageId} ${metric} is ${value}`);
        }
      }
      const { url, mergeCommit, mergedAt } = action.pullRequest;
      if (
        !/^https:\/\/github\.com\/network-awai\/awai-fs\/pull\/\d+$/.test(url) ||
        !/^[0-9a-f]{40}$/.test(mergeCommit) ||
        Number.isNaN(Date.parse(mergedAt))
      ) {
        refuse("PERF_MERGED_PULL_REQUEST_REQUIRED", action.stageId);
      }
      for (const [id, blocker] of state.blockers) {
        if (blocker.open && blocker.stageId === action.stageId) refuse("PERF_STAGE_BLOCKED", id);
      }
      state.accepted.set(action.stageId, { runId: action.runId, pullRequest: url });
      return;
    }
    default:
      refuse("PERF_UNKNOWN_ACTION", JSON.stringify(action));
  }
}

export function replayPerfLedger(text: string): PerfState {
  const state: PerfState = { runs: new Map(), bottlenecks: new Map(), decisions: new Map(), blockers: new Map(), accepted: new Map() };
  for (const [index, line] of text.split("\n").entries()) {
    if (!line) continue;
    try {
      applyPerfAction(state, JSON.parse(line) as PerfAction);
    } catch (error) {
      throw new Error(`perf-ledger.jsonl:${index + 1}: ${(error as Error).message}`);
    }
  }
  return state;
}

if (import.meta.main) {
  const state = replayPerfLedger(readFileSync(new URL("./perf-ledger.jsonl", import.meta.url), "utf8"));
  for (const stageId of Object.keys(PERF_STAGES)) {
    const accepted = state.accepted.get(stageId);
    const bottleneck = state.bottlenecks.get(stageId);
    const blockers = [...state.blockers].filter(([, b]) => b.open && b.stageId === stageId).map(([id]) => id);
    console.log(
      [
        stageId,
        accepted ? `accepted (${accepted.pullRequest})` : "not accepted",
        bottleneck ? `bottleneck: ${bottleneck.name}` : "bottleneck: unknown",
        blockers.length ? `blocked: ${blockers.join(", ")}` : "",
      ].filter(Boolean).join(" · "),
    );
  }
}
