import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace validateHashOracle {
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
    hashAlgorithm: {
      displayName: 'HashAlgorithm';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    isRuntimeDependency: {
      displayName: 'IsRuntimeDependency';
      multiplicity: false;
      nullable: true;
      type: 'boolean';
    };
    lastValidatedAt: {
      displayName: 'LastValidatedAt';
      multiplicity: false;
      nullable: true;
      type: 'timestamp';
    };
    ontologyVerificationState: {
      displayName: 'OntologyVerificationState';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    oracleId: {
      displayName: 'OracleId';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    oracleLanguage: {
      displayName: 'OracleLanguage';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    pinnedRevision: {
      displayName: 'PinnedRevision';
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
   * Re-run hash oracle validation against the synthetic corpus and update lastValidatedAt.
   */
  export interface Params {
    readonly canonicalTargetId?: ActionParam.PrimitiveType<'string'> | null;

    readonly createdAt: ActionParam.PrimitiveType<'timestamp'>;

    readonly egressPermitted: ActionParam.PrimitiveType<'boolean'>;

    readonly executionMode: ActionParam.PrimitiveType<'string'>;

    readonly governanceStatus: ActionParam.PrimitiveType<'string'>;

    readonly hashAlgorithm: ActionParam.PrimitiveType<'string'>;

    readonly isRuntimeDependency?: ActionParam.PrimitiveType<'boolean'> | null;

    readonly lastValidatedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly ontologyVerificationState?: ActionParam.PrimitiveType<'string'> | null;

    readonly oracleId: ActionParam.PrimitiveType<'string'>;

    readonly oracleLanguage: ActionParam.PrimitiveType<'string'>;

    readonly pinnedRevision: ActionParam.PrimitiveType<'string'>;

    readonly repositoryAnchorId?: ActionParam.PrimitiveType<'string'> | null;

    readonly runId?: ActionParam.PrimitiveType<'string'> | null;

    readonly updatedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly validationDigest: ActionParam.PrimitiveType<'string'>;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Re-run hash oracle validation against the synthetic corpus and update lastValidatedAt.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: validateHashOracle.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<validateHashOracle.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Re-run hash oracle validation against the synthetic corpus and update lastValidatedAt.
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
 * @param {ActionParam.PrimitiveType<"string">} hashAlgorithm
 * @param {ActionParam.PrimitiveType<"boolean">} [isRuntimeDependency]
 * @param {ActionParam.PrimitiveType<"timestamp">} [lastValidatedAt]
 * @param {ActionParam.PrimitiveType<"string">} [ontologyVerificationState]
 * @param {ActionParam.PrimitiveType<"string">} oracleId
 * @param {ActionParam.PrimitiveType<"string">} oracleLanguage
 * @param {ActionParam.PrimitiveType<"string">} pinnedRevision
 * @param {ActionParam.PrimitiveType<"string">} [repositoryAnchorId]
 * @param {ActionParam.PrimitiveType<"string">} [runId]
 * @param {ActionParam.PrimitiveType<"timestamp">} [updatedAt]
 * @param {ActionParam.PrimitiveType<"string">} validationDigest
 */
export interface validateHashOracle extends ActionDefinition<validateHashOracle.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'validateHashOracle';
    description: 'Re-run hash oracle validation against the synthetic corpus and update lastValidatedAt.';
    displayName: 'Validate Hash Oracle';
    modifiedEntities: {
      HashOracle: {
        created: true;
        modified: false;
      };
    };
    parameters: validateHashOracle.ParamsDefinition;
    rid: 'ri.action.validate-hash-oracle';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'validate-hash-oracle';

    signatures: validateHashOracle.Signatures;
  };
  apiName: 'validateHashOracle';
  type: 'action';
  unsanitizedApiName: 'validate-hash-oracle';
  osdkMetadata: typeof $osdkMetadata;
}

export const validateHashOracle: validateHashOracle = {
  apiName: 'validateHashOracle',
  type: 'action',
  unsanitizedApiName: 'validate-hash-oracle',
  osdkMetadata: $osdkMetadata,
};
