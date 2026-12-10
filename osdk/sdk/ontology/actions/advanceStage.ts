import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { PerfStage } from '../objects/PerfStage.js';

export namespace advanceStage {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    acceptedRunId: {
      displayName: 'AcceptedRunId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    linearIssue: {
      displayName: 'LinearIssue';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    mergedPullRequest: {
      displayName: 'MergedPullRequest';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    objectToModifyParameter: {
      displayName: 'Modify object';
      multiplicity: false;
      nullable: false;
      type: ActionMetadata.DataType.Object<PerfStage>;
    };
    status: {
      displayName: 'Status';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    title: {
      displayName: 'Title';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
  };

  /**
   * Accept a stage; perf-control refuses it without a passing measurement and a merged pull request.
   */
  export interface Params {
    readonly acceptedRunId?: ActionParam.PrimitiveType<'string'> | null;

    readonly linearIssue?: ActionParam.PrimitiveType<'string'> | null;

    readonly mergedPullRequest?: ActionParam.PrimitiveType<'string'> | null;

    readonly objectToModifyParameter: ActionParam.ObjectType<PerfStage>;

    readonly status?: ActionParam.PrimitiveType<'string'> | null;

    readonly title?: ActionParam.PrimitiveType<'string'> | null;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Accept a stage; perf-control refuses it without a passing measurement and a merged pull request.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: advanceStage.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<advanceStage.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Accept a stage; perf-control refuses it without a passing measurement and a merged pull request.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"string">} [acceptedRunId]
 * @param {ActionParam.PrimitiveType<"string">} [linearIssue]
 * @param {ActionParam.PrimitiveType<"string">} [mergedPullRequest]
 * @param {ActionParam.ObjectType<PerfStage>} objectToModifyParameter
 * @param {ActionParam.PrimitiveType<"string">} [status]
 * @param {ActionParam.PrimitiveType<"string">} [title]
 */
export interface advanceStage extends ActionDefinition<advanceStage.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'advanceStage';
    description: 'Accept a stage; perf-control refuses it without a passing measurement and a merged pull request.';
    displayName: 'Advance Stage';
    modifiedEntities: {
      PerfStage: {
        created: false;
        modified: true;
      };
    };
    parameters: advanceStage.ParamsDefinition;
    rid: 'ri.action.advance-stage';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'advance-stage';

    signatures: advanceStage.Signatures;
  };
  apiName: 'advanceStage';
  type: 'action';
  unsanitizedApiName: 'advance-stage';
  osdkMetadata: typeof $osdkMetadata;
}

export const advanceStage: advanceStage = {
  apiName: 'advanceStage',
  type: 'action',
  unsanitizedApiName: 'advance-stage',
  osdkMetadata: $osdkMetadata,
};
