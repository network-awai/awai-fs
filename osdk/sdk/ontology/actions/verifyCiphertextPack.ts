import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace verifyCiphertextPack {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    blockCount: {
      displayName: 'BlockCount';
      multiplicity: false;
      nullable: true;
      type: 'integer';
    };
    byteLength: {
      displayName: 'ByteLength';
      multiplicity: false;
      nullable: true;
      type: 'integer';
    };
    canonicalTargetId: {
      displayName: 'CanonicalTargetId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    carVersion: {
      displayName: 'CarVersion';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    cidHash: {
      displayName: 'CidHash';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    createdAt: {
      displayName: 'CreatedAt';
      multiplicity: false;
      nullable: false;
      type: 'timestamp';
    };
    egressPermitted: {
      displayName: 'EgressPermitted';
      multiplicity: false;
      nullable: false;
      type: 'boolean';
    };
    executionMode: {
      displayName: 'ExecutionMode';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    governanceStatus: {
      displayName: 'GovernanceStatus';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    maxBlockPlaintextBytes: {
      displayName: 'MaxBlockPlaintextBytes';
      multiplicity: false;
      nullable: true;
      type: 'integer';
    };
    ontologyVerificationState: {
      displayName: 'OntologyVerificationState';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    packId: {
      displayName: 'PackId';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    repositoryAnchorId: {
      displayName: 'RepositoryAnchorId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    rootObjectId: {
      displayName: 'RootObjectId';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    runId: {
      displayName: 'RunId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    updatedAt: {
      displayName: 'UpdatedAt';
      multiplicity: false;
      nullable: true;
      type: 'timestamp';
    };
    validationDigest: {
      displayName: 'ValidationDigest';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
  };

  /**
   * Run integrity verification on a ciphertext pack against its recorded CID hash and block count.
   */
  export interface Params {
    readonly blockCount?: ActionParam.PrimitiveType<'integer'> | null;

    readonly byteLength?: ActionParam.PrimitiveType<'integer'> | null;

    readonly canonicalTargetId?: ActionParam.PrimitiveType<'string'> | null;

    readonly carVersion: ActionParam.PrimitiveType<'string'>;

    readonly cidHash: ActionParam.PrimitiveType<'string'>;

    readonly createdAt: ActionParam.PrimitiveType<'timestamp'>;

    readonly egressPermitted: ActionParam.PrimitiveType<'boolean'>;

    readonly executionMode: ActionParam.PrimitiveType<'string'>;

    readonly governanceStatus: ActionParam.PrimitiveType<'string'>;

    readonly maxBlockPlaintextBytes?: ActionParam.PrimitiveType<'integer'> | null;

    readonly ontologyVerificationState?: ActionParam.PrimitiveType<'string'> | null;

    readonly packId: ActionParam.PrimitiveType<'string'>;

    readonly repositoryAnchorId?: ActionParam.PrimitiveType<'string'> | null;

    readonly rootObjectId: ActionParam.PrimitiveType<'string'>;

    readonly runId?: ActionParam.PrimitiveType<'string'> | null;

    readonly updatedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly validationDigest: ActionParam.PrimitiveType<'string'>;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Run integrity verification on a ciphertext pack against its recorded CID hash and block count.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: verifyCiphertextPack.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<verifyCiphertextPack.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Run integrity verification on a ciphertext pack against its recorded CID hash and block count.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"integer">} [blockCount]
 * @param {ActionParam.PrimitiveType<"integer">} [byteLength]
 * @param {ActionParam.PrimitiveType<"string">} [canonicalTargetId]
 * @param {ActionParam.PrimitiveType<"string">} carVersion
 * @param {ActionParam.PrimitiveType<"string">} cidHash
 * @param {ActionParam.PrimitiveType<"timestamp">} createdAt
 * @param {ActionParam.PrimitiveType<"boolean">} egressPermitted
 * @param {ActionParam.PrimitiveType<"string">} executionMode
 * @param {ActionParam.PrimitiveType<"string">} governanceStatus
 * @param {ActionParam.PrimitiveType<"integer">} [maxBlockPlaintextBytes]
 * @param {ActionParam.PrimitiveType<"string">} [ontologyVerificationState]
 * @param {ActionParam.PrimitiveType<"string">} packId
 * @param {ActionParam.PrimitiveType<"string">} [repositoryAnchorId]
 * @param {ActionParam.PrimitiveType<"string">} rootObjectId
 * @param {ActionParam.PrimitiveType<"string">} [runId]
 * @param {ActionParam.PrimitiveType<"timestamp">} [updatedAt]
 * @param {ActionParam.PrimitiveType<"string">} validationDigest
 */
export interface verifyCiphertextPack extends ActionDefinition<verifyCiphertextPack.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'verifyCiphertextPack';
    description: 'Run integrity verification on a ciphertext pack against its recorded CID hash and block count.';
    displayName: 'Verify Ciphertext Pack';
    modifiedEntities: {
      CiphertextPack: {
        created: true;
        modified: false;
      };
    };
    parameters: verifyCiphertextPack.ParamsDefinition;
    rid: 'ri.action.verify-ciphertext-pack';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'verify-ciphertext-pack';

    signatures: verifyCiphertextPack.Signatures;
  };
  apiName: 'verifyCiphertextPack';
  type: 'action';
  unsanitizedApiName: 'verify-ciphertext-pack';
  osdkMetadata: typeof $osdkMetadata;
}

export const verifyCiphertextPack: verifyCiphertextPack = {
  apiName: 'verifyCiphertextPack',
  type: 'action',
  unsanitizedApiName: 'verify-ciphertext-pack',
  osdkMetadata: $osdkMetadata,
};
