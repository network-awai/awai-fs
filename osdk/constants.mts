export const REPO_FULL_NAME = "network-awai/awai-fs" as const;
export const ONTOLOGY_RID = "ri.ontology.main.ontology.network-awai-awai-fs-v1" as const;
export const ONTOLOGY_NAMESPACE = "network.awai.awaiwnfsforest" as const;
export const ONTOLOGY_API_NAME = "networkAwaiAwaiFs" as const;
export const ONTOLOGY_DISPLAY_NAME = "Awai WNFS Forest Ontology" as const;
export const ONTOLOGY_SUMMARY = "Ontology for WNFS 0.3.0 private forest roots, CARv1 ciphertext packs, custody envelopes, and benchmark runs governing encrypted file-system custody in the Awai network." as const;
export const INTERFACE_API_NAME = "gov.DomainGovernedArtifact" as const;
export const CROSS_ONTOLOGY_MODE = true as const;
export const ONTOLOGY_VERIFICATION_STATE = "hypothesis" as const;
export const CANONICAL_PARENT_OBJECT = "oac.SekaiShushuDomain" as const;
export const CANONICAL_PARENT_INTERFACE = "gov.DomainGovernedArtifact" as const;
export const IMPORTED_ONTOLOGY_REFS = ["west-manifest.governance-core (gov.DomainGovernedArtifact, gov.RepositoryAnchor)","itonami.oac.keisan.shushu (oac.SekaiShushuDomain)"] as const;
export const CROSS_ONTOLOGY_LINKS = [
  {
    "apiName": "awaiWnfsForestToRepositoryAnchor",
    "fromObject": "PrivateForestRoot",
    "targetObject": "gov.RepositoryAnchor",
    "targetOntology": "west-manifest.governance-core",
    "foreignKey": "repositoryAnchorId"
  },
  {
    "apiName": "awaiWnfsForestToCanonicalParent",
    "fromObject": "PrivateForestRoot",
    "targetObject": "oac.SekaiShushuDomain",
    "targetOntology": "itonami.oac.keisan.shushu",
    "foreignKey": "canonicalTargetId"
  }
] as const;
export const MD_DOCS_INDEXED = 11 as const;
export const SDK_PACKAGE_NAME = "@itonami/awai-wnfs-forest-osdk/1" as const;
export const GREEN_CROSS_ADR = "ADR-2608130100" as const;
export const CREDENTIAL_CARDS_ADR = "ADR-0093" as const;
export const RESERVED_YATAVERSE_PORT = 8788 as const;

export const EXECUTION_MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const GOVERNANCE_STATUSES = ["admitted", "passed", "recorded", "blocked"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

export const OBJECT_TYPE_PRIMARY_KEYS = {
  "PrivateForestRoot": "rootObjectId",
  "CiphertextPack": "packId",
  "CustodyEnvelope": "envelopeId",
  "BenchmarkRun": "runId",
  "HashOracle": "oracleId",
  "SourceLock": "lockId"
} as const;
export const ACTION_BINDINGS = {
  "seal-forest-root": {
    "objectType": "PrivateForestRoot",
    "primaryKey": "rootObjectId"
  },
  "verify-ciphertext-pack": {
    "objectType": "CiphertextPack",
    "primaryKey": "packId"
  },
  "wrap-custody-envelope": {
    "objectType": "CustodyEnvelope",
    "primaryKey": "envelopeId"
  },
  "record-benchmark-run": {
    "objectType": "BenchmarkRun",
    "primaryKey": "runId"
  },
  "pin-source-lock": {
    "objectType": "SourceLock",
    "primaryKey": "lockId"
  },
  "validate-hash-oracle": {
    "objectType": "HashOracle",
    "primaryKey": "oracleId"
  }
} as const;
export type ActionApiName = keyof typeof ACTION_BINDINGS;
