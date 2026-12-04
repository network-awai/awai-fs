import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace sealForestRoot {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    blockCount: {
      displayName: 'BlockCount';
      multiplicity: false;
      nullable: true;
      type: 'integer';
    };
    cidHash: {
      displayName: 'CidHash';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    nonceBytes: {
      displayName: 'NonceBytes';
      multiplicity: false;
      nullable: true;
      type: 'integer';
    };
    ownerDid: {
      displayName: 'OwnerDid';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    rootCid: {
      displayName: 'RootCid';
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
    wnfsSpecVersion: {
      displayName: 'WnfsSpecVersion';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
  };

  /**
   * Record a WNFS private forest root with 24-byte nonce and verified CID hash metadata.
   */
  export interface Params {
    readonly blockCount?: ActionParam.PrimitiveType<'integer'> | null;

    readonly cidHash?: ActionParam.PrimitiveType<'string'> | null;

    readonly nonceBytes?: ActionParam.PrimitiveType<'integer'> | null;

    readonly ownerDid?: ActionParam.PrimitiveType<'string'> | null;

    readonly rootCid?: ActionParam.PrimitiveType<'string'> | null;

    readonly rootObjectId?: ActionParam.PrimitiveType<'string'> | null;

    readonly sealedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly wnfsSpecVersion?: ActionParam.PrimitiveType<'string'> | null;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Record a WNFS private forest root with 24-byte nonce and verified CID hash metadata.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: sealForestRoot.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<sealForestRoot.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Record a WNFS private forest root with 24-byte nonce and verified CID hash metadata.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"integer">} [blockCount]
 * @param {ActionParam.PrimitiveType<"string">} [cidHash]
 * @param {ActionParam.PrimitiveType<"integer">} [nonceBytes]
 * @param {ActionParam.PrimitiveType<"string">} [ownerDid]
 * @param {ActionParam.PrimitiveType<"string">} [rootCid]
 * @param {ActionParam.PrimitiveType<"string">} [rootObjectId]
 * @param {ActionParam.PrimitiveType<"timestamp">} [sealedAt]
 * @param {ActionParam.PrimitiveType<"string">} [wnfsSpecVersion]
 */
export interface sealForestRoot extends ActionDefinition<sealForestRoot.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'sealForestRoot';
    description: 'Record a WNFS private forest root with 24-byte nonce and verified CID hash metadata.';
    displayName: 'Seal Forest Root';
    modifiedEntities: {
      PrivateForestRoot: {
        created: true;
        modified: false;
      };
    };
    parameters: sealForestRoot.ParamsDefinition;
    rid: 'ri.action.seal-forest-root';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'seal-forest-root';

    signatures: sealForestRoot.Signatures;
  };
  apiName: 'sealForestRoot';
  type: 'action';
  unsanitizedApiName: 'seal-forest-root';
  osdkMetadata: typeof $osdkMetadata;
}

export const sealForestRoot: sealForestRoot = {
  apiName: 'sealForestRoot',
  type: 'action',
  unsanitizedApiName: 'seal-forest-root',
  osdkMetadata: $osdkMetadata,
};
