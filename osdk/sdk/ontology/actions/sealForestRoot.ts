import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace sealForestRoot {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    blockCount: {
      displayName: 'BlockCount';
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
    lockId: {
      displayName: 'LockId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    nonceBytes: {
      displayName: 'NonceBytes';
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
    ownerDid: {
      displayName: 'OwnerDid';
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
    rootCid: {
      displayName: 'RootCid';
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
    wnfsSpecVersion: {
      displayName: 'WnfsSpecVersion';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
  };

  /**
   * Seal a new private forest root commitment, computing the root CID and recording the sealedAt timestamp.
   */
  export interface Params {
    readonly blockCount?: ActionParam.PrimitiveType<'integer'> | null;

    readonly canonicalTargetId?: ActionParam.PrimitiveType<'string'> | null;

    readonly cidHash: ActionParam.PrimitiveType<'string'>;

    readonly createdAt: ActionParam.PrimitiveType<'timestamp'>;

    readonly egressPermitted: ActionParam.PrimitiveType<'boolean'>;

    readonly executionMode: ActionParam.PrimitiveType<'string'>;

    readonly governanceStatus: ActionParam.PrimitiveType<'string'>;

    readonly lockId?: ActionParam.PrimitiveType<'string'> | null;

    readonly nonceBytes?: ActionParam.PrimitiveType<'integer'> | null;

    readonly ontologyVerificationState?: ActionParam.PrimitiveType<'string'> | null;

    readonly ownerDid: ActionParam.PrimitiveType<'string'>;

    readonly repositoryAnchorId?: ActionParam.PrimitiveType<'string'> | null;

    readonly rootCid?: ActionParam.PrimitiveType<'string'> | null;

    readonly rootObjectId: ActionParam.PrimitiveType<'string'>;

    readonly updatedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly validationDigest: ActionParam.PrimitiveType<'string'>;

    readonly wnfsSpecVersion: ActionParam.PrimitiveType<'string'>;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Seal a new private forest root commitment, computing the root CID and recording the sealedAt timestamp.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: sealForestRoot.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<sealForestRoot.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Seal a new private forest root commitment, computing the root CID and recording the sealedAt timestamp.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"integer">} [blockCount]
 * @param {ActionParam.PrimitiveType<"string">} [canonicalTargetId]
 * @param {ActionParam.PrimitiveType<"string">} cidHash
 * @param {ActionParam.PrimitiveType<"timestamp">} createdAt
 * @param {ActionParam.PrimitiveType<"boolean">} egressPermitted
 * @param {ActionParam.PrimitiveType<"string">} executionMode
 * @param {ActionParam.PrimitiveType<"string">} governanceStatus
 * @param {ActionParam.PrimitiveType<"string">} [lockId]
 * @param {ActionParam.PrimitiveType<"integer">} [nonceBytes]
 * @param {ActionParam.PrimitiveType<"string">} [ontologyVerificationState]
 * @param {ActionParam.PrimitiveType<"string">} ownerDid
 * @param {ActionParam.PrimitiveType<"string">} [repositoryAnchorId]
 * @param {ActionParam.PrimitiveType<"string">} [rootCid]
 * @param {ActionParam.PrimitiveType<"string">} rootObjectId
 * @param {ActionParam.PrimitiveType<"timestamp">} [updatedAt]
 * @param {ActionParam.PrimitiveType<"string">} validationDigest
 * @param {ActionParam.PrimitiveType<"string">} wnfsSpecVersion
 */
export interface sealForestRoot extends ActionDefinition<sealForestRoot.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'sealForestRoot';
    description: 'Seal a new private forest root commitment, computing the root CID and recording the sealedAt timestamp.';
    displayName: 'Seal Forest Root';
    modifiedEntities: {
      PrivateForestRoot: {
        created: true;
        modified: false;
      };
    };
    parameters: sealForestRoot.ParamsDefinition;
    rid: 'ri.action.seal-forest-root';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'seal-forest-root';

    signatures: sealForestRoot.Signatures;
  };
  apiName: 'sealForestRoot';
  type: 'action';
  unsanitizedApiName: 'seal-forest-root';
  osdkMetadata: typeof $osdkMetadata;
}

export const sealForestRoot: sealForestRoot = {
  apiName: 'sealForestRoot',
  type: 'action',
  unsanitizedApiName: 'seal-forest-root',
  osdkMetadata: $osdkMetadata,
};
