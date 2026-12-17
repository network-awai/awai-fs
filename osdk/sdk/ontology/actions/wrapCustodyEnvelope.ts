import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace wrapCustodyEnvelope {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    callerSuppliedRoot: {
      displayName: 'CallerSuppliedRoot';
      multiplicity: false;
      nullable: true;
      type: 'boolean';
    };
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
    envelopeId: {
      displayName: 'EnvelopeId';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    executionMode: {
      displayName: 'ExecutionMode';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    expiresAt: {
      displayName: 'ExpiresAt';
      multiplicity: false;
      nullable: true;
      type: 'timestamp';
    };
    governanceStatus: {
      displayName: 'GovernanceStatus';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    hybridMode: {
      displayName: 'HybridMode';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    kotobaEnvelopeVersion: {
      displayName: 'KotobaEnvelopeVersion';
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
    rootObjectId: {
      displayName: 'RootObjectId';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    sealedAt: {
      displayName: 'SealedAt';
      multiplicity: false;
      nullable: true;
      type: 'timestamp';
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
   * Create a Kotoba hybrid custody envelope wrapping an existing forest root with explicit caller-supplied root.
   */
  export interface Params {
    readonly callerSuppliedRoot?: ActionParam.PrimitiveType<'boolean'> | null;

    readonly canonicalTargetId?: ActionParam.PrimitiveType<'string'> | null;

    readonly createdAt: ActionParam.PrimitiveType<'timestamp'>;

    readonly egressPermitted: ActionParam.PrimitiveType<'boolean'>;

    readonly envelopeId: ActionParam.PrimitiveType<'string'>;

    readonly executionMode: ActionParam.PrimitiveType<'string'>;

    readonly expiresAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly governanceStatus: ActionParam.PrimitiveType<'string'>;

    readonly hybridMode: ActionParam.PrimitiveType<'string'>;

    readonly kotobaEnvelopeVersion: ActionParam.PrimitiveType<'string'>;

    readonly ontologyVerificationState?: ActionParam.PrimitiveType<'string'> | null;

    readonly repositoryAnchorId?: ActionParam.PrimitiveType<'string'> | null;

    readonly rootObjectId: ActionParam.PrimitiveType<'string'>;

    readonly sealedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly updatedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly validationDigest: ActionParam.PrimitiveType<'string'>;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Create a Kotoba hybrid custody envelope wrapping an existing forest root with explicit caller-supplied root.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: wrapCustodyEnvelope.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<wrapCustodyEnvelope.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Create a Kotoba hybrid custody envelope wrapping an existing forest root with explicit caller-supplied root.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"boolean">} [callerSuppliedRoot]
 * @param {ActionParam.PrimitiveType<"string">} [canonicalTargetId]
 * @param {ActionParam.PrimitiveType<"timestamp">} createdAt
 * @param {ActionParam.PrimitiveType<"boolean">} egressPermitted
 * @param {ActionParam.PrimitiveType<"string">} envelopeId
 * @param {ActionParam.PrimitiveType<"string">} executionMode
 * @param {ActionParam.PrimitiveType<"timestamp">} [expiresAt]
 * @param {ActionParam.PrimitiveType<"string">} governanceStatus
 * @param {ActionParam.PrimitiveType<"string">} hybridMode
 * @param {ActionParam.PrimitiveType<"string">} kotobaEnvelopeVersion
 * @param {ActionParam.PrimitiveType<"string">} [ontologyVerificationState]
 * @param {ActionParam.PrimitiveType<"string">} [repositoryAnchorId]
 * @param {ActionParam.PrimitiveType<"string">} rootObjectId
 * @param {ActionParam.PrimitiveType<"timestamp">} [sealedAt]
 * @param {ActionParam.PrimitiveType<"timestamp">} [updatedAt]
 * @param {ActionParam.PrimitiveType<"string">} validationDigest
 */
export interface wrapCustodyEnvelope extends ActionDefinition<wrapCustodyEnvelope.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'wrapCustodyEnvelope';
    description: 'Create a Kotoba hybrid custody envelope wrapping an existing forest root with explicit caller-supplied root.';
    displayName: 'Wrap Custody Envelope';
    modifiedEntities: {
      CustodyEnvelope: {
        created: true;
        modified: false;
      };
    };
    parameters: wrapCustodyEnvelope.ParamsDefinition;
    rid: 'ri.action.wrap-custody-envelope';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'wrap-custody-envelope';

    signatures: wrapCustodyEnvelope.Signatures;
  };
  apiName: 'wrapCustodyEnvelope';
  type: 'action';
  unsanitizedApiName: 'wrap-custody-envelope';
  osdkMetadata: typeof $osdkMetadata;
}

export const wrapCustodyEnvelope: wrapCustodyEnvelope = {
  apiName: 'wrapCustodyEnvelope',
  type: 'action',
  unsanitizedApiName: 'wrap-custody-envelope',
  osdkMetadata: $osdkMetadata,
};
