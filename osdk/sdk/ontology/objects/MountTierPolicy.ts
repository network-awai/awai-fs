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

export namespace MountTierPolicy {
  export type PropertyKeys =
    | 'allowOutsideSymlink'
    | 'canonicalTargetId'
    | 'createdAt'
    | 'durableGlobs'
    | 'egressPermitted'
    | 'ephemeralGlobs'
    | 'executionMode'
    | 'governanceStatus'
    | 'name'
    | 'ontologyVerificationState'
    | 'repositoryAnchorId'
    | 'tierPolicyRid'
    | 'updatedAt'
    | 'validationDigest';

  export interface Links {
    readonly worktreeMounts: WorktreeMount.ObjectSet;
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
     *   display name: 'DurableGlobs'
     */
    readonly durableGlobs: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'EgressPermitted'
     */
    readonly egressPermitted: $PropType['boolean'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'EphemeralGlobs'
     */
    readonly ephemeralGlobs: $PropType['string'] | undefined;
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
     *   display name: 'Name'
     */
    readonly name: $PropType['string'] | undefined;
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
     *   display name: 'TierPolicyRid'
     */
    readonly tierPolicyRid: $PropType['string'];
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

  export interface ObjectSet extends $ObjectSet<MountTierPolicy, MountTierPolicy.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof MountTierPolicy.Props = keyof MountTierPolicy.Props,
  > = $Osdk.Instance<MountTierPolicy, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof MountTierPolicy.Props = keyof MountTierPolicy.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface MountTierPolicy extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'MountTierPolicy';
  primaryKeyApiName: 'tierPolicyRid';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: MountTierPolicy.ObjectSet;
    props: MountTierPolicy.Props;
    linksType: MountTierPolicy.Links;
    strictProps: MountTierPolicy.StrictProps;
    requiredProps: 'tierPolicyRid';
    apiName: 'MountTierPolicy';
    description: 'AWAI-4595 split durability tier policy for mount paths.';
    displayName: 'Mount Tier Policy';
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
      worktreeMounts: $ObjectMetadata.Link<WorktreeMount, true>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'tierPolicyRid';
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
       *   display name: 'DurableGlobs'
       */
      durableGlobs: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'EgressPermitted'
       */
      egressPermitted: $PropertyDef<'boolean', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'EphemeralGlobs'
       */
      ephemeralGlobs: $PropertyDef<'string', 'nullable', 'single'>;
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
       *   display name: 'Name'
       */
      name: $PropertyDef<'string', 'nullable', 'single'>;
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
       *   display name: 'TierPolicyRid'
       */
      tierPolicyRid: $PropertyDef<'string', 'non-nullable', 'single'>;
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
    rid: 'ri.MountTierPolicy';
    status: 'ACTIVE';
    titleProperty: 'tierPolicyRid';
    type: 'object';
    visibility: undefined;
  };
}

export const MountTierPolicy = {
  type: 'object',
  apiName: 'MountTierPolicy',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'tierPolicyRid',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.MountTierPolicy',
  },
} satisfies MountTierPolicy & { internalDoNotUseMetadata: { rid: string } } as MountTierPolicy;
