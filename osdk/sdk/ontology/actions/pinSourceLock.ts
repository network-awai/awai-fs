import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace pinSourceLock {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    canonicalTargetId: {
      displayName: 'CanonicalTargetId';
      multiplicity: false;
      nullable: true;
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
    lockedAt: {
      displayName: 'LockedAt';
      multiplicity: false;
      nullable: true;
      type: 'timestamp';
    };
    lockId: {
      displayName: 'LockId';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    ontologyVerificationState: {
      displayName: 'OntologyVerificationState';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    privateNodeVersion: {
      displayName: 'PrivateNodeVersion';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    repositoryAnchorId: {
      displayName: 'RepositoryAnchorId';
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
    upstreamPackage: {
      displayName: 'UpstreamPackage';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    upstreamRevision: {
      displayName: 'UpstreamRevision';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    upstreamVersion: {
      displayName: 'UpstreamVersion';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    validationDigest: {
      displayName: 'ValidationDigest';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
  };

  /**
   * Pin an upstream dependency revision in the source lock to prevent automatic version fallback.
   */
  export interface Params {
    readonly canonicalTargetId?: ActionParam.PrimitiveType<'string'> | null;

    readonly createdAt: ActionParam.PrimitiveType<'timestamp'>;

    readonly egressPermitted: ActionParam.PrimitiveType<'boolean'>;

    readonly executionMode: ActionParam.PrimitiveType<'string'>;

    readonly governanceStatus: ActionParam.PrimitiveType<'string'>;

    readonly lockedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly lockId: ActionParam.PrimitiveType<'string'>;

    readonly ontologyVerificationState?: ActionParam.PrimitiveType<'string'> | null;

    readonly privateNodeVersion?: ActionParam.PrimitiveType<'string'> | null;

    readonly repositoryAnchorId?: ActionParam.PrimitiveType<'string'> | null;

    readonly updatedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly upstreamPackage: ActionParam.PrimitiveType<'string'>;

    readonly upstreamRevision: ActionParam.PrimitiveType<'string'>;

    readonly upstreamVersion: ActionParam.PrimitiveType<'string'>;

    readonly validationDigest: ActionParam.PrimitiveType<'string'>;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Pin an upstream dependency revision in the source lock to prevent automatic version fallback.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: pinSourceLock.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<pinSourceLock.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Pin an upstream dependency revision in the source lock to prevent automatic version fallback.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"string">} [canonicalTargetId]
 * @param {ActionParam.PrimitiveType<"timestamp">} createdAt
 * @param {ActionParam.PrimitiveType<"boolean">} egressPermitted
 * @param {ActionParam.PrimitiveType<"string">} executionMode
 * @param {ActionParam.PrimitiveType<"string">} governanceStatus
 * @param {ActionParam.PrimitiveType<"timestamp">} [lockedAt]
 * @param {ActionParam.PrimitiveType<"string">} lockId
 * @param {ActionParam.PrimitiveType<"string">} [ontologyVerificationState]
 * @param {ActionParam.PrimitiveType<"string">} [privateNodeVersion]
 * @param {ActionParam.PrimitiveType<"string">} [repositoryAnchorId]
 * @param {ActionParam.PrimitiveType<"timestamp">} [updatedAt]
 * @param {ActionParam.PrimitiveType<"string">} upstreamPackage
 * @param {ActionParam.PrimitiveType<"string">} upstreamRevision
 * @param {ActionParam.PrimitiveType<"string">} upstreamVersion
 * @param {ActionParam.PrimitiveType<"string">} validationDigest
 */
export interface pinSourceLock extends ActionDefinition<pinSourceLock.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'pinSourceLock';
    description: 'Pin an upstream dependency revision in the source lock to prevent automatic version fallback.';
    displayName: 'Pin Source Lock';
    modifiedEntities: {
      SourceLock: {
        created: true;
        modified: false;
      };
    };
    parameters: pinSourceLock.ParamsDefinition;
    rid: 'ri.action.pin-source-lock';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'pin-source-lock';

    signatures: pinSourceLock.Signatures;
  };
  apiName: 'pinSourceLock';
  type: 'action';
  unsanitizedApiName: 'pin-source-lock';
  osdkMetadata: typeof $osdkMetadata;
}

export const pinSourceLock: pinSourceLock = {
  apiName: 'pinSourceLock',
  type: 'action',
  unsanitizedApiName: 'pin-source-lock',
  osdkMetadata: $osdkMetadata,
};
