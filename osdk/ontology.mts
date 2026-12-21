import {
  type InterfaceType,
  type ObjectType,
  OntologyEntityTypeEnum,
  defineCreateObjectAction,
  defineLink,
  defineObject,
  importOntologyEntity,
  importSharedPropertyType,
} from "@osdk/maker";

const str = () => ({ type: "string" as const });
const int = () => ({ type: "integer" as const });
const dbl = () => ({ type: "double" as const });
const bool = () => ({ type: "boolean" as const });
const ts = () => ({ type: "timestamp" as const });

const oneOf = (values: readonly string[]) => ({
  type: "oneOf" as const,
  oneOf: values.map((value) => ({
    label: value,
    value: { type: "string" as const, string: value },
  })),
});

const reqStr = () => ({ customParameterType: "string" as const, required: true });
const reqInt = () => ({ customParameterType: "integer" as const, required: true });
const reqDbl = () => ({ customParameterType: "double" as const, required: true });
const reqBool = () => ({ customParameterType: "boolean" as const, required: true });
const reqTs = () => ({ customParameterType: "timestamp" as const, required: true });
const reqChoice = (values: readonly string[]) => ({
  customParameterType: "string" as const,
  required: true,
  allowedValues: oneOf(values),
});

// Canonical SharedPropertyTypes imported from com-junkawasaki/west-manifest governance-core (zero local duplication)
export const sptValidationDigest = importSharedPropertyType({
  apiName: "validationDigest",
  packageName: "gov",
  typeHint: "string",
});
export const sptExecutionMode = importSharedPropertyType({
  apiName: "executionMode",
  packageName: "gov",
  typeHint: "string",
});
export const sptEgressPermitted = importSharedPropertyType({
  apiName: "egressPermitted",
  packageName: "gov",
  typeHint: "boolean",
});
export const sptGovernanceStatus = importSharedPropertyType({
  apiName: "governanceStatus",
  packageName: "gov",
  typeHint: "string",
});

// Canonical InterfaceType imported from west-manifest.governance-core
export const extDomainGovernedArtifact = {
  __type: OntologyEntityTypeEnum.INTERFACE_TYPE,
  apiName: "gov.DomainGovernedArtifact",
  displayMetadata: {
    displayName: "DomainGovernedArtifact",
    description: "Canonical governed artifact interface imported from west-manifest governance-core.",
  },
  status: { type: "active" as const },
  extendsInterfaces: [],
  links: [],
  propertiesV2: {
    "gov.validationDigest": { required: true, sharedPropertyType: sptValidationDigest },
    "gov.executionMode": { required: true, sharedPropertyType: sptExecutionMode },
    "gov.egressPermitted": { required: true, sharedPropertyType: sptEgressPermitted },
    "gov.governanceStatus": { required: true, sharedPropertyType: sptGovernanceStatus },
  },
  propertiesV3: {
    "gov.validationDigest": { required: true, sharedPropertyType: sptValidationDigest },
    "gov.executionMode": { required: true, sharedPropertyType: sptExecutionMode },
    "gov.egressPermitted": { required: true, sharedPropertyType: sptEgressPermitted },
    "gov.governanceStatus": { required: true, sharedPropertyType: sptGovernanceStatus },
  },
} as const;
importOntologyEntity(extDomainGovernedArtifact as unknown as Parameters<typeof importOntologyEntity>[0]);

// Canonical parent ObjectTypes imported for cross-ontology defineLink
export const extRepositoryAnchor = {
  __type: OntologyEntityTypeEnum.OBJECT_TYPE,
  apiName: "gov.RepositoryAnchor",
  displayName: "Repository Anchor",
  pluralDisplayName: "Repository Anchors",
  primaryKeyPropertyApiName: "repoId",
  titlePropertyApiName: "repoId",
  properties: [
    { apiName: "repoId", type: "string", displayName: "Repository ID" },
    { apiName: "org", type: "string", displayName: "Owned Organization" },
    { apiName: "verificationState", type: "string", displayName: "Verification State" },
  ],
} as const;
importOntologyEntity(extRepositoryAnchor as unknown as Parameters<typeof importOntologyEntity>[0]);

