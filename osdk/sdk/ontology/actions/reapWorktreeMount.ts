import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace reapWorktreeMount {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    activeLeaseCount: {
      displayName: 'ActiveLeaseCount';
      multiplicity: false;
      nullable: true;
      type: 'integer';
    };
    branch: {
      displayName: 'Branch';
      multiplicity: false;
      nullable: true;
      type: 'string';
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
    deltaFormat: {
      displayName: 'DeltaFormat';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    dirtyCount: {
      displayName: 'DirtyCount';
      multiplicity: false;
      nullable: true;
      type: 'integer';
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
    hubSocket: {
      displayName: 'HubSocket';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    l0Ref: {
      displayName: 'L0Ref';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    l1BaseCid: {
      displayName: 'L1BaseCid';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    l2DepCasCid: {
      displayName: 'L2DepCasCid';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    l3DriveId: {
      displayName: 'L3DriveId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    l4ScratchPath: {
      displayName: 'L4ScratchPath';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    mountedAt: {
      displayName: 'MountedAt';
      multiplicity: false;
      nullable: true;
      type: 'timestamp';
    };
    mountPath: {
      displayName: 'MountPath';
      multiplicity: false;
      nullable: false;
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
    sharedSlabDigest: {
      displayName: 'SharedSlabDigest';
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
    tierPolicyId: {
      displayName: 'TierPolicyId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    transport: {
      displayName: 'Transport';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    unpushedCommits: {
      displayName: 'UnpushedCommits';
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
   * Reap an AWAI-4595 mount only when unpushed commits, dirty files, and active leases are all zero.
   */
  export interface Params {
    readonly activeLeaseCount?: ActionParam.PrimitiveType<'integer'> | null;

    readonly branch?: ActionParam.PrimitiveType<'string'> | null;

    readonly canonicalTargetId?: ActionParam.PrimitiveType<'string'> | null;

    readonly createdAt: ActionParam.PrimitiveType<'timestamp'>;

    readonly deltaFormat?: ActionParam.PrimitiveType<'string'> | null;

    readonly dirtyCount?: ActionParam.PrimitiveType<'integer'> | null;

    readonly egressPermitted: ActionParam.PrimitiveType<'boolean'>;

    readonly executionMode: ActionParam.PrimitiveType<'string'>;

    readonly governanceStatus: ActionParam.PrimitiveType<'string'>;

    readonly hubSocket?: ActionParam.PrimitiveType<'string'> | null;

    readonly l0Ref?: ActionParam.PrimitiveType<'string'> | null;

    readonly l1BaseCid?: ActionParam.PrimitiveType<'string'> | null;

    readonly l2DepCasCid?: ActionParam.PrimitiveType<'string'> | null;

    readonly l3DriveId?: ActionParam.PrimitiveType<'string'> | null;

    readonly l4ScratchPath?: ActionParam.PrimitiveType<'string'> | null;

    readonly mountedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly mountPath: ActionParam.PrimitiveType<'string'>;

    readonly mountRid: ActionParam.PrimitiveType<'string'>;

    readonly ontologyVerificationState?: ActionParam.PrimitiveType<'string'> | null;

    readonly repoId?: ActionParam.PrimitiveType<'string'> | null;

    readonly repositoryAnchorId?: ActionParam.PrimitiveType<'string'> | null;

    readonly sharedSlabDigest?: ActionParam.PrimitiveType<'string'> | null;

    readonly state?: ActionParam.PrimitiveType<'string'> | null;

    readonly tierPolicyId?: ActionParam.PrimitiveType<'string'> | null;

    readonly transport?: ActionParam.PrimitiveType<'string'> | null;

    readonly unpushedCommits?: ActionParam.PrimitiveType<'integer'> | null;

    readonly updatedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly validationDigest: ActionParam.PrimitiveType<'string'>;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Reap an AWAI-4595 mount only when unpushed commits, dirty files, and active leases are all zero.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: reapWorktreeMount.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<reapWorktreeMount.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Reap an AWAI-4595 mount only when unpushed commits, dirty files, and active leases are all zero.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"integer">} [activeLeaseCount]
 * @param {ActionParam.PrimitiveType<"string">} [branch]
 * @param {ActionParam.PrimitiveType<"string">} [canonicalTargetId]
 * @param {ActionParam.PrimitiveType<"timestamp">} createdAt
 * @param {ActionParam.PrimitiveType<"string">} [deltaFormat]
 * @param {ActionParam.PrimitiveType<"integer">} [dirtyCount]
 * @param {ActionParam.PrimitiveType<"boolean">} egressPermitted
 * @param {ActionParam.PrimitiveType<"string">} executionMode
 * @param {ActionParam.PrimitiveType<"string">} governanceStatus
 * @param {ActionParam.PrimitiveType<"string">} [hubSocket]
 * @param {ActionParam.PrimitiveType<"string">} [l0Ref]
 * @param {ActionParam.PrimitiveType<"string">} [l1BaseCid]
 * @param {ActionParam.PrimitiveType<"string">} [l2DepCasCid]
 * @param {ActionParam.PrimitiveType<"string">} [l3DriveId]
 * @param {ActionParam.PrimitiveType<"string">} [l4ScratchPath]
 * @param {ActionParam.PrimitiveType<"timestamp">} [mountedAt]
 * @param {ActionParam.PrimitiveType<"string">} mountPath
 * @param {ActionParam.PrimitiveType<"string">} mountRid
 * @param {ActionParam.PrimitiveType<"string">} [ontologyVerificationState]
 * @param {ActionParam.PrimitiveType<"string">} [repoId]
 * @param {ActionParam.PrimitiveType<"string">} [repositoryAnchorId]
 * @param {ActionParam.PrimitiveType<"string">} [sharedSlabDigest]
 * @param {ActionParam.PrimitiveType<"string">} [state]
 * @param {ActionParam.PrimitiveType<"string">} [tierPolicyId]
 * @param {ActionParam.PrimitiveType<"string">} [transport]
 * @param {ActionParam.PrimitiveType<"integer">} [unpushedCommits]
 * @param {ActionParam.PrimitiveType<"timestamp">} [updatedAt]
 * @param {ActionParam.PrimitiveType<"string">} validationDigest
 */
export interface reapWorktreeMount extends ActionDefinition<reapWorktreeMount.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'reapWorktreeMount';
    description: 'Reap an AWAI-4595 mount only when unpushed commits, dirty files, and active leases are all zero.';
    displayName: 'Reap Worktree Mount';
    modifiedEntities: {
      WorktreeMount: {
        created: true;
        modified: false;
      };
    };
    parameters: reapWorktreeMount.ParamsDefinition;
    rid: 'ri.action.reap-worktree-mount';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'reap-worktree-mount';

    signatures: reapWorktreeMount.Signatures;
  };
  apiName: 'reapWorktreeMount';
  type: 'action';
  unsanitizedApiName: 'reap-worktree-mount';
  osdkMetadata: typeof $osdkMetadata;
}

export const reapWorktreeMount: reapWorktreeMount = {
  apiName: 'reapWorktreeMount',
  type: 'action',
  unsanitizedApiName: 'reap-worktree-mount',
  osdkMetadata: $osdkMetadata,
};
