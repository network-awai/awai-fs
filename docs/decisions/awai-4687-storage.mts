// Storage decisions of AWAI-4687, as inputs of `evaluateDesignDecision` in
// com-junkawasaki/west-manifest docs/process-cycle/ontology/design-decision-policy.mts.
// The weights come from that policy. Totals and reasons: awai-4687-storage.md.
const features = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false };
const criteria = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;
type Row = readonly [id: string, title: string, scores: readonly [number, number, number, number, number, number], evidence: string];
const decision = (issue: string, name: string, question: string, rows: readonly Row[]) => ({
  decisionId: `${issue.toLowerCase()}.${name}`, question, scope: `codex:${issue}`, criteriaSetId: "design-default@2026-12-18.2",
  options: rows.map(([id, title]) => ({ id, title, gate: { features } })),
  scores: rows.flatMap(([optionId, , scores, evidence]) => criteria.map((criterionId, i) => ({ optionId, criterionId, score: scores[i]!, evidence: [evidence] }))),
  hold: false, observedAt: "2026-12-24T21:50:00Z", secretsLogged: false, mutatesPort8788: false,
});

export const decisions = [
  decision("AWAI-4142", "wal-request-field", "What does a WAL group store so that a crashed request can be answered?", [
    ["bind-list-in-group", "A list of request digests in the group (candidates B and D)", [9, 8, 9, 8, 8, 8], "rust/disk-host/src/volume.rs and host/volume.mts write it; host/host.test.mts 4122 replays it after a crash"],
    ["raw-request-id", "The raw request id in the frame (candidate A)", [6, 6, 4, 6, 8, 8], "awai-disk-format.md §11.1: does not fit a group with several requests, and leaves an identifier on the medium"],
    ["per-operation", "The digest in every operation (candidate C)", [6, 6, 5, 7, 5, 7], "awai-disk-format.md §11.1: the same value is repeated for every operation"],
  ]),
  decision("AWAI-423", "worktree-storage", "Where do Git working trees live, and where does their safety copy live?", [
    ["local-with-sealed-copy", "On the local disk (APFS or the Awai FS mount), with pushed branches and sealed copies elsewhere", [9, 8, 8, 8, 7, 8], "docs/mount-v2.md: git status on 10,000 files 33.5 ms, APFS 38.6 ms; https://awai.network/research/worktree-storage/"],
    ["b2-mount", "On a B2 mount with a local cache (JuiceFS)", [4, 5, 3, 4, 2, 4], "AWAI-423: git status timeouts and AppleDouble damage in the restore check of 2026-11-08; it needs a Linux VM, an NFS and an SSH hop"],
    ["b2-behind-awai-fs", "On the Awai FS mount, reading missing blocks from B2", [5, 7, 7, 6, 4, 5], "never measured; working trees do not need it while the local disk holds them"],
  ]),
  decision("AWAI-541", "gpu-offload", "Do Awai FS scans run on a GPU?", [
    ["cpu-only", "No: the resident index answers on the CPU", [8, 9, 8, 9, 9, 8], "bench/RESULTS-20261210.md F5: searches among 100,000 files take p95 0.09 to 4.4 ms, against a target of 100 ms"],
    ["vulkan-proof", "Prove one scan on the GPU of gad", [4, 7, 4, 7, 4, 5], "copying to the GPU and checking the result again on the host cost time that a 4 ms query does not have"],
    ["keep-nixos-track", "Keep the plan for the NixOS GPU host", [1, 7, 1, 7, 3, 5], "that host was retired on 2026-11-19"],
  ]),
  decision("AWAI-2946", "codec-policy", "Which compression and metadata path does the product use?", [
    ["awai-graph-v1", "The one inside awai-graph-v1", [9, 8, 9, 8, 8, 8], "bench/RESULTS-20261210.md F2: one durable change among 100,000 files p50 22 to 35 ms, p95 26 to 46 ms; docs/storage-formats.md"],
    ["codec-policy-apex", "Connect codec_policy and metadata_delta of apex", [3, 7, 3, 6, 3, 6], "apex docs/codec-adaptive-20261115.md: a measuring prototype with no product caller"],
    ["both", "Keep both and choose per file", [2, 6, 1, 5, 1, 5], "two formats for one purpose"],
  ]),
  decision("AWAI-3394", "wnfs-speed", "Is the WNFS path made faster for large files?", [
    ["keep-for-sharing", "No: WNFS stays for sharing with other people; large own files use awai-graph-v1", [9, 9, 9, 9, 8, 8], "docs/decisions/awai-4119-app-storage.mts awai-4119.sealing; bench/RESULTS-20261225-10gib.md"],
    ["parallel-labels", "Yes: compute labels on several threads and make the forest build incremental", [5, 7, 6, 7, 4, 5], "bench/RESULTS-20261118.md: about six times faster labels with eight threads, but the HAMT build is then the limit"],
  ]),
  decision("AWAI-2821", "nixos-release-copy", "Are the 25 GB of NixOS-era AIUEOS releases copied from R2 to Yataverse?", [
    ["do-not-copy", "No: leave them where they are, unchanged, until the owner decides about deleting them", [8, 9, 8, 9, 9, 7], "awai-os archive/nixos/docs/awai-2821-release-r2-exit.md: the line is archived and Awai OS on Android never reads them"],
    ["copy-by-cid", "Yes: copy, check every CID and keep both", [3, 7, 5, 6, 3, 4], "25.5 GB of storage and transfer for files that no supported device installs"],
  ]),
  decision("KOTOBA-995", "second-checker-language", "In which language is the second checker of the R0 to R2 disk format written?", [
    ["mts", ".mts, run by Node without other packages", [8, 9, 9, 8, 8, 8], "owner decision 2026-12-16: until Kotoba is stable, new canonical sources are .mts"],
    ["cljc", ".cljc, as the issue said on 2026-12-03", [6, 8, 4, 8, 5, 7], "older than the owner decision"],
  ]),
] as const;
