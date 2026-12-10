import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace recordPerfMetric {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    metricId: {
      displayName: 'MetricId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    name: {
      displayName: 'Name';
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
    samples: {
      displayName: 'Samples';
      multiplicity: false;
      nullable: true;
      type: 'integer';
    };
    unit: {
      displayName: 'Unit';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    value: {
      displayName: 'Value';
      multiplicity: false;
      nullable: true;
      type: 'double';
    };
    valueState: {
      displayName: 'ValueState';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
  };

  /**
   * Record one value of a measurement.
   */
  export interface Params {
    readonly metricId?: ActionParam.PrimitiveType<'string'> | null;

    readonly name?: ActionParam.PrimitiveType<'string'> | null;

    readonly runId?: ActionParam.PrimitiveType<'string'> | null;

    readonly samples?: ActionParam.PrimitiveType<'integer'> | null;

    readonly unit?: ActionParam.PrimitiveType<'string'> | null;

    readonly value?: ActionParam.PrimitiveType<'double'> | null;

    readonly valueState?: ActionParam.PrimitiveType<'string'> | null;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Record one value of a measurement.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: recordPerfMetric.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<recordPerfMetric.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Record one value of a measurement.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"string">} [metricId]
 * @param {ActionParam.PrimitiveType<"string">} [name]
 * @param {ActionParam.PrimitiveType<"string">} [runId]
 * @param {ActionParam.PrimitiveType<"integer">} [samples]
 * @param {ActionParam.PrimitiveType<"string">} [unit]
 * @param {ActionParam.PrimitiveType<"double">} [value]
 * @param {ActionParam.PrimitiveType<"string">} [valueState]
 */
export interface recordPerfMetric extends ActionDefinition<recordPerfMetric.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'recordPerfMetric';
    description: 'Record one value of a measurement.';
    displayName: 'Record Perf Metric';
    modifiedEntities: {
      PerfMetric: {
        created: true;
        modified: false;
      };
    };
    parameters: recordPerfMetric.ParamsDefinition;
    rid: 'ri.action.record-perf-metric';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'record-perf-metric';

    signatures: recordPerfMetric.Signatures;
  };
  apiName: 'recordPerfMetric';
  type: 'action';
  unsanitizedApiName: 'record-perf-metric';
  osdkMetadata: typeof $osdkMetadata;
}

export const recordPerfMetric: recordPerfMetric = {
  apiName: 'recordPerfMetric',
  type: 'action',
  unsanitizedApiName: 'record-perf-metric',
  osdkMetadata: $osdkMetadata,
};
