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

export namespace VirtioFsProjectionGrant {
  export type PropertyKeys =
    | 'allowOutsideSymlink'
    | 'canonicalTargetId'
    | 'createdAt'
    | 'egressPermitted'
    | 'executionMode'
    | 'expiresAt'
    | 'governanceStatus'
    | 'grantRid'
    | 'hostPath'
    | 'mode'
    | 'mountPath'
    | 'mountRid'
    | 'ontologyVerificationState'
    | 'org'
    | 'repoId'
    | 'repositoryAnchorId'
    | 'socketPath'
    | 'state'
    | 'tag'
    | 'ttlSeconds'
    | 'updatedAt'
    | 'validationDigest';

  export interface Links {
    readonly worktreeMount: $SingleLinkAccessor<WorktreeMount>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'AllowOutsideSymlink'
     */
    readonly allowOutsideSymlink: $PropType['boolean'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'CanonicalTargetId'
     */
    readonly canonicalTargetId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'CreatedAt'
     */
    readonly createdAt: $PropType['timestamp'] | undefined;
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
     *   display name: 'ExpiresAt'
     */
    readonly expiresAt: $PropType['timestamp'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'GovernanceStatus'
     */
    readonly governanceStatus: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'GrantRid'
     */
    readonly grantRid: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'HostPath'
     */
    readonly hostPath: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Mode'
     */
    readonly mode: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'MountPath'
     */
    readonly mountPath: $PropType['string'] | undefined;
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
     *   display name: 'Org'
     */
    readonly org: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RepoId'
     */
    readonly repoId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RepositoryAnchorId'
     */
    readonly repositoryAnchorId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'SocketPath'
     */
    readonly socketPath: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'State'
     */
    readonly state: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Tag'
     */
    readonly tag: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'TtlSeconds'
     */
    readonly ttlSeconds: $PropType['integer'] | undefined;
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

  export interface ObjectSet extends $ObjectSet<VirtioFsProjectionGrant, VirtioFsProjectionGrant.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof VirtioFsProjectionGrant.Props = keyof VirtioFsProjectionGrant.Props,
  > = $Osdk.Instance<VirtioFsProjectionGrant, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof VirtioFsProjectionGrant.Props = keyof VirtioFsProjectionGrant.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface VirtioFsProjectionGrant extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'VirtioFsProjectionGrant';
  primaryKeyApiName: 'grantRid';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: VirtioFsProjectionGrant.ObjectSet;
    props: VirtioFsProjectionGrant.Props;
    linksType: VirtioFsProjectionGrant.Links;
    strictProps: VirtioFsProjectionGrant.StrictProps;
    requiredProps: 'grantRid';
    apiName: 'VirtioFsProjectionGrant';
    description: 'AWAI-4595 M4 fail-closed virtio-fs projection grant. Default Cuttlefish mounts remain empty unless a valid grant is active.';
    displayName: 'VirtioFs Projection Grant';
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
    primaryKeyApiName: 'grantRid';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'AllowOutsideSymlink'
       */
      allowOutsideSymlink: $PropertyDef<'boolean', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'CanonicalTargetId'
       */
      canonicalTargetId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'CreatedAt'
       */
      createdAt: $PropertyDef<'timestamp', 'nullable', 'single'>;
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
       *   display name: 'ExpiresAt'
       */
      expiresAt: $PropertyDef<'timestamp', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'GovernanceStatus'
       */
      governanceStatus: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'GrantRid'
       */
      grantRid: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'HostPath'
       */
      hostPath: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Mode'
       */
      mode: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'MountPath'
       */
      mountPath: $PropertyDef<'string', 'nullable', 'single'>;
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
       *   display name: 'Org'
       */
      org: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RepoId'
       */
      repoId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RepositoryAnchorId'
       */
      repositoryAnchorId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'SocketPath'
       */
      socketPath: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'State'
       */
      state: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Tag'
       */
      tag: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'TtlSeconds'
       */
      ttlSeconds: $PropertyDef<'integer', 'nullable', 'single'>;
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
    rid: 'ri.VirtioFsProjectionGrant';
    status: 'ACTIVE';
    titleProperty: 'grantRid';
    type: 'object';
    visibility: undefined;
  };
}

export const VirtioFsProjectionGrant = {
  type: 'object',
  apiName: 'VirtioFsProjectionGrant',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'grantRid',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.VirtioFsProjectionGrant',
  },
} satisfies VirtioFsProjectionGrant & { internalDoNotUseMetadata: { rid: string } } as VirtioFsProjectionGrant;
