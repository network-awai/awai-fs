import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace snapshotWorktreeMount {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    acSeconds: {
      displayName: 'AcSeconds';
      multiplicity: false;
      nullable: true;
      type: 'integer';
    };
    byteSize: {
      displayName: 'ByteSize';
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
    cid: {
      displayName: 'Cid';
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
    dedupRatio: {
      displayName: 'DedupRatio';
      multiplicity: false;
      nullable: true;
      type: 'double';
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
    layerRid: {
      displayName: 'LayerRid';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    mode: {
      displayName: 'Mode';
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
    repositoryAnchorId: {
      displayName: 'RepositoryAnchorId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    slot: {
      displayName: 'Slot';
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
  };

  /**
   * Validate and snapshot an AWAI-4595 worktree mount after a durable Tier A sync receipt.
   */
  export interface Params {
    readonly acSeconds?: ActionParam.PrimitiveType<'integer'> | null;

    readonly byteSize?: ActionParam.PrimitiveType<'integer'> | null;

    readonly canonicalTargetId?: ActionParam.PrimitiveType<'string'> | null;

    readonly cid: ActionParam.PrimitiveType<'string'>;

    readonly createdAt: ActionParam.PrimitiveType<'timestamp'>;

    readonly dedupRatio?: ActionParam.PrimitiveType<'double'> | null;

    readonly egressPermitted: ActionParam.PrimitiveType<'boolean'>;

    readonly executionMode: ActionParam.PrimitiveType<'string'>;

    readonly governanceStatus: ActionParam.PrimitiveType<'string'>;

    readonly layerRid: ActionParam.PrimitiveType<'string'>;

    readonly mode: ActionParam.PrimitiveType<'string'>;

    readonly mountRid: ActionParam.PrimitiveType<'string'>;

    readonly ontologyVerificationState?: ActionParam.PrimitiveType<'string'> | null;

    readonly repositoryAnchorId?: ActionParam.PrimitiveType<'string'> | null;

    readonly slot: ActionParam.PrimitiveType<'string'>;

    readonly updatedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly validationDigest: ActionParam.PrimitiveType<'string'>;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Validate and snapshot an AWAI-4595 worktree mount after a durable Tier A sync receipt.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: snapshotWorktreeMount.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<snapshotWorktreeMount.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Validate and snapshot an AWAI-4595 worktree mount after a durable Tier A sync receipt.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"integer">} [acSeconds]
 * @param {ActionParam.PrimitiveType<"integer">} [byteSize]
 * @param {ActionParam.PrimitiveType<"string">} [canonicalTargetId]
 * @param {ActionParam.PrimitiveType<"string">} cid
 * @param {ActionParam.PrimitiveType<"timestamp">} createdAt
 * @param {ActionParam.PrimitiveType<"double">} [dedupRatio]
 * @param {ActionParam.PrimitiveType<"boolean">} egressPermitted
 * @param {ActionParam.PrimitiveType<"string">} executionMode
 * @param {ActionParam.PrimitiveType<"string">} governanceStatus
 * @param {ActionParam.PrimitiveType<"string">} layerRid
 * @param {ActionParam.PrimitiveType<"string">} mode
 * @param {ActionParam.PrimitiveType<"string">} mountRid
 * @param {ActionParam.PrimitiveType<"string">} [ontologyVerificationState]
 * @param {ActionParam.PrimitiveType<"string">} [repositoryAnchorId]
 * @param {ActionParam.PrimitiveType<"string">} slot
 * @param {ActionParam.PrimitiveType<"timestamp">} [updatedAt]
 * @param {ActionParam.PrimitiveType<"string">} validationDigest
 */
export interface snapshotWorktreeMount extends ActionDefinition<snapshotWorktreeMount.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'snapshotWorktreeMount';
    description: 'Validate and snapshot an AWAI-4595 worktree mount after a durable Tier A sync receipt.';
    displayName: 'Snapshot Worktree Mount';
    modifiedEntities: {
      MountLayer: {
        created: true;
        modified: false;
      };
    };
    parameters: snapshotWorktreeMount.ParamsDefinition;
    rid: 'ri.action.snapshot-worktree-mount';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'snapshot-worktree-mount';

    signatures: snapshotWorktreeMount.Signatures;
  };
  apiName: 'snapshotWorktreeMount';
  type: 'action';
  unsanitizedApiName: 'snapshot-worktree-mount';
  osdkMetadata: typeof $osdkMetadata;
}

export const snapshotWorktreeMount: snapshotWorktreeMount = {
  apiName: 'snapshotWorktreeMount',
  type: 'action',
  unsanitizedApiName: 'snapshot-worktree-mount',
  osdkMetadata: $osdkMetadata,
};
