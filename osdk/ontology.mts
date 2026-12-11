import { defineCreateObjectAction, defineLink, defineModifyObjectAction, defineObject } from "@osdk/maker";

const str = () => ({ type: "string" as const });
const int = () => ({ type: "integer" as const });
const long = () => ({ type: "long" as const });
const bool = () => ({ type: "boolean" as const });
const num = () => ({ type: "double" as const });
const ts = () => ({ type: "timestamp" as const });

export const privateForestRoot = defineObject({
  apiName: "PrivateForestRoot",
  displayName: "Private Forest Root",
  pluralDisplayName: "Private Forest Roots",
  description: "WNFS 0.3.0 private forest root commitment (24-byte XChaCha nonces only; SHA-256 default CID hash).",
  primaryKeyPropertyApiName: "rootObjectId",
  titlePropertyApiName: "rootCid",
  properties: {
    rootObjectId: str(),
    ownerDid: str(),
    wnfsSpecVersion: str(),
    cidHash: str(),
    rootCid: str(),
    nonceBytes: int(),
    blockCount: int(),
    sealedAt: ts(),
  },
});

export const ciphertextPack = defineObject({
  apiName: "CiphertextPack",
  displayName: "Ciphertext Pack",
  pluralDisplayName: "Ciphertext Packs",
  description: "CARv1 ciphertext pack bounded to 10,000 blocks and 256 MiB total size.",
  primaryKeyPropertyApiName: "packId",
  titlePropertyApiName: "carVersion",
  properties: {
    packId: str(),
    rootObjectId: str(),
    carVersion: str(),
    cidHash: str(),
    blockCount: int(),
    byteLength: int(),
    maxBlockPlaintextBytes: int(),
    verified: bool(),
    recordedAt: ts(),
  },
});

export const custodyEnvelope = defineObject({
  apiName: "CustodyEnvelope",
  displayName: "Custody Envelope",
  pluralDisplayName: "Custody Envelopes",
  description: "External Kotoba hybrid envelope wrapping WNFS root capability with explicit caller-supplied root and no implicit rollback.",
  primaryKeyPropertyApiName: "envelopeId",
  titlePropertyApiName: "envelopeFormat",
  properties: {
    envelopeId: str(),
    rootObjectId: str(),
    ownerDid: str(),
    envelopeFormat: str(),
    implicitRollbackAllowed: bool(),
    callerSuppliedRoot: bool(),
    sealedAt: ts(),
  },
});

export const rootCiphertextPacks = defineLink({
  apiName: "root-ciphertext-packs",
  one: { object: privateForestRoot, metadata: { apiName: "ciphertextPacks" } },
  toMany: { object: ciphertextPack, metadata: { apiName: "forestRoot" } },
  manyForeignKeyProperty: "rootObjectId",
});

export const rootCustodyEnvelopes = defineLink({
  apiName: "root-custody-envelopes",
  one: { object: privateForestRoot, metadata: { apiName: "custodyEnvelopes" } },
  toMany: { object: custodyEnvelope, metadata: { apiName: "forestRoot" } },
  manyForeignKeyProperty: "rootObjectId",
});

export const sealForestRoot = defineCreateObjectAction({
  objectType: privateForestRoot,
  apiName: "seal-forest-root",
  displayName: "Seal Forest Root",
  description: "Record a WNFS private forest root with 24-byte nonce and verified CID hash metadata.",
  primaryKeyOption: "userInput",
});

export const registerCiphertextPack = defineCreateObjectAction({
  objectType: ciphertextPack,
  apiName: "register-ciphertext-pack",
  displayName: "Register Ciphertext Pack",
  description: "Register a CARv1 ciphertext pack within WNFS admission limits.",
  primaryKeyOption: "userInput",
});

export const sealCustodyEnvelope = defineCreateObjectAction({
  objectType: custodyEnvelope,
  apiName: "seal-custody-envelope",
  displayName: "Seal Custody Envelope",
  description: "Wrap a caller-supplied root capability in an external Kotoba envelope without implicit rollback.",
  primaryKeyOption: "userInput",
});

// Performance control (AWAI-4397). Rules that Maker cannot express are in perf-control.mts.

export const perfStage = defineObject({
  apiName: "PerfStage",
  displayName: "Perf Stage",
  pluralDisplayName: "Perf Stages",
  description: "One stage of the AwaiFS performance plan; accepted only with a measurement and a merged pull request.",
  primaryKeyPropertyApiName: "stageId",
  titlePropertyApiName: "title",
  properties: {
    stageId: str(),
    title: str(),
    linearIssue: str(),
    status: str(),
    acceptedRunId: str(),
    mergedPullRequest: str(),
  },
});

