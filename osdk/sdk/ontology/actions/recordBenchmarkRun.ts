import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace recordBenchmarkRun {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    canonicalTargetId: {
      displayName: 'CanonicalTargetId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    corpusSize: {
      displayName: 'CorpusSize';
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
    graphSearchMs: {
      displayName: 'GraphSearchMs';
      multiplicity: false;
      nullable: true;
      type: 'double';
    };
    graphUpdateMs: {
      displayName: 'GraphUpdateMs';
      multiplicity: false;
      nullable: true;
      type: 'double';
    };
    ontologyVerificationState: {
      displayName: 'OntologyVerificationState';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    readDurationMs: {
      displayName: 'ReadDurationMs';
      multiplicity: false;
      nullable: true;
      type: 'double';
    };
    repositoryAnchorId: {
      displayName: 'RepositoryAnchorId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    runDate: {
      displayName: 'RunDate';
      multiplicity: false;
      nullable: false;
      type: 'timestamp';
    };
    runId: {
      displayName: 'RunId';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    sealDurationMs: {
      displayName: 'SealDurationMs';
      multiplicity: false;
      nullable: false;
      type: 'double';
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
   * Record a new benchmark run with seal, read, and graph timing metrics from the bench harness.
   */
  export interface Params {
    readonly canonicalTargetId?: ActionParam.PrimitiveType<'string'> | null;

    readonly corpusSize: ActionParam.PrimitiveType<'string'>;

    readonly createdAt: ActionParam.PrimitiveType<'timestamp'>;

    readonly egressPermitted: ActionParam.PrimitiveType<'boolean'>;

    readonly executionMode: ActionParam.PrimitiveType<'string'>;

    readonly governanceStatus: ActionParam.PrimitiveType<'string'>;

    readonly graphSearchMs?: ActionParam.PrimitiveType<'double'> | null;

    readonly graphUpdateMs?: ActionParam.PrimitiveType<'double'> | null;

    readonly ontologyVerificationState?: ActionParam.PrimitiveType<'string'> | null;

    readonly readDurationMs?: ActionParam.PrimitiveType<'double'> | null;

    readonly repositoryAnchorId?: ActionParam.PrimitiveType<'string'> | null;

    readonly runDate: ActionParam.PrimitiveType<'timestamp'>;

    readonly runId: ActionParam.PrimitiveType<'string'>;

    readonly sealDurationMs: ActionParam.PrimitiveType<'double'>;

    readonly updatedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly validationDigest: ActionParam.PrimitiveType<'string'>;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Record a new benchmark run with seal, read, and graph timing metrics from the bench harness.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: recordBenchmarkRun.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<recordBenchmarkRun.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Record a new benchmark run with seal, read, and graph timing metrics from the bench harness.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"string">} [canonicalTargetId]
 * @param {ActionParam.PrimitiveType<"string">} corpusSize
 * @param {ActionParam.PrimitiveType<"timestamp">} createdAt
 * @param {ActionParam.PrimitiveType<"boolean">} egressPermitted
 * @param {ActionParam.PrimitiveType<"string">} executionMode
 * @param {ActionParam.PrimitiveType<"string">} governanceStatus
 * @param {ActionParam.PrimitiveType<"double">} [graphSearchMs]
 * @param {ActionParam.PrimitiveType<"double">} [graphUpdateMs]
 * @param {ActionParam.PrimitiveType<"string">} [ontologyVerificationState]
 * @param {ActionParam.PrimitiveType<"double">} [readDurationMs]
 * @param {ActionParam.PrimitiveType<"string">} [repositoryAnchorId]
 * @param {ActionParam.PrimitiveType<"timestamp">} runDate
 * @param {ActionParam.PrimitiveType<"string">} runId
 * @param {ActionParam.PrimitiveType<"double">} sealDurationMs
 * @param {ActionParam.PrimitiveType<"timestamp">} [updatedAt]
 * @param {ActionParam.PrimitiveType<"string">} validationDigest
 */
export interface recordBenchmarkRun extends ActionDefinition<recordBenchmarkRun.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'recordBenchmarkRun';
    description: 'Record a new benchmark run with seal, read, and graph timing metrics from the bench harness.';
    displayName: 'Record Benchmark Run';
    modifiedEntities: {
      BenchmarkRun: {
        created: true;
        modified: false;
      };
    };
    parameters: recordBenchmarkRun.ParamsDefinition;
    rid: 'ri.action.record-benchmark-run';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'record-benchmark-run';

    signatures: recordBenchmarkRun.Signatures;
  };
  apiName: 'recordBenchmarkRun';
  type: 'action';
  unsanitizedApiName: 'record-benchmark-run';
  osdkMetadata: typeof $osdkMetadata;
}

export const recordBenchmarkRun: recordBenchmarkRun = {
  apiName: 'recordBenchmarkRun',
  type: 'action',
  unsanitizedApiName: 'record-benchmark-run',
  osdkMetadata: $osdkMetadata,
};
