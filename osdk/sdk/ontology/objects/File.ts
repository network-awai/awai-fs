import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { Tag } from './Tag.js';
import type { FileLink } from './FileLink.js';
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

export namespace File {
  export type PropertyKeys = 'mode' | 'mtime' | 'path' | 'size';

  export interface Links {
    readonly incomingLinks: FileLink.ObjectSet;
    readonly outgoingLinks: FileLink.ObjectSet;
    readonly tags: Tag.ObjectSet;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'Mode'
     */
    readonly mode: $PropType['integer'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Mtime'
     */
    readonly mtime: $PropType['long'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Path'
     */
    readonly path: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'Size'
     */
    readonly size: $PropType['long'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<File, File.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof File.Props = keyof File.Props,
  > = $Osdk.Instance<File, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof File.Props = keyof File.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface File extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'File';
  primaryKeyApiName: 'path';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: File.ObjectSet;
    props: File.Props;
    linksType: File.Links;
    strictProps: File.StrictProps;
    requiredProps: 'path';
    apiName: 'File';
    description: 'A regular file in the newest committed awai-graph-v1 tree, read from the resident index.';
    displayName: 'File';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      incomingLinks: $ObjectMetadata.Link<FileLink, true>;
      outgoingLinks: $ObjectMetadata.Link<FileLink, true>;
      tags: $ObjectMetadata.Link<Tag, true>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'path';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'Mode'
       */
      mode: $PropertyDef<'integer', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Mtime'
       */
      mtime: $PropertyDef<'long', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Path'
       */
      path: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Size'
       */
      size: $PropertyDef<'long', 'nullable', 'single'>;
    };
    rid: 'ri.File';
    status: 'ACTIVE';
    titleProperty: 'path';
    type: 'object';
    visibility: undefined;
  };
}

export const File = {
  type: 'object',
  apiName: 'File',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'path',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.File',
  },
} satisfies File & { internalDoNotUseMetadata: { rid: string } } as File;