export const extCanonicalParent = {
  __type: OntologyEntityTypeEnum.OBJECT_TYPE,
  apiName: "oac.SekaiShushuDomain",
  displayName: "Sekai Shushu Domain",
  pluralDisplayName: "Sekai Shushu Domains",
  primaryKeyPropertyApiName: "domainId",
  titlePropertyApiName: "domainId",
  properties: [
    { apiName: "domainId", type: "string", displayName: "Canonical Parent ID" },
    { apiName: "canonicalCode", type: "string", displayName: "Canonical Code" },
  ],
} as const;
importOntologyEntity(extCanonicalParent as unknown as Parameters<typeof importOntologyEntity>[0]);

const interfaceMapping = [
  {
    implements: extDomainGovernedArtifact as unknown as InterfaceType,
    propertyMapping: [
      { interfaceProperty: "gov.validationDigest", mapsTo: "validationDigest" },
      { interfaceProperty: "gov.executionMode", mapsTo: "executionMode" },
      { interfaceProperty: "gov.egressPermitted", mapsTo: "egressPermitted" },
      { interfaceProperty: "gov.governanceStatus", mapsTo: "governanceStatus" },
    ],
  },
];

export const objPrivateForestRoot = defineObject({
  apiName: "PrivateForestRoot",
  displayName: "Private Forest Root",
  pluralDisplayName: "Private Forest Roots",
  description: "WNFS 0.3.0 private forest root commitment using 24-byte XChaCha nonces with SHA-256 default CID hash.",
  primaryKeyPropertyApiName: "rootObjectId",
  titlePropertyApiName: "rootObjectId",
  implementsInterfaces: interfaceMapping,
  properties: {
    rootObjectId: str(),
    ownerDid: str(),
    wnfsSpecVersion: str(),
    cidHash: str(),
    rootCid: str(),
    nonceBytes: int(),
    blockCount: int(),
    lockId: str(),
    repositoryAnchorId: str(),
    canonicalTargetId: str(),
    ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(),
    updatedAt: ts(),
  },
});

export const objCiphertextPack = defineObject({
  apiName: "CiphertextPack",
  displayName: "Ciphertext Pack",
  pluralDisplayName: "Ciphertext Packs",
  description: "CARv1 ciphertext pack bounded to 10,000 blocks and 256 MiB total size.",
  primaryKeyPropertyApiName: "packId",
  titlePropertyApiName: "packId",
  implementsInterfaces: interfaceMapping,
  properties: {
    packId: str(),
    rootObjectId: str(),
    carVersion: str(),
    cidHash: str(),
    blockCount: int(),
    byteLength: int(),
    maxBlockPlaintextBytes: int(),
    runId: str(),
    repositoryAnchorId: str(),
    canonicalTargetId: str(),
    ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(),
    updatedAt: ts(),
  },
});

export const objCustodyEnvelope = defineObject({
  apiName: "CustodyEnvelope",
  displayName: "Custody Envelope",
  pluralDisplayName: "Custody Envelopes",
  description: "External Kotoba hybrid envelope wrapping WNFS root capability with explicit caller-supplied root and no implicit trust.",
  primaryKeyPropertyApiName: "envelopeId",
  titlePropertyApiName: "envelopeId",
  implementsInterfaces: interfaceMapping,
  properties: {
    envelopeId: str(),
    rootObjectId: str(),
    kotobaEnvelopeVersion: str(),
    hybridMode: str(),
    callerSuppliedRoot: bool(),
    sealedAt: ts(),
    expiresAt: ts(),
    repositoryAnchorId: str(),
    canonicalTargetId: str(),
    ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(),
    updatedAt: ts(),
  },
});

