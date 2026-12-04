import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace registerCiphertextPack {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    blockCount: {
      displayName: 'BlockCount';
      multiplicity: false;
      nullable: true;
      type: 'integer';
    };
    byteLength: {
      displayName: 'ByteLength';
      multiplicity: false;
      nullable: true;
      type: 'integer';
    };
    carVersion: {
      displayName: 'CarVersion';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    cidHash: {
      displayName: 'CidHash';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    maxBlockPlaintextBytes: {
      displayName: 'MaxBlockPlaintextBytes';
      multiplicity: false;
      nullable: true;
      type: 'integer';
    };
    packId: {
      displayName: 'PackId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    recordedAt: {
      displayName: 'RecordedAt';
      multiplicity: false;
      nullable: true;
      type: 'timestamp';
    };
    rootObjectId: {
      displayName: 'RootObjectId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    verified: {
      displayName: 'Verified';
      multiplicity: false;
      nullable: true;
      type: 'boolean';
    };
  };

  /**
   * Register a CARv1 ciphertext pack within WNFS admission limits.
   */
  export interface Params {
    readonly blockCount?: ActionParam.PrimitiveType<'integer'> | null;

    readonly byteLength?: ActionParam.PrimitiveType<'integer'> | null;

    readonly carVersion?: ActionParam.PrimitiveType<'string'> | null;

    readonly cidHash?: ActionParam.PrimitiveType<'string'> | null;

    readonly maxBlockPlaintextBytes?: ActionParam.PrimitiveType<'integer'> | null;

    readonly packId?: ActionParam.PrimitiveType<'string'> | null;

    readonly recordedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly rootObjectId?: ActionParam.PrimitiveType<'string'> | null;

    readonly verified?: ActionParam.PrimitiveType<'boolean'> | null;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Register a CARv1 ciphertext pack within WNFS admission limits.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: registerCiphertextPack.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<registerCiphertextPack.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Register a CARv1 ciphertext pack within WNFS admission limits.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"integer">} [blockCount]
 * @param {ActionParam.PrimitiveType<"integer">} [byteLength]
 * @param {ActionParam.PrimitiveType<"string">} [carVersion]
 * @param {ActionParam.PrimitiveType<"string">} [cidHash]
 * @param {ActionParam.PrimitiveType<"integer">} [maxBlockPlaintextBytes]
 * @param {ActionParam.PrimitiveType<"string">} [packId]
 * @param {ActionParam.PrimitiveType<"timestamp">} [recordedAt]
 * @param {ActionParam.PrimitiveType<"string">} [rootObjectId]
 * @param {ActionParam.PrimitiveType<"boolean">} [verified]
 */
export interface registerCiphertextPack extends ActionDefinition<registerCiphertextPack.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'registerCiphertextPack';
    description: 'Register a CARv1 ciphertext pack within WNFS admission limits.';
    displayName: 'Register Ciphertext Pack';
    modifiedEntities: {
      CiphertextPack: {
        created: true;
        modified: false;
      };
    };
    parameters: registerCiphertextPack.ParamsDefinition;
    rid: 'ri.action.register-ciphertext-pack';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'register-ciphertext-pack';

    signatures: registerCiphertextPack.Signatures;
  };
  apiName: 'registerCiphertextPack';
  type: 'action';
  unsanitizedApiName: 'register-ciphertext-pack';
  osdkMetadata: typeof $osdkMetadata;
}

export const registerCiphertextPack: registerCiphertextPack = {
  apiName: 'registerCiphertextPack',
  type: 'action',
  unsanitizedApiName: 'register-ciphertext-pack',
  osdkMetadata: $osdkMetadata,
};
