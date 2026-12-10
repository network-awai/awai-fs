import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace setBottleneck {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    bottleneckId: {
      displayName: 'BottleneckId';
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
    stageId: {
      displayName: 'StageId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
  };

  /**
   * Name the step that took the most time in a run.
   */
  export interface Params {
    readonly bottleneckId?: ActionParam.PrimitiveType<'string'> | null;

    readonly name?: ActionParam.PrimitiveType<'string'> | null;

    readonly runId?: ActionParam.PrimitiveType<'string'> | null;

    readonly stageId?: ActionParam.PrimitiveType<'string'> | null;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Name the step that took the most time in a run.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: setBottleneck.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<setBottleneck.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Name the step that took the most time in a run.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"string">} [bottleneckId]
 * @param {ActionParam.PrimitiveType<"string">} [name]
 * @param {ActionParam.PrimitiveType<"string">} [runId]
 * @param {ActionParam.PrimitiveType<"string">} [stageId]
 */
export interface setBottleneck extends ActionDefinition<setBottleneck.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'setBottleneck';
    description: 'Name the step that took the most time in a run.';
    displayName: 'Set Bottleneck';
    modifiedEntities: {
      PerfBottleneck: {
        created: true;
        modified: false;
      };
    };
    parameters: setBottleneck.ParamsDefinition;
    rid: 'ri.action.set-bottleneck';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'set-bottleneck';

    signatures: setBottleneck.Signatures;
  };
  apiName: 'setBottleneck';
  type: 'action';
  unsanitizedApiName: 'set-bottleneck';
  osdkMetadata: typeof $osdkMetadata;
}

export const setBottleneck: setBottleneck = {
  apiName: 'setBottleneck',
  type: 'action',
  unsanitizedApiName: 'set-bottleneck',
  osdkMetadata: $osdkMetadata,
};
