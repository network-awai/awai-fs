// Decision about the weakest passphrase derivation of a Portable-USB keyslot (AWAI-4124), as an input of
// `evaluateDesignDecision` in com-junkawasaki/west-manifest docs/process-cycle/ontology/design-decision-policy.mts.
// The weights come from that policy. Provisional: the outside review of the cryptography decides at the end.
const features = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false };
const criteria = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;
type Row = readonly [id: string, title: string, scores: readonly [number, number, number, number, number, number], evidence: string];
const rows: readonly Row[] = [
  ["rfc9106-second", "Argon2id with 64 MiB, 3 passes, 4 lanes (RFC 9106 §4, second choice)", [8, 8, 8, 8, 8, 8], "RFC 9106 §4 names it for devices with little memory; the container has to open on phones and in WASM"],
  ["rfc9106-first", "Argon2id with 2 GiB, 1 pass, 4 lanes (RFC 9106 §4, first choice)", [3, 5, 8, 9, 4, 3], "a phone app does not get 2 GiB, so the medium would not open there"],
  ["owasp-minimum", "Argon2id with 19 MiB, 2 passes, 1 lane", [8, 4, 5, 4, 8, 9], "meant for a server that answers many logins; a lost medium is attacked offline"],
];
export const decisions = [{
  decisionId: "awai-4124.portable-kdf-floor", question: "Below which Argon2id parameters does a reader refuse a keyslot?", scope: "codex:AWAI-4124", criteriaSetId: "design-default@2026-12-18.2",
  options: rows.map(([id, title]) => ({ id, title, gate: { features } })),
  scores: rows.flatMap(([optionId, , scores, evidence]) => criteria.map((criterionId, i) => ({ optionId, criterionId, score: scores[i]!, evidence: [evidence] }))),
  hold: false, observedAt: "2026-12-25T00:00:00Z", secretsLogged: false, mutatesPort8788: false,
}] as const;
