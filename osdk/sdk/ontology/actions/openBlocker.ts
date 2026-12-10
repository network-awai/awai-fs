import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace openBlocker {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    blockerId: {
      displayName: 'BlockerId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    decisionId: {
      displayName: 'DecisionId';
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
    status: {
      displayName: 'Status';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    summary: {
      displayName: 'Summary';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
  };

  /**
   * Record what stops a stage.
   */
  export interface Params {
    readonly blockerId?: ActionParam.PrimitiveType<'string'> | null;

    readonly decisionId?: ActionParam.PrimitiveType<'string'> | null;

    readonly stageId?: ActionParam.PrimitiveType<'string'> | null;

    readonly status?: ActionParam.PrimitiveType<'string'> | null;

    readonly summary?: ActionParam.PrimitiveType<'string'> | null;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Record what stops a stage.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: openBlocker.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<openBlocker.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Record what stops a stage.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"string">} [blockerId]
 * @param {ActionParam.PrimitiveType<"string">} [decisionId]
 * @param {ActionParam.PrimitiveType<"string">} [stageId]
 * @param {ActionParam.PrimitiveType<"string">} [status]
 * @param {ActionParam.PrimitiveType<"string">} [summary]
 */
export interface openBlocker extends ActionDefinition<openBlocker.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'openBlocker';
    description: 'Record what stops a stage.';
    displayName: 'Open Blocker';
    modifiedEntities: {
      PerfBlocker: {
        created: true;
        modified: false;
      };
    };
    parameters: openBlocker.ParamsDefinition;
    rid: 'ri.action.open-blocker';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'open-blocker';

    signatures: openBlocker.Signatures;
  };
  apiName: 'openBlocker';
  type: 'action';
  unsanitizedApiName: 'open-blocker';
  osdkMetadata: typeof $osdkMetadata;
}

export const openBlocker: openBlocker = {
  apiName: 'openBlocker',
  type: 'action',
  unsanitizedApiName: 'open-blocker',
  osdkMetadata: $osdkMetadata,
};
