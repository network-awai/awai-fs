// Generated from the Maker action metadata.
export const actions = {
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
  }
} as const;
