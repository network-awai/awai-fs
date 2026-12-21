import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace revokeVirtiofsProjection {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    allowOutsideSymlink: {
      displayName: 'AllowOutsideSymlink';
      multiplicity: false;
      nullable: true;
      type: 'boolean';
    };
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
    expiresAt: {
      displayName: 'ExpiresAt';
      multiplicity: false;
      nullable: true;
      type: 'timestamp';
    };
    governanceStatus: {
      displayName: 'GovernanceStatus';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    grantRid: {
      displayName: 'GrantRid';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    hostPath: {
      displayName: 'HostPath';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    mode: {
      displayName: 'Mode';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    mountPath: {
      displayName: 'MountPath';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    mountRid: {
      displayName: 'MountRid';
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
    org: {
      displayName: 'Org';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    repoId: {
      displayName: 'RepoId';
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
    socketPath: {
      displayName: 'SocketPath';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    state: {
      displayName: 'State';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    tag: {
      displayName: 'Tag';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    ttlSeconds: {
      displayName: 'TtlSeconds';
      multiplicity: false;
      nullable: true;
      type: 'integer';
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
   * Revoke an active virtio-fs projection grant and restore the default empty mount set.
   */
  export interface Params {
    readonly allowOutsideSymlink?: ActionParam.PrimitiveType<'boolean'> | null;

    readonly canonicalTargetId?: ActionParam.PrimitiveType<'string'> | null;

    readonly createdAt: ActionParam.PrimitiveType<'timestamp'>;

    readonly egressPermitted: ActionParam.PrimitiveType<'boolean'>;

    readonly executionMode: ActionParam.PrimitiveType<'string'>;

    readonly expiresAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly governanceStatus: ActionParam.PrimitiveType<'string'>;

    readonly grantRid: ActionParam.PrimitiveType<'string'>;

    readonly hostPath?: ActionParam.PrimitiveType<'string'> | null;

    readonly mode?: ActionParam.PrimitiveType<'string'> | null;

    readonly mountPath?: ActionParam.PrimitiveType<'string'> | null;

    readonly mountRid: ActionParam.PrimitiveType<'string'>;

    readonly ontologyVerificationState?: ActionParam.PrimitiveType<'string'> | null;

    readonly org?: ActionParam.PrimitiveType<'string'> | null;

    readonly repoId?: ActionParam.PrimitiveType<'string'> | null;

    readonly repositoryAnchorId?: ActionParam.PrimitiveType<'string'> | null;

    readonly socketPath?: ActionParam.PrimitiveType<'string'> | null;

    readonly state?: ActionParam.PrimitiveType<'string'> | null;

    readonly tag?: ActionParam.PrimitiveType<'string'> | null;

    readonly ttlSeconds?: ActionParam.PrimitiveType<'integer'> | null;

    readonly updatedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly validationDigest: ActionParam.PrimitiveType<'string'>;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Revoke an active virtio-fs projection grant and restore the default empty mount set.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: revokeVirtiofsProjection.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<revokeVirtiofsProjection.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Revoke an active virtio-fs projection grant and restore the default empty mount set.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"boolean">} [allowOutsideSymlink]
 * @param {ActionParam.PrimitiveType<"string">} [canonicalTargetId]
 * @param {ActionParam.PrimitiveType<"timestamp">} createdAt
 * @param {ActionParam.PrimitiveType<"boolean">} egressPermitted
 * @param {ActionParam.PrimitiveType<"string">} executionMode
 * @param {ActionParam.PrimitiveType<"timestamp">} [expiresAt]
 * @param {ActionParam.PrimitiveType<"string">} governanceStatus
 * @param {ActionParam.PrimitiveType<"string">} grantRid
 * @param {ActionParam.PrimitiveType<"string">} [hostPath]
 * @param {ActionParam.PrimitiveType<"string">} [mode]
 * @param {ActionParam.PrimitiveType<"string">} [mountPath]
 * @param {ActionParam.PrimitiveType<"string">} mountRid
 * @param {ActionParam.PrimitiveType<"string">} [ontologyVerificationState]
 * @param {ActionParam.PrimitiveType<"string">} [org]
 * @param {ActionParam.PrimitiveType<"string">} [repoId]
 * @param {ActionParam.PrimitiveType<"string">} [repositoryAnchorId]
 * @param {ActionParam.PrimitiveType<"string">} [socketPath]
 * @param {ActionParam.PrimitiveType<"string">} [state]
 * @param {ActionParam.PrimitiveType<"string">} [tag]
 * @param {ActionParam.PrimitiveType<"integer">} [ttlSeconds]
 * @param {ActionParam.PrimitiveType<"timestamp">} [updatedAt]
 * @param {ActionParam.PrimitiveType<"string">} validationDigest
 */
export interface revokeVirtiofsProjection extends ActionDefinition<revokeVirtiofsProjection.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'revokeVirtiofsProjection';
    description: 'Revoke an active virtio-fs projection grant and restore the default empty mount set.';
    displayName: 'Revoke VirtioFs Projection';
    modifiedEntities: {
      VirtioFsProjectionGrant: {
        created: true;
        modified: false;
      };
    };
    parameters: revokeVirtiofsProjection.ParamsDefinition;
    rid: 'ri.action.revoke-virtiofs-projection';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'revoke-virtiofs-projection';

    signatures: revokeVirtiofsProjection.Signatures;
  };
  apiName: 'revokeVirtiofsProjection';
  type: 'action';
  unsanitizedApiName: 'revoke-virtiofs-projection';
  osdkMetadata: typeof $osdkMetadata;
}

export const revokeVirtiofsProjection: revokeVirtiofsProjection = {
  apiName: 'revokeVirtiofsProjection',
  type: 'action',
  unsanitizedApiName: 'revoke-virtiofs-projection',
  osdkMetadata: $osdkMetadata,
};
