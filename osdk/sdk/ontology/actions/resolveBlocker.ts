import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { PerfBlocker } from '../objects/PerfBlocker.js';

export namespace resolveBlocker {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    decisionId: {
      displayName: 'DecisionId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    objectToModifyParameter: {
      displayName: 'Modify object';
      multiplicity: false;
      nullable: false;
      type: ActionMetadata.DataType.Object<PerfBlocker>;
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
   * Close a blocker with the decision that resolved it.
   */
  export interface Params {
    readonly decisionId?: ActionParam.PrimitiveType<'string'> | null;

    readonly objectToModifyParameter: ActionParam.ObjectType<PerfBlocker>;

    readonly stageId?: ActionParam.PrimitiveType<'string'> | null;

    readonly status?: ActionParam.PrimitiveType<'string'> | null;

    readonly summary?: ActionParam.PrimitiveType<'string'> | null;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Close a blocker with the decision that resolved it.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: resolveBlocker.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<resolveBlocker.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Close a blocker with the decision that resolved it.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"string">} [decisionId]
 * @param {ActionParam.ObjectType<PerfBlocker>} objectToModifyParameter
 * @param {ActionParam.PrimitiveType<"string">} [stageId]
 * @param {ActionParam.PrimitiveType<"string">} [status]
 * @param {ActionParam.PrimitiveType<"string">} [summary]
 */
export interface resolveBlocker extends ActionDefinition<resolveBlocker.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'resolveBlocker';
    description: 'Close a blocker with the decision that resolved it.';
    displayName: 'Resolve Blocker';
    modifiedEntities: {
      PerfBlocker: {
        created: false;
        modified: true;
      };
    };
    parameters: resolveBlocker.ParamsDefinition;
    rid: 'ri.action.resolve-blocker';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'resolve-blocker';

    signatures: resolveBlocker.Signatures;
  };
  apiName: 'resolveBlocker';
  type: 'action';
  unsanitizedApiName: 'resolve-blocker';
  osdkMetadata: typeof $osdkMetadata;
}

export const resolveBlocker: resolveBlocker = {
  apiName: 'resolveBlocker',
  type: 'action',
  unsanitizedApiName: 'resolve-blocker',
  osdkMetadata: $osdkMetadata,
};
