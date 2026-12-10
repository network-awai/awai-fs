// Generated from the Maker action metadata.
export const actions = {
  "advance-stage": {
    "displayName": "Advance Stage",
    "parameters": [
      {
        "name": "objectToModifyParameter",
        "displayName": "Modify object",
        "required": true
      },
      {
        "name": "title",
        "displayName": "Title",
        "required": false
      },
      {
        "name": "linearIssue",
        "displayName": "LinearIssue",
        "required": false
      },
      {
        "name": "status",
        "displayName": "Status",
        "required": false
      },
      {
        "name": "acceptedRunId",
        "displayName": "AcceptedRunId",
        "required": false
      },
      {
        "name": "mergedPullRequest",
        "displayName": "MergedPullRequest",
        "required": false
      }
    ]
  },
  "open-blocker": {
    "displayName": "Open Blocker",
    "parameters": [
      {
        "name": "blockerId",
        "displayName": "BlockerId",
        "required": false
      },
      {
        "name": "stageId",
        "displayName": "StageId",
        "required": false
      },
      {
        "name": "summary",
        "displayName": "Summary",
        "required": false
      },
      {
        "name": "status",
        "displayName": "Status",
        "required": false
      },
      {
        "name": "decisionId",
        "displayName": "DecisionId",
        "required": false
      }
    ]
  },
  "record-bench-run": {
    "displayName": "Record Bench Run",
    "parameters": [
      {
        "name": "runId",
        "displayName": "RunId",
        "required": false
      },
      {
        "name": "stageId",
        "displayName": "StageId",
        "required": false
      },
      {
        "name": "commitSha",
        "displayName": "CommitSha",
        "required": false
      },
      {
        "name": "command",
        "displayName": "Command",
        "required": false
      },
      {
        "name": "resultPath",
        "displayName": "ResultPath",
        "required": false
      },
      {
        "name": "measuredAt",
        "displayName": "MeasuredAt",
        "required": false
      }
    ]
  },
  "record-perf-metric": {
    "displayName": "Record Perf Metric",
    "parameters": [
      {
        "name": "metricId",
        "displayName": "MetricId",
        "required": false
      },
      {
        "name": "runId",
        "displayName": "RunId",
        "required": false
      },
      {
        "name": "name",
        "displayName": "Name",
        "required": false
      },
      {
        "name": "valueState",
        "displayName": "ValueState",
        "required": false
      },
      {
        "name": "value",
        "displayName": "Value",
        "required": false
      },
      {
        "name": "unit",
        "displayName": "Unit",
        "required": false
      },
      {
        "name": "samples",
        "displayName": "Samples",
        "required": false
      }
    ]
  },
  "register-ciphertext-pack": {
    "displayName": "Register Ciphertext Pack",
    "parameters": [
      {
        "name": "packId",
        "displayName": "PackId",
        "required": false
      },
      {
        "name": "rootObjectId",
        "displayName": "RootObjectId",
        "required": false
      },
      {
        "name": "carVersion",
        "displayName": "CarVersion",
        "required": false
      },
      {
        "name": "cidHash",
        "displayName": "CidHash",
        "required": false
      },
      {
        "name": "blockCount",
        "displayName": "BlockCount",
        "required": false
      },
      {
        "name": "byteLength",
        "displayName": "ByteLength",
        "required": false
      },
      {
        "name": "maxBlockPlaintextBytes",
        "displayName": "MaxBlockPlaintextBytes",
        "required": false
      },
      {
        "name": "verified",
        "displayName": "Verified",
        "required": false
      },
      {
        "name": "recordedAt",
        "displayName": "RecordedAt",
        "required": false
      }
    ]
  },
  "resolve-blocker": {
    "displayName": "Resolve Blocker",
    "parameters": [
      {
        "name": "objectToModifyParameter",
        "displayName": "Modify object",
        "required": true
      },
      {
        "name": "stageId",
        "displayName": "StageId",
        "required": false
      },
      {
        "name": "summary",
        "displayName": "Summary",
        "required": false
      },
      {
        "name": "status",
        "displayName": "Status",
        "required": false
      },
      {
        "name": "decisionId",
        "displayName": "DecisionId",
        "required": false
      }
    ]
  },
  "seal-custody-envelope": {
    "displayName": "Seal Custody Envelope",
    "parameters": [
      {
        "name": "envelopeId",
        "displayName": "EnvelopeId",
        "required": false
      },
      {
        "name": "rootObjectId",
        "displayName": "RootObjectId",
        "required": false
      },
      {
        "name": "ownerDid",
        "displayName": "OwnerDid",
        "required": false
      },
      {
        "name": "envelopeFormat",
        "displayName": "EnvelopeFormat",
        "required": false
      },
      {
        "name": "implicitRollbackAllowed",
        "displayName": "ImplicitRollbackAllowed",
        "required": false
      },
      {
        "name": "callerSuppliedRoot",
        "displayName": "CallerSuppliedRoot",
        "required": false
      },
      {
        "name": "sealedAt",
        "displayName": "SealedAt",
        "required": false
      }
    ]
  },
  "seal-forest-root": {
    "displayName": "Seal Forest Root",
    "parameters": [
      {
        "name": "rootObjectId",
        "displayName": "RootObjectId",
        "required": false
      },
      {
        "name": "ownerDid",
        "displayName": "OwnerDid",
        "required": false
      },
      {
        "name": "wnfsSpecVersion",
        "displayName": "WnfsSpecVersion",
        "required": false
      },
      {
        "name": "cidHash",
        "displayName": "CidHash",
        "required": false
      },
      {
        "name": "rootCid",
        "displayName": "RootCid",
        "required": false
      },
      {
        "name": "nonceBytes",
        "displayName": "NonceBytes",
        "required": false
      },
      {
        "name": "blockCount",
        "displayName": "BlockCount",
        "required": false
      },
      {
        "name": "sealedAt",
        "displayName": "SealedAt",
        "required": false
      }
    ]
  },
  "set-bottleneck": {
    "displayName": "Set Bottleneck",
    "parameters": [
      {
        "name": "bottleneckId",
        "displayName": "BottleneckId",
        "required": false
      },
      {
        "name": "stageId",
        "displayName": "StageId",
        "required": false
      },
      {
        "name": "runId",
        "displayName": "RunId",
        "required": false
      },
      {
        "name": "name",
        "displayName": "Name",
        "required": false
      }
    ]
  }
} as const;