export const benchRun = defineObject({
  apiName: "BenchRun",
  displayName: "Bench Run",
  pluralDisplayName: "Bench Runs",
  description: "A recorded measurement with the commit and command that produced it.",
  primaryKeyPropertyApiName: "runId",
  titlePropertyApiName: "runId",
  properties: {
    runId: str(),
    stageId: str(),
    commitSha: str(),
    command: str(),
    resultPath: str(),
    measuredAt: ts(),
  },
});

export const perfMetric = defineObject({
  apiName: "PerfMetric",
  displayName: "Perf Metric",
  pluralDisplayName: "Perf Metrics",
  description: "One value of a bench run. An unmeasured value has valueState unknown and no number, never 0.",
  primaryKeyPropertyApiName: "metricId",
  titlePropertyApiName: "name",
  properties: {
    metricId: str(),
    runId: str(),
    name: str(),
    valueState: str(),
    value: num(),
    unit: str(),
    samples: int(),
  },
});

export const perfBottleneck = defineObject({
  apiName: "PerfBottleneck",
  displayName: "Perf Bottleneck",
  pluralDisplayName: "Perf Bottlenecks",
  description: "The step that took the most time in a bench run: the only step to optimize next.",
  primaryKeyPropertyApiName: "bottleneckId",
  titlePropertyApiName: "name",
  properties: {
    bottleneckId: str(),
    stageId: str(),
    runId: str(),
    name: str(),
  },
});

export const perfDecision = defineObject({
  apiName: "PerfDecision",
  displayName: "Perf Decision",
  pluralDisplayName: "Perf Decisions",
  description: "An owner decision that the performance work depends on.",
  primaryKeyPropertyApiName: "decisionId",
  titlePropertyApiName: "summary",
  properties: {
    decisionId: str(),
    summary: str(),
    decidedAt: ts(),
  },
});

export const perfBlocker = defineObject({
  apiName: "PerfBlocker",
  displayName: "Perf Blocker",
  pluralDisplayName: "Perf Blockers",
  description: "What stops a stage, and the decision that resolved it.",
  primaryKeyPropertyApiName: "blockerId",
  titlePropertyApiName: "summary",
  properties: {
    blockerId: str(),
    stageId: str(),
    summary: str(),
    status: str(),
    decisionId: str(),
  },
});

defineLink({
  apiName: "perf-stage-runs",
  one: { object: perfStage, metadata: { apiName: "benchRuns" } },
  toMany: { object: benchRun, metadata: { apiName: "stage" } },
  manyForeignKeyProperty: "stageId",
});

defineLink({
  apiName: "perf-run-metrics",
  one: { object: benchRun, metadata: { apiName: "metrics" } },
  toMany: { object: perfMetric, metadata: { apiName: "run" } },
  manyForeignKeyProperty: "runId",
});

defineLink({
  apiName: "perf-stage-bottlenecks",
  one: { object: perfStage, metadata: { apiName: "bottlenecks" } },
  toMany: { object: perfBottleneck, metadata: { apiName: "stage" } },
  manyForeignKeyProperty: "stageId",
});

defineLink({
  apiName: "perf-run-bottlenecks",
  one: { object: benchRun, metadata: { apiName: "bottlenecks" } },
  toMany: { object: perfBottleneck, metadata: { apiName: "run" } },
  manyForeignKeyProperty: "runId",
});

defineLink({
  apiName: "perf-stage-blockers",
  one: { object: perfStage, metadata: { apiName: "blockers" } },
  toMany: { object: perfBlocker, metadata: { apiName: "stage" } },
  manyForeignKeyProperty: "stageId",
});

defineLink({
  apiName: "perf-decision-blockers",
  one: { object: perfDecision, metadata: { apiName: "resolvedBlockers" } },
  toMany: { object: perfBlocker, metadata: { apiName: "decision" } },
  manyForeignKeyProperty: "decisionId",
});

export const recordBenchRun = defineCreateObjectAction({
  objectType: benchRun,
  apiName: "record-bench-run",
  displayName: "Record Bench Run",
  description: "Record a measurement.",
  primaryKeyOption: "userInput",
});

export const recordPerfMetric = defineCreateObjectAction({
  objectType: perfMetric,
  apiName: "record-perf-metric",
  displayName: "Record Perf Metric",
  description: "Record one value of a measurement.",
  primaryKeyOption: "userInput",
});

