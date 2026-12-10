import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace recordBenchRun {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    command: {
      displayName: 'Command';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    commitSha: {
      displayName: 'CommitSha';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    measuredAt: {
      displayName: 'MeasuredAt';
      multiplicity: false;
      nullable: true;
      type: 'timestamp';
    };
    resultPath: {
      displayName: 'ResultPath';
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
    stageId: {
      displayName: 'StageId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
  };

  /**
   * Record a measurement.
   */
  export interface Params {
    readonly command?: ActionParam.PrimitiveType<'string'> | null;

    readonly commitSha?: ActionParam.PrimitiveType<'string'> | null;

    readonly measuredAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly resultPath?: ActionParam.PrimitiveType<'string'> | null;

    readonly runId?: ActionParam.PrimitiveType<'string'> | null;

    readonly stageId?: ActionParam.PrimitiveType<'string'> | null;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Record a measurement.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: recordBenchRun.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<recordBenchRun.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Record a measurement.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"string">} [command]
 * @param {ActionParam.PrimitiveType<"string">} [commitSha]
 * @param {ActionParam.PrimitiveType<"timestamp">} [measuredAt]
 * @param {ActionParam.PrimitiveType<"string">} [resultPath]
 * @param {ActionParam.PrimitiveType<"string">} [runId]
 * @param {ActionParam.PrimitiveType<"string">} [stageId]
 */
export interface recordBenchRun extends ActionDefinition<recordBenchRun.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'recordBenchRun';
    description: 'Record a measurement.';
    displayName: 'Record Bench Run';
    modifiedEntities: {
      BenchRun: {
        created: true;
        modified: false;
      };
    };
    parameters: recordBenchRun.ParamsDefinition;
    rid: 'ri.action.record-bench-run';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'record-bench-run';

    signatures: recordBenchRun.Signatures;
  };
  apiName: 'recordBenchRun';
  type: 'action';
  unsanitizedApiName: 'record-bench-run';
  osdkMetadata: typeof $osdkMetadata;
}

export const recordBenchRun: recordBenchRun = {
  apiName: 'recordBenchRun',
  type: 'action',
  unsanitizedApiName: 'record-bench-run',
  osdkMetadata: $osdkMetadata,
};