export const objBenchmarkRun = defineObject({
  apiName: "BenchmarkRun",
  displayName: "Benchmark Run",
  pluralDisplayName: "Benchmark Runs",
  description: "A single benchmark execution capturing throughput, latency, and overhead metrics across seal, read, and graph operations.",
  primaryKeyPropertyApiName: "runId",
  titlePropertyApiName: "runId",
  implementsInterfaces: interfaceMapping,
  properties: {
    runId: str(),
    runDate: ts(),
    corpusSize: str(),
    sealDurationMs: dbl(),
    readDurationMs: dbl(),
    graphSearchMs: dbl(),
    graphUpdateMs: dbl(),
    repositoryAnchorId: str(),
    canonicalTargetId: str(),
    ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(),
    updatedAt: ts(),
  },
});

export const objHashOracle = defineObject({
  apiName: "HashOracle",
  displayName: "Hash Oracle",
  pluralDisplayName: "Hash Oracles",
  description: "A dated local interoperability oracle (Rust or CLJC) used to validate hash and CID computations without being a runtime dependency.",
  primaryKeyPropertyApiName: "oracleId",
  titlePropertyApiName: "oracleId",
  implementsInterfaces: interfaceMapping,
  properties: {
    oracleId: str(),
    oracleLanguage: str(),
    hashAlgorithm: str(),
    pinnedRevision: str(),
    isRuntimeDependency: bool(),
    lastValidatedAt: ts(),
    runId: str(),
    repositoryAnchorId: str(),
    canonicalTargetId: str(),
    ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(),
    updatedAt: ts(),
  },
});

export const objSourceLock = defineObject({
  apiName: "SourceLock",
  displayName: "Source Lock",
  pluralDisplayName: "Source Locks",
  description: "Immutable record of pinned upstream dependencies and their revisions for reproducible builds.",
  primaryKeyPropertyApiName: "lockId",
  titlePropertyApiName: "lockId",
  implementsInterfaces: interfaceMapping,
  properties: {
    lockId: str(),
    upstreamPackage: str(),
    upstreamVersion: str(),
    upstreamRevision: str(),
    privateNodeVersion: str(),
    lockedAt: ts(),
    repositoryAnchorId: str(),
    canonicalTargetId: str(),
    ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(),
    updatedAt: ts(),
  },
});

export const objWorktreeMount = defineObject({
  apiName: "WorktreeMount",
  displayName: "Worktree Mount",
  pluralDisplayName: "Worktree Mounts",
  description: "AWAI-4595 Mount v2 worktree mount record. RID primary key ri.ontology.awaifs.worktree-mount.<locator>.",
  primaryKeyPropertyApiName: "mountRid",
  titlePropertyApiName: "mountRid",
  implementsInterfaces: interfaceMapping,
  properties: {
    mountRid: str(), repoId: str(), branch: str(), transport: str(), mountPath: str(),
    l0Ref: str(), l1BaseCid: str(), l2DepCasCid: str(), l3DriveId: str(), l4ScratchPath: str(),
    deltaFormat: str(), hubSocket: str(), sharedSlabDigest: str(),
    tierPolicyId: str(), state: str(), unpushedCommits: int(), dirtyCount: int(), activeLeaseCount: int(),
    mountedAt: ts(), repositoryAnchorId: str(), canonicalTargetId: str(), ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(), updatedAt: ts(),
  },
});

export const objMountLayer = defineObject({
  apiName: "MountLayer",
  displayName: "Mount Layer",
  pluralDisplayName: "Mount Layers",
  description: "AWAI-4595 Mount v2 layer record for one mount slot.",
  primaryKeyPropertyApiName: "layerRid",
  titlePropertyApiName: "layerRid",
  implementsInterfaces: interfaceMapping,
  properties: {
    layerRid: str(), mountRid: str(), slot: str(), mode: str(), cid: str(), byteSize: int(),
    dedupRatio: dbl(), acSeconds: int(), repositoryAnchorId: str(), canonicalTargetId: str(),
    ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(), updatedAt: ts(),
  },
});

