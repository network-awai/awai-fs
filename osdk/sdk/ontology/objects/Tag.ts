import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { File } from './File.js';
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

export namespace Tag {
  export type PropertyKeys = 'path' | 'tag' | 'tagId';

  export interface Links {
    readonly file: $SingleLinkAccessor<File>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'Path'
     */
    readonly path: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Tag'
     */
    readonly tag: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'TagId'
     */
    readonly tagId: $PropType['string'];
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<Tag, Tag.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof Tag.Props = keyof Tag.Props,
  > = $Osdk.Instance<Tag, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof Tag.Props = keyof Tag.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface Tag extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'Tag';
  primaryKeyApiName: 'tagId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: Tag.ObjectSet;
    props: Tag.Props;
    linksType: Tag.Links;
    strictProps: Tag.StrictProps;
    requiredProps: 'tagId';
    apiName: 'Tag';
    description: 'A non-link NFC tag attached to a committed file in the awai-graph-v1 tag log.';
    displayName: 'Tag';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      file: $ObjectMetadata.Link<File, false>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'tagId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'Path'
       */
      path: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Tag'
       */
      tag: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'TagId'
       */
      tagId: $PropertyDef<'string', 'non-nullable', 'single'>;
    };
    rid: 'ri.Tag';
    status: 'ACTIVE';
    titleProperty: 'tag';
    type: 'object';
    visibility: undefined;
  };
}

export const Tag = {
  type: 'object',
  apiName: 'Tag',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'tagId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.Tag',
  },
} satisfies Tag & { internalDoNotUseMetadata: { rid: string } } as Tag;
