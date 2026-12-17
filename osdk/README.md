<!-- Auto-generated from osdk/ontology.mts + osdk/ontology.oac.kotoba. Do not hand-edit. -->
# network-awai/awai-fs — Palantir OSDK & Kotoba OaC

- **Ontology RID**: `ri.ontology.main.ontology.network-awai-awai-fs-v1`
- **Display Name**: Awai WNFS Forest Ontology
- **Verification State**: `hypothesis`
- **Canonical Interface**: `gov.DomainGovernedArtifact` (zero local interface duplication)
- **Canonical Parent Target**: `oac.SekaiShushuDomain`
- **Cross-Ontology Links (2)**: `awaiWnfsForestToRepositoryAnchor` -> `gov.RepositoryAnchor`, `awaiWnfsForestToCanonicalParent` -> `oac.SekaiShushuDomain`
- **Indexed Markdown Artifacts**: 11 (`osdk/docs-manifest.oac.kotoba`)

## Local ObjectTypes (6)
- `PrivateForestRoot` (PK: `rootObjectId`) — WNFS 0.3.0 private forest root commitment using 24-byte XChaCha nonces with SHA-256 default CID hash.
- `CiphertextPack` (PK: `packId`) — CARv1 ciphertext pack bounded to 10,000 blocks and 256 MiB total size.
- `CustodyEnvelope` (PK: `envelopeId`) — External Kotoba hybrid envelope wrapping WNFS root capability with explicit caller-supplied root and no implicit trust.
- `BenchmarkRun` (PK: `runId`) — A single benchmark execution capturing throughput, latency, and overhead metrics across seal, read, and graph operations.
- `HashOracle` (PK: `oracleId`) — A dated local interoperability oracle (Rust or CLJC) used to validate hash and CID computations without being a runtime dependency.
- `SourceLock` (PK: `lockId`) — Immutable record of pinned upstream dependencies and their revisions for reproducible builds.