export const objMountTierPolicy = defineObject({
  apiName: "MountTierPolicy",
  displayName: "Mount Tier Policy",
  pluralDisplayName: "Mount Tier Policies",
  description: "AWAI-4595 split durability tier policy for mount paths.",
  primaryKeyPropertyApiName: "tierPolicyRid",
  titlePropertyApiName: "tierPolicyRid",
  implementsInterfaces: interfaceMapping,
  properties: {
    tierPolicyRid: str(), name: str(), durableGlobs: str(), ephemeralGlobs: str(), allowOutsideSymlink: bool(),
    repositoryAnchorId: str(), canonicalTargetId: str(), ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(), updatedAt: ts(),
  },
});

export const objMountBenchRun = defineObject({
  apiName: "MountBenchRun",
  displayName: "Mount Bench Run",
  pluralDisplayName: "Mount Bench Runs",
  description: "AWAI-4595 Mount v2 benchmark measurement. valueState keeps measured values separate from target or hypothesis values.",
  primaryKeyPropertyApiName: "benchRunRid",
  titlePropertyApiName: "benchRunRid",
  implementsInterfaces: interfaceMapping,
  properties: {
    benchRunRid: str(), mountRid: str(), hostPlane: str(), metric: str(), valueState: str(), value: dbl(),
    unit: str(), commitSha: str(), rawDigest: str(), repositoryAnchorId: str(), canonicalTargetId: str(),
    ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(), updatedAt: ts(),
  },
});

export const objMountDesignDecision = defineObject({
  apiName: "MountDesignDecision",
  displayName: "Mount Design Decision",
  pluralDisplayName: "Mount Design Decisions",
  description: "AWAI-4595 Mount v2 architecture design decision record.",
  primaryKeyPropertyApiName: "decisionRid",
  titlePropertyApiName: "decisionRid",
  implementsInterfaces: interfaceMapping,
  properties: {
    decisionRid: str(), decisionId: str(), criteriaSetId: str(), chosenOptionId: str(), scoreTotal: int(),
    inputsDigest: str(), requiresOwner: bool(), repositoryAnchorId: str(), canonicalTargetId: str(),
    ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(), updatedAt: ts(),
  },
});

export const linkWorktreeMountHasMountLayer = defineLink({
  apiName: "worktreeMountHasMountLayer",
  one: {
    object: objWorktreeMount,
    metadata: { apiName: "mountLayers", displayName: "mountLayers", pluralDisplayName: "mountLayers", visibility: "NORMAL" },
  },
  toMany: {
    object: objMountLayer,
    metadata: { apiName: "worktreeMount", displayName: "worktreeMount", pluralDisplayName: "worktreeMount", visibility: "NORMAL" },
  },
  manyForeignKeyProperty: "mountRid",
});

export const linkWorktreeMountGovernedByTierPolicy = defineLink({
  apiName: "worktreeMountGovernedByTierPolicy",
  one: {
    object: objMountTierPolicy,
    metadata: { apiName: "worktreeMounts", displayName: "worktreeMounts", pluralDisplayName: "worktreeMounts", visibility: "NORMAL" },
  },
  toMany: {
    object: objWorktreeMount,
    metadata: { apiName: "tierPolicy", displayName: "tierPolicy", pluralDisplayName: "tierPolicy", visibility: "NORMAL" },
  },
  manyForeignKeyProperty: "tierPolicyId",
});

export const linkWorktreeMountHasBenchRun = defineLink({
  apiName: "worktreeMountHasBenchRun",
  one: {
    object: objWorktreeMount,
    metadata: { apiName: "benchRuns", displayName: "benchRuns", pluralDisplayName: "benchRuns", visibility: "NORMAL" },
  },
  toMany: {
    object: objMountBenchRun,
    metadata: { apiName: "worktreeMount", displayName: "worktreeMount", pluralDisplayName: "worktreeMount", visibility: "NORMAL" },
  },
  manyForeignKeyProperty: "mountRid",
});

