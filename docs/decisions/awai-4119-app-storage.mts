// Design decisions of AWAI-4119, as inputs of `evaluateDesignDecision` in
// com-junkawasaki/west-manifest docs/process-cycle/ontology/design-decision-policy.mts.
// The weights come from that policy. Totals: docs/android-app-storage.md.
const features = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false };
const criteria = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;
type Row = readonly [id: string, title: string, scores: readonly [number, number, number, number, number, number], evidence: string];
const decision = (decisionId: string, question: string, rows: readonly Row[]) => ({
  decisionId, question, scope: "codex:AWAI-161", criteriaSetId: "design-default@2026-12-18.2",
  options: rows.map(([id, title]) => ({ id, title, gate: { features } })),
  scores: rows.flatMap(([optionId, , scores, evidence]) => criteria.map((criterionId, i) => ({ optionId, criterionId, score: scores[i]!, evidence: [evidence] }))),
  hold: false, observedAt: "2026-12-24T18:30:00Z", secretsLogged: false, mutatesPort8788: false,
});

export const decisions = [
  decision("awai-4119.first-app", "Which standard app keeps its data in Awai FS first?", [
    ["memo", "Memo", [9, 8, 8, 9, 8, 8], "network-awai/app-memo#15: one journal file behind one native read and one write command; only this device's own notes"],
    ["yotei", "Yotei", [8, 8, 8, 7, 6, 6], "network-awai/app-yotei: the same journal, plus reminders, imports and other apps that write events"],
    ["renrakusaki", "Renrakusaki", [6, 7, 8, 5, 5, 6], "network-awai/app-renrakusaki#21 is open in another lane; other people's personal data"],
  ]),
  decision("awai-4119.android-host", "Where does the storage host run on Awai OS?", [
    ["rust-core-in-drive-service", "Rust core in a bound service of the Drive app", [8, 7, 9, 8, 6, 7], "app-hozon tauri/docs/drive-host-ipc.md §2.5 and §3.4; the same volume bytes are checked against host/volume.mts"],
    ["java-in-drive-service", "Java in a bound service of the Drive app", [7, 7, 5, 8, 6, 5], "a second implementation that no other system could use"],
    ["library-in-each-app", "The host as a library in every app", [6, 6, 2, 5, 7, 7], "contradicts drive-host-ipc.md §1.1: one process owns the volume; no shared quota"],
  ]),
  decision("awai-4119.sealing", "How is an app's file sealed before it leaves the app?", [
    ["awai-graph-v1", "awai-graph-v1 objects", [8, 8, 9, 8, 8, 8], "docs/awai-graph-v1.md: one owner's own storage, objects up to 262,144 bytes under raw SHA-256 CIDs, as the host requires"],
    ["wnfs", "WNFS private tree", [5, 7, 8, 8, 3, 4], "README.md: only in .cljc, RSA accumulator; bench/RESULTS-20261211.md: 7.95 s against 0.29 s for 256 MiB"],
    ["new-format", "A new sealed journal format", [7, 6, 1, 8, 7, 7], "a second format for the same purpose"],
  ]),
];
