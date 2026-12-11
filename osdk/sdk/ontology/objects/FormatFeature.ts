import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { StorageFormat } from './StorageFormat.js';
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

export namespace FormatFeature {
  export type PropertyKeys = 'detail' | 'feature' | 'featureId' | 'formatId' | 'source' | 'state';

  export interface Links {
    readonly format: $SingleLinkAccessor<StorageFormat>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'Detail'
     */
    readonly detail: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Feature'
     */
    readonly feature: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'FeatureId'
     */
    readonly featureId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'FormatId'
     */
    readonly formatId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Source'
     */
    readonly source: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'State'
     */
    readonly state: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<FormatFeature, FormatFeature.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof FormatFeature.Props = keyof FormatFeature.Props,
  > = $Osdk.Instance<FormatFeature, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof FormatFeature.Props = keyof FormatFeature.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface FormatFeature extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'FormatFeature';
  primaryKeyApiName: 'featureId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: FormatFeature.ObjectSet;
    props: FormatFeature.Props;
    linksType: FormatFeature.Links;
    strictProps: FormatFeature.StrictProps;
    requiredProps: 'featureId';
    apiName: 'FormatFeature';
    description: 'One feature of a storage format: yes, partial, no or unknown. With no source it was not checked against one.';
    displayName: 'Format Feature';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      format: $ObjectMetadata.Link<StorageFormat, false>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'featureId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'Detail'
       */
      detail: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Feature'
       */
      feature: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'FeatureId'
       */
      featureId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'FormatId'
       */
      formatId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Source'
       */
      source: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'State'
       */
      state: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.FormatFeature';
    status: 'ACTIVE';
    titleProperty: 'feature';
    type: 'object';
    visibility: undefined;
  };
}

export const FormatFeature = {
  type: 'object',
  apiName: 'FormatFeature',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'featureId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.FormatFeature',
  },
} satisfies FormatFeature & { internalDoNotUseMetadata: { rid: string } } as FormatFeature;
