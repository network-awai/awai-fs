import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { FormatFeature } from './FormatFeature.js';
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

export namespace StorageFormat {
  export type PropertyKeys = 'category' | 'checkedAt' | 'formatId' | 'name' | 'status';

  export interface Links {
    readonly features: FormatFeature.ObjectSet;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'Category'
     */
    readonly category: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'CheckedAt'
     */
    readonly checkedAt: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'FormatId'
     */
    readonly formatId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'Name'
     */
    readonly name: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Status'
     */
    readonly status: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<StorageFormat, StorageFormat.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof StorageFormat.Props = keyof StorageFormat.Props,
  > = $Osdk.Instance<StorageFormat, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof StorageFormat.Props = keyof StorageFormat.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface StorageFormat extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'StorageFormat';
  primaryKeyApiName: 'formatId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: StorageFormat.ObjectSet;
    props: StorageFormat.Props;
    linksType: StorageFormat.Links;
    strictProps: StorageFormat.StrictProps;
    requiredProps: 'formatId';
    apiName: 'StorageFormat';
    description: 'A format that keeps files: a store kept inside another file system, or a file system of its own.';
    displayName: 'Storage Format';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      features: $ObjectMetadata.Link<FormatFeature, true>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'formatId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'Category'
       */
      category: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'CheckedAt'
       */
      checkedAt: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'FormatId'
       */
      formatId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Name'
       */
      name: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Status'
       */
      status: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.StorageFormat';
    status: 'ACTIVE';
    titleProperty: 'name';
    type: 'object';
    visibility: undefined;
  };
}

export const StorageFormat = {
  type: 'object',
  apiName: 'StorageFormat',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'formatId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.StorageFormat',
  },
} satisfies StorageFormat & { internalDoNotUseMetadata: { rid: string } } as StorageFormat;