export const linkMountDesignDecisionForMount = defineLink({
  apiName: "mountDesignDecisionForMount",
  one: {
    object: objMountDesignDecision,
    metadata: { apiName: "worktreeMounts", displayName: "worktreeMounts", pluralDisplayName: "worktreeMounts", visibility: "NORMAL" },
  },
  toMany: {
    object: objWorktreeMount,
    metadata: { apiName: "designDecision", displayName: "designDecision", pluralDisplayName: "designDecision", visibility: "NORMAL" },
  },
  manyForeignKeyProperty: "tierPolicyId",
});

export const actionMountWorktree = defineCreateObjectAction({
  objectType: objWorktreeMount,
  apiName: "mount-worktree",
  displayName: "Mount Worktree",
  description: "Validate and mount an AWAI-4595 worktree mount record. Evaluated by osdk/mount-policy.mts before execution.",
  status: "active",
  parameterConfiguration: {
    mountRid: reqStr(), repoId: reqStr(), branch: reqStr(), transport: reqStr(), mountPath: reqStr(),
    tierPolicyId: reqStr(), egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(), governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const actionForkWorktreeMount = defineCreateObjectAction({
  objectType: objWorktreeMount,
  apiName: "fork-worktree-mount",
  displayName: "Fork Worktree Mount",
  description: "Validate and fork an AWAI-4595 worktree mount onto shared immutable layers with a new writable delta.",
  status: "active",
  parameterConfiguration: {
    mountRid: reqStr(), repoId: reqStr(), branch: reqStr(), transport: reqStr(), mountPath: reqStr(),
    tierPolicyId: reqStr(), egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(), governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const actionSnapshotWorktreeMount = defineCreateObjectAction({
  objectType: objMountLayer,
  apiName: "snapshot-worktree-mount",
  displayName: "Snapshot Worktree Mount",
  description: "Validate and snapshot an AWAI-4595 worktree mount after a durable Tier A sync receipt.",
  status: "active",
  parameterConfiguration: {
    layerRid: reqStr(), mountRid: reqStr(), slot: reqStr(), mode: reqStr(), cid: reqStr(),
    egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(), governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const actionUnmountWorktree = defineCreateObjectAction({
  objectType: objWorktreeMount,
  apiName: "unmount-worktree",
  displayName: "Unmount Worktree",
  description: "Validate an AWAI-4595 unmount with no dirty or leased state left behind.",
  status: "active",
  parameterConfiguration: {
    mountRid: reqStr(), mountPath: reqStr(), egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(), governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const actionReapWorktreeMount = defineCreateObjectAction({
  objectType: objWorktreeMount,
  apiName: "reap-worktree-mount",
  displayName: "Reap Worktree Mount",
  description: "Reap an AWAI-4595 mount only when unpushed commits, dirty files, and active leases are all zero.",
  status: "active",
  parameterConfiguration: {
    mountRid: reqStr(), mountPath: reqStr(), egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(), governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const linkForestRootHasCiphertextPack = defineLink({
  apiName: "forestRootHasCiphertextPack",
  one: {
    object: objPrivateForestRoot,
    metadata: {
      apiName: "ciphertextPacks",
      displayName: "ciphertextPacks",
      pluralDisplayName: "ciphertextPacks",
      visibility: "NORMAL",
    },
  },
  toMany: {
    object: objCiphertextPack,
    metadata: {
      apiName: "forestRoot",
      displayName: "forestRoot",
      pluralDisplayName: "forestRoot",
      visibility: "NORMAL",
    },
  },
  manyForeignKeyProperty: "rootObjectId",
});

export const linkForestRootWrappedByCustodyEnvelope = defineLink({
  apiName: "forestRootWrappedByCustodyEnvelope",
  one: {
    object: objPrivateForestRoot,
    metadata: {
      apiName: "custodyEnvelopes",
      displayName: "custodyEnvelopes",
      pluralDisplayName: "custodyEnvelopes",
      visibility: "NORMAL",
    },
  },
  toMany: {
    object: objCustodyEnvelope,
    metadata: {
      apiName: "wrappedForestRoot",
      displayName: "wrappedForestRoot",
      pluralDisplayName: "wrappedForestRoot",
      visibility: "NORMAL",
    },
  },
  manyForeignKeyProperty: "rootObjectId",
});

export const linkBenchmarkRunValidatedAgainstHashOracle = defineLink({
  apiName: "benchmarkRunValidatedAgainstHashOracle",
  one: {
    object: objBenchmarkRun,
    metadata: {
      apiName: "validatedHashOracles",
      displayName: "validatedHashOracles",
      pluralDisplayName: "validatedHashOracles",
      visibility: "NORMAL",
    },
  },
  toMany: {
    object: objHashOracle,
    metadata: {
      apiName: "benchmarkRun",
      displayName: "benchmarkRun",
      pluralDisplayName: "benchmarkRun",
      visibility: "NORMAL",
    },
  },
  manyForeignKeyProperty: "runId",
});

export const linkSourceLockGovernsForestRoot = defineLink({
  apiName: "sourceLockGovernsForestRoot",
  one: {
    object: objSourceLock,
    metadata: {
      apiName: "governedForestRoots",
      displayName: "governedForestRoots",
      pluralDisplayName: "governedForestRoots",
      visibility: "NORMAL",
    },
  },
  toMany: {
    object: objPrivateForestRoot,
    metadata: {
      apiName: "governingSourceLock",
      displayName: "governingSourceLock",
      pluralDisplayName: "governingSourceLock",
      visibility: "NORMAL",
    },
  },
  manyForeignKeyProperty: "lockId",
});

export const linkBenchmarkRunMeasuredOnCiphertextPack = defineLink({
  apiName: "benchmarkRunMeasuredOnCiphertextPack",
  one: {
    object: objBenchmarkRun,
    metadata: {
      apiName: "measuredPacks",
      displayName: "measuredPacks",
      pluralDisplayName: "measuredPacks",
      visibility: "NORMAL",
    },
  },
  toMany: {
    object: objCiphertextPack,
    metadata: {
      apiName: "measuringBenchmarkRun",
      displayName: "measuringBenchmarkRun",
      pluralDisplayName: "measuringBenchmarkRun",
      visibility: "NORMAL",
    },
  },
  manyForeignKeyProperty: "runId",
});

export const linkToRepositoryAnchor = defineLink({
  apiName: "awaiWnfsForestToRepositoryAnchor",
  one: {
    object: extRepositoryAnchor as unknown as ObjectType,
    metadata: {
      apiName: "awaiWnfsForestGovernedRecords",
      displayName: "awaiWnfsForestGovernedRecords",
      pluralDisplayName: "awaiWnfsForestGovernedRecords",
      visibility: "NORMAL",
    },
  },
  toMany: {
    object: objPrivateForestRoot,
    metadata: {
      apiName: "repositoryAnchor",
      displayName: "repositoryAnchor",
      pluralDisplayName: "repositoryAnchor",
      visibility: "NORMAL",
    },
  },
  manyForeignKeyProperty: "repositoryAnchorId",
});

export const linkToCanonicalParent = defineLink({
  apiName: "awaiWnfsForestToCanonicalParent",
  one: {
    object: extCanonicalParent as unknown as ObjectType,
    metadata: {
      apiName: "awaiWnfsForestDomainItems",
      displayName: "awaiWnfsForestDomainItems",
      pluralDisplayName: "awaiWnfsForestDomainItems",
      visibility: "NORMAL",
    },
  },
  toMany: {
    object: objPrivateForestRoot,
    metadata: {
      apiName: "canonicalDomain",
      displayName: "canonicalDomain",
      pluralDisplayName: "canonicalDomain",
      visibility: "NORMAL",
    },
  },
  manyForeignKeyProperty: "canonicalTargetId",
});

export const actionSealForestRoot = defineCreateObjectAction({
  objectType: objPrivateForestRoot,
  apiName: "seal-forest-root",
  displayName: "Seal Forest Root",
  description: "Seal a new private forest root commitment, computing the root CID and recording the sealedAt timestamp.",
  status: "active",
  parameterConfiguration: {
    rootObjectId: reqStr(),
    ownerDid: reqStr(),
    wnfsSpecVersion: reqStr(),
    cidHash: reqStr(),
    egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(),
    governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const actionVerifyCiphertextPack = defineCreateObjectAction({
  objectType: objCiphertextPack,
  apiName: "verify-ciphertext-pack",
  displayName: "Verify Ciphertext Pack",
  description: "Run integrity verification on a ciphertext pack against its recorded CID hash and block count.",
  status: "active",
  parameterConfiguration: {
    packId: reqStr(),
    rootObjectId: reqStr(),
    carVersion: reqStr(),
    cidHash: reqStr(),
    egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(),
    governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const actionWrapCustodyEnvelope = defineCreateObjectAction({
  objectType: objCustodyEnvelope,
  apiName: "wrap-custody-envelope",
  displayName: "Wrap Custody Envelope",
  description: "Create a Kotoba hybrid custody envelope wrapping an existing forest root with explicit caller-supplied root.",
  status: "active",
  parameterConfiguration: {
    envelopeId: reqStr(),
    rootObjectId: reqStr(),
    kotobaEnvelopeVersion: reqStr(),
    hybridMode: reqStr(),
    egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(),
    governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const actionRecordBenchmarkRun = defineCreateObjectAction({
  objectType: objBenchmarkRun,
  apiName: "record-benchmark-run",
  displayName: "Record Benchmark Run",
  description: "Record a new benchmark run with seal, read, and graph timing metrics from the bench harness.",
  status: "active",
  parameterConfiguration: {
    runId: reqStr(),
    runDate: reqTs(),
    corpusSize: reqStr(),
    sealDurationMs: reqDbl(),
    egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(),
    governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const actionPinSourceLock = defineCreateObjectAction({
  objectType: objSourceLock,
  apiName: "pin-source-lock",
  displayName: "Pin Source Lock",
  description: "Pin an upstream dependency revision in the source lock to prevent automatic version fallback.",
  status: "active",
  parameterConfiguration: {
    lockId: reqStr(),
    upstreamPackage: reqStr(),
    upstreamVersion: reqStr(),
    upstreamRevision: reqStr(),
    egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(),
    governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const actionValidateHashOracle = defineCreateObjectAction({
  objectType: objHashOracle,
  apiName: "validate-hash-oracle",
  displayName: "Validate Hash Oracle",
  description: "Re-run hash oracle validation against the synthetic corpus and update lastValidatedAt.",
  status: "active",
  parameterConfiguration: {
    oracleId: reqStr(),
    oracleLanguage: reqStr(),
    hashAlgorithm: reqStr(),
    pinnedRevision: reqStr(),
    egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(),
    governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const objTransportCapabilityProbe = defineObject({
  apiName: "TransportCapabilityProbe",
  displayName: "Transport Capability Probe",
  pluralDisplayName: "Transport Capability Probes",
  description: "AWAI-4595 M4 recorded host capability probe for FUSE3 and virtio-fs transport availability.",
  primaryKeyPropertyApiName: "probeRid",
  titlePropertyApiName: "probeRid",
  implementsInterfaces: interfaceMapping,
  properties: {
    probeRid: str(), kernelRelease: str(), kernelAtLeast69: bool(), devFuse: bool(), fusermount3: bool(),
    virtiofsd: bool(), crosvm: bool(), passthroughVerdict: str(), passthroughReason: str(),
    repositoryAnchorId: str(), canonicalTargetId: str(), ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(), updatedAt: ts(),
  },
});

export const objVirtioFsProjectionGrant = defineObject({
  apiName: "VirtioFsProjectionGrant",
  displayName: "VirtioFs Projection Grant",
  pluralDisplayName: "VirtioFs Projection Grants",
  description: "AWAI-4595 M4 fail-closed virtio-fs projection grant. Default Cuttlefish mounts remain empty unless a valid grant is active.",
  primaryKeyPropertyApiName: "grantRid",
  titlePropertyApiName: "grantRid",
  implementsInterfaces: interfaceMapping,
  properties: {
    grantRid: str(), mountRid: str(), org: str(), repoId: str(), mountPath: str(), hostPath: str(),
    mode: str(), ttlSeconds: int(), expiresAt: ts(), allowOutsideSymlink: bool(), socketPath: str(),
    tag: str(), state: str(), repositoryAnchorId: str(), canonicalTargetId: str(), ontologyVerificationState: str(),
    validationDigest: { type: "string" as const, sharedPropertyType: sptValidationDigest },
    executionMode: { type: "string" as const, sharedPropertyType: sptExecutionMode },
    egressPermitted: { type: "boolean" as const, sharedPropertyType: sptEgressPermitted },
    governanceStatus: { type: "string" as const, sharedPropertyType: sptGovernanceStatus },
    createdAt: ts(), updatedAt: ts(),
  },
});

export const linkWorktreeMountHasVirtioFsGrant = defineLink({
  apiName: "worktreeMountHasVirtioFsGrant",
  one: { object: objWorktreeMount, metadata: { apiName: "virtioFsGrants", displayName: "virtioFsGrants", pluralDisplayName: "virtioFsGrants", visibility: "NORMAL" } },
  toMany: { object: objVirtioFsProjectionGrant, metadata: { apiName: "worktreeMount", displayName: "worktreeMount", pluralDisplayName: "worktreeMount", visibility: "NORMAL" } },
  manyForeignKeyProperty: "mountRid",
});

export const actionProbeTransportCapabilities = defineCreateObjectAction({
  objectType: objTransportCapabilityProbe,
  apiName: "probe-transport-capabilities",
  displayName: "Probe Transport Capabilities",
  description: "Probe FUSE3 and virtio-fs transport capabilities on the host and record the honest passthrough verdict.",
  status: "active",
  parameterConfiguration: {
    probeRid: reqStr(), kernelRelease: reqStr(), egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(), governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const actionGrantVirtioFsProjection = defineCreateObjectAction({
  objectType: objVirtioFsProjectionGrant,
  apiName: "grant-virtiofs-projection",
  displayName: "Grant VirtioFs Projection",
  description: "Grant a fail-closed virtio-fs projection of one verified mounted worktree in ro or rw mode.",
  status: "active",
  parameterConfiguration: {
    grantRid: reqStr(), mountRid: reqStr(), org: reqStr(), repoId: reqStr(), mountPath: reqStr(), mode: reqStr(),
    ttlSeconds: reqInt(), egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(), governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});

export const actionRevokeVirtioFsProjection = defineCreateObjectAction({
  objectType: objVirtioFsProjectionGrant,
  apiName: "revoke-virtiofs-projection",
  displayName: "Revoke VirtioFs Projection",
  description: "Revoke an active virtio-fs projection grant and restore the default empty mount set.",
  status: "active",
  parameterConfiguration: {
    grantRid: reqStr(), mountRid: reqStr(), egressPermitted: reqBool(),
    executionMode: reqChoice(["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"]),
    validationDigest: reqStr(), governanceStatus: reqChoice(["admitted", "passed", "recorded", "blocked"]),
    createdAt: reqTs(),
  },
});
