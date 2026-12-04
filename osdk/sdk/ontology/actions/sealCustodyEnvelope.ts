import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace sealCustodyEnvelope {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    callerSuppliedRoot: {
      displayName: 'CallerSuppliedRoot';
      multiplicity: false;
      nullable: true;
      type: 'boolean';
    };
    envelopeFormat: {
      displayName: 'EnvelopeFormat';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    envelopeId: {
      displayName: 'EnvelopeId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    implicitRollbackAllowed: {
      displayName: 'ImplicitRollbackAllowed';
      multiplicity: false;
      nullable: true;
      type: 'boolean';
    };
    ownerDid: {
      displayName: 'OwnerDid';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    rootObjectId: {
      displayName: 'RootObjectId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    sealedAt: {
      displayName: 'SealedAt';
      multiplicity: false;
      nullable: true;
      type: 'timestamp';
    };
  };

  /**
   * Wrap a caller-supplied root capability in an external Kotoba envelope without implicit rollback.
   */
  export interface Params {
    readonly callerSuppliedRoot?: ActionParam.PrimitiveType<'boolean'> | null;

    readonly envelopeFormat?: ActionParam.PrimitiveType<'string'> | null;

    readonly envelopeId?: ActionParam.PrimitiveType<'string'> | null;

    readonly implicitRollbackAllowed?: ActionParam.PrimitiveType<'boolean'> | null;

    readonly ownerDid?: ActionParam.PrimitiveType<'string'> | null;

    readonly rootObjectId?: ActionParam.PrimitiveType<'string'> | null;

    readonly sealedAt?: ActionParam.PrimitiveType<'timestamp'> | null;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Wrap a caller-supplied root capability in an external Kotoba envelope without implicit rollback.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: sealCustodyEnvelope.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<sealCustodyEnvelope.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Wrap a caller-supplied root capability in an external Kotoba envelope without implicit rollback.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"boolean">} [callerSuppliedRoot]
 * @param {ActionParam.PrimitiveType<"string">} [envelopeFormat]
 * @param {ActionParam.PrimitiveType<"string">} [envelopeId]
 * @param {ActionParam.PrimitiveType<"boolean">} [implicitRollbackAllowed]
 * @param {ActionParam.PrimitiveType<"string">} [ownerDid]
 * @param {ActionParam.PrimitiveType<"string">} [rootObjectId]
 * @param {ActionParam.PrimitiveType<"timestamp">} [sealedAt]
 */
export interface sealCustodyEnvelope extends ActionDefinition<sealCustodyEnvelope.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'sealCustodyEnvelope';
    description: 'Wrap a caller-supplied root capability in an external Kotoba envelope without implicit rollback.';
    displayName: 'Seal Custody Envelope';
    modifiedEntities: {
      CustodyEnvelope: {
        created: true;
        modified: false;
      };
    };
    parameters: sealCustodyEnvelope.ParamsDefinition;
    rid: 'ri.action.seal-custody-envelope';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'seal-custody-envelope';

    signatures: sealCustodyEnvelope.Signatures;
  };
  apiName: 'sealCustodyEnvelope';
  type: 'action';
  unsanitizedApiName: 'seal-custody-envelope';
  osdkMetadata: typeof $osdkMetadata;
}

export const sealCustodyEnvelope: sealCustodyEnvelope = {
  apiName: 'sealCustodyEnvelope',
  type: 'action',
  unsanitizedApiName: 'seal-custody-envelope',
  osdkMetadata: $osdkMetadata,
};
