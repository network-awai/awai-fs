import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { PrivateForestRoot } from './PrivateForestRoot.js';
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

export namespace CustodyEnvelope {
  export type PropertyKeys =
    | 'callerSuppliedRoot'
    | 'envelopeFormat'
    | 'envelopeId'
    | 'implicitRollbackAllowed'
    | 'ownerDid'
    | 'rootObjectId'
    | 'sealedAt';

  export interface Links {
    readonly forestRoot: $SingleLinkAccessor<PrivateForestRoot>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'CallerSuppliedRoot'
     */
    readonly callerSuppliedRoot: $PropType['boolean'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'EnvelopeFormat'
     */
    readonly envelopeFormat: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'EnvelopeId'
     */
    readonly envelopeId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'ImplicitRollbackAllowed'
     */
    readonly implicitRollbackAllowed: $PropType['boolean'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'OwnerDid'
     */
    readonly ownerDid: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RootObjectId'
     */
    readonly rootObjectId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'SealedAt'
     */
    readonly sealedAt: $PropType['timestamp'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<CustodyEnvelope, CustodyEnvelope.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof CustodyEnvelope.Props = keyof CustodyEnvelope.Props,
  > = $Osdk.Instance<CustodyEnvelope, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof CustodyEnvelope.Props = keyof CustodyEnvelope.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface CustodyEnvelope extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'CustodyEnvelope';
  primaryKeyApiName: 'envelopeId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: CustodyEnvelope.ObjectSet;
    props: CustodyEnvelope.Props;
    linksType: CustodyEnvelope.Links;
    strictProps: CustodyEnvelope.StrictProps;
    requiredProps: 'envelopeId';
    apiName: 'CustodyEnvelope';
    description: 'External Kotoba hybrid envelope wrapping WNFS root capability with explicit caller-supplied root and no implicit rollback.';
    displayName: 'Custody Envelope';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      forestRoot: $ObjectMetadata.Link<PrivateForestRoot, false>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'envelopeId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'CallerSuppliedRoot'
       */
      callerSuppliedRoot: $PropertyDef<'boolean', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'EnvelopeFormat'
       */
      envelopeFormat: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'EnvelopeId'
       */
      envelopeId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ImplicitRollbackAllowed'
       */
      implicitRollbackAllowed: $PropertyDef<'boolean', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'OwnerDid'
       */
      ownerDid: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RootObjectId'
       */
      rootObjectId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'SealedAt'
       */
      sealedAt: $PropertyDef<'timestamp', 'nullable', 'single'>;
    };
    rid: 'ri.CustodyEnvelope';
    status: 'ACTIVE';
    titleProperty: 'envelopeFormat';
    type: 'object';
    visibility: undefined;
  };
}

export const CustodyEnvelope = {
  type: 'object',
  apiName: 'CustodyEnvelope',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'envelopeId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.CustodyEnvelope',
  },
} satisfies CustodyEnvelope & { internalDoNotUseMetadata: { rid: string } } as CustodyEnvelope;
