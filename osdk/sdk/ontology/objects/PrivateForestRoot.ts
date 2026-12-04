import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { CiphertextPack } from './CiphertextPack.js';
import type { CustodyEnvelope } from './CustodyEnvelope.js';
import type {
  PropertyKeys as $PropertyKeys,
  ObjectTypeDefinition as $ObjectTypeDefinition,
  ObjectMetadata as $ObjectMetadata,
} from '@osdk/client';
import type {
  ObjectSet as $ObjectSet,
  Osdk as $Osdk,
  OsdkObject as $OsdkObject,
  PropertyValueWireToClient as $PropType,
  SingleLinkAccessor as $SingleLinkAccessor,
} from '@osdk/client';

export namespace PrivateForestRoot {
  export type PropertyKeys =
    'blockCount' | 'cidHash' | 'nonceBytes' | 'ownerDid' | 'rootCid' | 'rootObjectId' | 'sealedAt' | 'wnfsSpecVersion';

  export interface Links {
    readonly ciphertextPacks: CiphertextPack.ObjectSet;
    readonly custodyEnvelopes: CustodyEnvelope.ObjectSet;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'BlockCount'
     */
    readonly blockCount: $PropType['integer'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'CidHash'
     */
    readonly cidHash: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'NonceBytes'
     */
    readonly nonceBytes: $PropType['integer'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'OwnerDid'
     */
    readonly ownerDid: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RootCid'
     */
    readonly rootCid: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RootObjectId'
     */
    readonly rootObjectId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'SealedAt'
     */
    readonly sealedAt: $PropType['timestamp'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'WnfsSpecVersion'
     */
    readonly wnfsSpecVersion: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<PrivateForestRoot, PrivateForestRoot.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PrivateForestRoot.Props = keyof PrivateForestRoot.Props,
  > = $Osdk.Instance<PrivateForestRoot, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PrivateForestRoot.Props = keyof PrivateForestRoot.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface PrivateForestRoot extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'PrivateForestRoot';
  primaryKeyApiName: 'rootObjectId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: PrivateForestRoot.ObjectSet;
    props: PrivateForestRoot.Props;
    linksType: PrivateForestRoot.Links;
    strictProps: PrivateForestRoot.StrictProps;
    requiredProps: 'rootObjectId';
    apiName: 'PrivateForestRoot';
    description: 'WNFS 0.3.0 private forest root commitment (24-byte XChaCha nonces only; SHA-256 default CID hash).';
    displayName: 'Private Forest Root';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      ciphertextPacks: $ObjectMetadata.Link<CiphertextPack, true>;
      custodyEnvelopes: $ObjectMetadata.Link<CustodyEnvelope, true>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'rootObjectId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'BlockCount'
       */
      blockCount: $PropertyDef<'integer', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'CidHash'
       */
      cidHash: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'NonceBytes'
       */
      nonceBytes: $PropertyDef<'integer', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'OwnerDid'
       */
      ownerDid: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RootCid'
       */
      rootCid: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RootObjectId'
       */
      rootObjectId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'SealedAt'
       */
      sealedAt: $PropertyDef<'timestamp', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'WnfsSpecVersion'
       */
      wnfsSpecVersion: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.PrivateForestRoot';
    status: 'ACTIVE';
    titleProperty: 'rootCid';
    type: 'object';
    visibility: undefined;
  };
}

export const PrivateForestRoot = {
  type: 'object',
  apiName: 'PrivateForestRoot',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'rootObjectId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.PrivateForestRoot',
  },
} satisfies PrivateForestRoot & { internalDoNotUseMetadata: { rid: string } } as PrivateForestRoot;
