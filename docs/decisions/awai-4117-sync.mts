// Decisions about the sync (AWAI-4117, AWAI-4130), as inputs of `evaluateDesignDecision` in
// com-junkawasaki/west-manifest docs/process-cycle/ontology/design-decision-policy.mts.
// The weights come from that policy. Totals: ../account-sync.md.
const features = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false };
const criteria = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;
type Row = readonly [id: string, title: string, scores: readonly [number, number, number, number, number, number], evidence: string];
const decision = (name: string, question: string, rows: readonly Row[]) => ({
  decisionId: `awai-4117.${name}`, question, scope: "codex:AWAI-4117", criteriaSetId: "design-default@2026-12-18.2",
  options: rows.map(([id, title]) => ({ id, title, gate: { features } })),
  scores: rows.flatMap(([optionId, , scores, evidence]) => criteria.map((criterionId, i) => ({ optionId, criterionId, score: scores[i]!, evidence: [evidence] }))),
  hold: false, observedAt: "2026-12-25T00:00:00Z", secretsLogged: false, mutatesPort8788: false,
});

export const decisions = [
  decision("account-identity", "Which key signs an account's commits until the Awai passkey account can do it?", [
    ["account-key", "One random account key per person, shown once as text and typed in on the next device", [9, 7, 7, 8, 8, 8], "rust/sync/tests/sync.rs: a_lost_device_comes_back_with_the_account_and_the_recovery_key"],
    ["from-recovery-key", "A key derived from the recovery key of one app", [6, 4, 5, 3, 7, 8], "every app has its own recovery key, so either each app has an account or one app's key opens the list of all"],
    ["atproto-service-token", "A bearer token of the ATProto session, checked by the Worker", [3, 7, 7, 6, 3, 5], "docs/volume-commits.md of app-itonami-yataverse: the volume name is the digest of an Ed25519 key; a token cannot sign the chain"],
    ["wait-for-passkey", "No sync until the passkey account exists", [0, 9, 8, 9, 9, 5], "leaves a lost device without a way back except a file the person has moved"],
  ]),
  decision("volume-per-account", "How many commit chains does one account have?", [
    ["one-per-account", "One chain; the sealed manifest lists the apps", [9, 7, 8, 8, 8, 8], "the limit is counted in the same commit; the server cannot tell apps apart"],
    ["one-per-app", "One chain for each app", [6, 7, 7, 5, 5, 6], "the server sees how many apps there are and when each is used, and the limit needs a second counter"],
  ]),
] as const;
