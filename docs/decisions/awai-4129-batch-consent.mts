// The size of one approval for a batch of requests (AWAI-4129), as input of `evaluateDesignDecision`
// in com-junkawasaki/west-manifest docs/process-cycle/ontology/design-decision-policy.mts.
// The weights come from that policy. Totals and reasons: awai-4129-batch-consent.md.
const features = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false };
const criteria = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;
type Row = readonly [id: string, title: string, scores: readonly [number, number, number, number, number, number], evidence: string];
const rows: readonly Row[] = [
  ["one-save-16", "16 requests, 48 MiB, 5 minutes; at most 128, 1 GiB, 10 minutes", [9, 8, 8, 8, 8, 8], "rust/sync/tests/sync.rs: the largest save (32 MiB) takes 9 requests and 33,583,106 bytes; 7 are left for repeats"],
  ["proposal-8", "8 requests, 48 MiB, 5 minutes, as proposed on 2026-11-25", [3, 8, 9, 9, 8, 6], "the same test: 9 requests do not fit into 8, so the largest save always stops before its commit; app-hozon tauri/docs/bounded-batch-consent-proposal.md"],
  ["most-as-default", "128 requests, 1 GiB, 10 minutes as the default", [7, 5, 4, 2, 8, 6], "bounded-batch-consent-proposal.md: the most is never offered as the size to approve"],
  ["per-request", "No batch: every request is approved by itself", [1, 9, 2, 10, 5, 2], "scalable-sync-design.md §4.9: 1 GiB takes about 172 approvals; the owner chose the batch on 2026-11-25"],
];
export const decisions = [{
  decisionId: "awai-4129.batch-consent-bounds", question: "How many requests and bytes does one approval cover, and for how long?", scope: "codex:AWAI-4129", criteriaSetId: "design-default@2026-12-18.2",
  options: rows.map(([id, title]) => ({ id, title, gate: { features } })),
  scores: rows.flatMap(([optionId, , scores, evidence]) => criteria.map((criterionId, i) => ({ optionId, criterionId, score: scores[i]!, evidence: [evidence] }))),
  hold: false, observedAt: "2026-12-25T03:30:00Z", secretsLogged: false, mutatesPort8788: false,
}] as const;
