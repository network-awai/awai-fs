import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { WorktreeMount } from './WorktreeMount.js';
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

export namespace MountLayer {
  export type PropertyKeys =
    | 'acSeconds'
    | 'byteSize'
    | 'canonicalTargetId'
    | 'cid'
    | 'createdAt'
    | 'dedupRatio'
    | 'egressPermitted'
    | 'executionMode'
    | 'governanceStatus'
    | 'layerRid'
    | 'mode'
    | 'mountRid'
    | 'ontologyVerificationState'
    | 'repositoryAnchorId'
    | 'slot'
    | 'updatedAt'
    | 'validationDigest';

  export interface Links {
    readonly worktreeMount: $SingleLinkAccessor<WorktreeMount>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'AcSeconds'
     */
    readonly acSeconds: $PropType['integer'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ByteSize'
     */
    readonly byteSize: $PropType['integer'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'CanonicalTargetId'
     */
    readonly canonicalTargetId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Cid'
     */
    readonly cid: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'CreatedAt'
     */
    readonly createdAt: $PropType['timestamp'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'DedupRatio'
     */
    readonly dedupRatio: $PropType['double'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'EgressPermitted'
     */
    readonly egressPermitted: $PropType['boolean'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ExecutionMode'
     */
    readonly executionMode: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'GovernanceStatus'
     */
    readonly governanceStatus: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'LayerRid'
     */
    readonly layerRid: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'Mode'
     */
    readonly mode: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'MountRid'
     */
    readonly mountRid: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'OntologyVerificationState'
     */
    readonly ontologyVerificationState: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RepositoryAnchorId'
     */
    readonly repositoryAnchorId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Slot'
     */
    readonly slot: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'UpdatedAt'
     */
    readonly updatedAt: $PropType['timestamp'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ValidationDigest'
     */
    readonly validationDigest: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<MountLayer, MountLayer.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof MountLayer.Props = keyof MountLayer.Props,
  > = $Osdk.Instance<MountLayer, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof MountLayer.Props = keyof MountLayer.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface MountLayer extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'MountLayer';
  primaryKeyApiName: 'layerRid';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: MountLayer.ObjectSet;
    props: MountLayer.Props;
    linksType: MountLayer.Links;
    strictProps: MountLayer.StrictProps;
    requiredProps: 'layerRid';
    apiName: 'MountLayer';
    description: 'AWAI-4595 Mount v2 layer record for one mount slot.';
    displayName: 'Mount Layer';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {
      'gov.DomainGovernedArtifact': {};
    };
    inverseInterfaceMap: {
      'gov.DomainGovernedArtifact': {};
    };
    links: {
      worktreeMount: $ObjectMetadata.Link<WorktreeMount, false>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'layerRid';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'AcSeconds'
       */
      acSeconds: $PropertyDef<'integer', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ByteSize'
       */
      byteSize: $PropertyDef<'integer', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'CanonicalTargetId'
       */
      canonicalTargetId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Cid'
       */
      cid: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'CreatedAt'
       */
      createdAt: $PropertyDef<'timestamp', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'DedupRatio'
       */
      dedupRatio: $PropertyDef<'double', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'EgressPermitted'
       */
      egressPermitted: $PropertyDef<'boolean', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ExecutionMode'
       */
      executionMode: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'GovernanceStatus'
       */
      governanceStatus: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'LayerRid'
       */
      layerRid: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Mode'
       */
      mode: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'MountRid'
       */
      mountRid: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'OntologyVerificationState'
       */
      ontologyVerificationState: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RepositoryAnchorId'
       */
      repositoryAnchorId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Slot'
       */
      slot: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'UpdatedAt'
       */
      updatedAt: $PropertyDef<'timestamp', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ValidationDigest'
       */
      validationDigest: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.MountLayer';
    status: 'ACTIVE';
    titleProperty: 'layerRid';
    type: 'object';
    visibility: undefined;
  };
}

export const MountLayer = {
  type: 'object',
  apiName: 'MountLayer',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'layerRid',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.MountLayer',
  },
} satisfies MountLayer & { internalDoNotUseMetadata: { rid: string } } as MountLayer;