export const setBottleneck = defineCreateObjectAction({
  objectType: perfBottleneck,
  apiName: "set-bottleneck",
  displayName: "Set Bottleneck",
  description: "Name the step that took the most time in a run.",
  primaryKeyOption: "userInput",
});

export const openBlocker = defineCreateObjectAction({
  objectType: perfBlocker,
  apiName: "open-blocker",
  displayName: "Open Blocker",
  description: "Record what stops a stage.",
  primaryKeyOption: "userInput",
});

export const resolveBlocker = defineModifyObjectAction({
  objectType: perfBlocker,
  apiName: "resolve-blocker",
  displayName: "Resolve Blocker",
  description: "Close a blocker with the decision that resolved it.",
});

export const advanceStage = defineModifyObjectAction({
  objectType: perfStage,
  apiName: "advance-stage",
  displayName: "Advance Stage",
  description: "Accept a stage; perf-control refuses it without a passing measurement and a merged pull request.",
});

// How AwaiFS compares with other storage formats and file systems (AWAI-4411). Rules are in storage-formats.mts.

export const storageFormat = defineObject({
  apiName: "StorageFormat",
  displayName: "Storage Format",
  pluralDisplayName: "Storage Formats",
  description: "A format that keeps files: a store kept inside another file system, or a file system of its own.",
  primaryKeyPropertyApiName: "formatId",
  titlePropertyApiName: "name",
  properties: {
    formatId: str(),
    name: str(),
    category: str(),
    status: str(),
    checkedAt: str(),
  },
});

export const formatFeature = defineObject({
  apiName: "FormatFeature",
  displayName: "Format Feature",
  pluralDisplayName: "Format Features",
  description: "One feature of a storage format: yes, partial, no or unknown. With no source it was not checked against one.",
  primaryKeyPropertyApiName: "featureId",
  titlePropertyApiName: "feature",
  properties: {
    featureId: str(),
    formatId: str(),
    feature: str(),
    state: str(),
    detail: str(),
    source: str(),
  },
});

export const storageFormatFeatures = defineLink({
  apiName: "storage-format-features",
  one: { object: storageFormat, metadata: { apiName: "features" } },
  toMany: { object: formatFeature, metadata: { apiName: "format" } },
  manyForeignKeyProperty: "formatId",
});

// Resident index objects read from saved awai-graph-v1 commits (AWAI-4419).

export const fileObject = defineObject({
  apiName: "File",
  displayName: "File",
  pluralDisplayName: "Files",
  description: "A regular file in the newest committed awai-graph-v1 tree, read from the resident index.",
  primaryKeyPropertyApiName: "path",
  titlePropertyApiName: "path",
  properties: {
    path: str(),
    size: long(),
    mtime: long(),
    mode: int(),
  },
});

export const tagObject = defineObject({
  apiName: "Tag",
  displayName: "Tag",
  pluralDisplayName: "Tags",
  description: "A non-link NFC tag attached to a committed file in the awai-graph-v1 tag log.",
  primaryKeyPropertyApiName: "tagId",
  titlePropertyApiName: "tag",
  properties: {
    tagId: str(),
    path: str(),
    tag: str(),
  },
});

export const fileLink = defineObject({
  apiName: "FileLink",
  displayName: "Link",
  pluralDisplayName: "Links",
  description: "A directed link from a committed file to a target path, stored as a link:PATH tag in the same awai-graph-v1 record (exposed as Link / FileLink in Ontology SQL and Ayatori; @osdk/maker reserves the bare apiName 'Link').",
  primaryKeyPropertyApiName: "linkId",
  titlePropertyApiName: "dst",
  properties: {
    linkId: str(),
    src: str(),
    dst: str(),
  },
});

export const File = fileObject;
export const Tag = tagObject;
export const Link = fileLink;

export const fileTags = defineLink({
  apiName: "file-tags",
  one: { object: fileObject, metadata: { apiName: "tags" } },
  toMany: { object: tagObject, metadata: { apiName: "file" } },
  manyForeignKeyProperty: "path",
});

export const fileOutgoingLinks = defineLink({
  apiName: "file-outgoing-links",
  one: { object: fileObject, metadata: { apiName: "outgoingLinks" } },
  toMany: { object: fileLink, metadata: { apiName: "sourceFile" } },
  manyForeignKeyProperty: "src",
});

export const fileIncomingLinks = defineLink({
  apiName: "file-incoming-links",
  one: { object: fileObject, metadata: { apiName: "incomingLinks" } },
  toMany: { object: fileLink, metadata: { apiName: "targetFile" } },
  manyForeignKeyProperty: "dst",
});
