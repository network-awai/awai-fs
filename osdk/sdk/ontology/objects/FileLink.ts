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

export namespace FileLink {
  export type PropertyKeys = 'dst' | 'linkId' | 'src';

  export interface Links {
    readonly sourceFile: $SingleLinkAccessor<File>;
    readonly targetFile: $SingleLinkAccessor<File>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'Dst'
     */
    readonly dst: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'LinkId'
     */
    readonly linkId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'Src'
     */
    readonly src: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<FileLink, FileLink.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof FileLink.Props = keyof FileLink.Props,
  > = $Osdk.Instance<FileLink, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof FileLink.Props = keyof FileLink.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface FileLink extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'FileLink';
  primaryKeyApiName: 'linkId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: FileLink.ObjectSet;
    props: FileLink.Props;
    linksType: FileLink.Links;
    strictProps: FileLink.StrictProps;
    requiredProps: 'linkId';
    apiName: 'FileLink';
    description: "A directed link from a committed file to a target path, stored as a link:PATH tag in the same awai-graph-v1 record (exposed as Link / FileLink in Ontology SQL and Ayatori; @osdk/maker reserves the bare apiName 'Link').";
    displayName: 'Link';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      sourceFile: $ObjectMetadata.Link<File, false>;
      targetFile: $ObjectMetadata.Link<File, false>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'linkId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'Dst'
       */
      dst: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'LinkId'
       */
      linkId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Src'
       */
      src: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.FileLink';
    status: 'ACTIVE';
    titleProperty: 'dst';
    type: 'object';
    visibility: undefined;
  };
}

export const FileLink = {
  type: 'object',
  apiName: 'FileLink',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'linkId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.FileLink',
  },
} satisfies FileLink & { internalDoNotUseMetadata: { rid: string } } as FileLink;
