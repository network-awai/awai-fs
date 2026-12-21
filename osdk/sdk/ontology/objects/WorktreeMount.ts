import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { MountLayer } from './MountLayer.js';
import type { MountTierPolicy } from './MountTierPolicy.js';
import type { MountBenchRun } from './MountBenchRun.js';
import type { MountDesignDecision } from './MountDesignDecision.js';
import type { VirtioFsProjectionGrant } from './VirtioFsProjectionGrant.js';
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

export namespace WorktreeMount {
  export type PropertyKeys =
    | 'activeLeaseCount'
    | 'branch'
    | 'canonicalTargetId'
    | 'createdAt'
    | 'deltaFormat'
    | 'dirtyCount'
    | 'egressPermitted'
    | 'executionMode'
    | 'governanceStatus'
    | 'hubSocket'
    | 'l0Ref'
    | 'l1BaseCid'
    | 'l2DepCasCid'
    | 'l3DriveId'
    | 'l4ScratchPath'
    | 'mountedAt'
    | 'mountPath'
    | 'mountRid'
    | 'ontologyVerificationState'
    | 'repoId'
    | 'repositoryAnchorId'
    | 'sharedSlabDigest'
    | 'state'
    | 'tierPolicyId'
    | 'transport'
    | 'unpushedCommits'
    | 'updatedAt'
    | 'validationDigest';

  export interface Links {
    readonly benchRuns: MountBenchRun.ObjectSet;
    readonly designDecision: $SingleLinkAccessor<MountDesignDecision>;
    readonly mountLayers: MountLayer.ObjectSet;
    readonly tierPolicy: $SingleLinkAccessor<MountTierPolicy>;
    readonly virtioFsGrants: VirtioFsProjectionGrant.ObjectSet;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'ActiveLeaseCount'
     */
    readonly activeLeaseCount: $PropType['integer'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Branch'
     */
    readonly branch: $PropType['string'] | undefined;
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
     *   display name: 'DeltaFormat'
     */
    readonly deltaFormat: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'DirtyCount'
     */
    readonly dirtyCount: $PropType['integer'] | undefined;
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
     *   display name: 'HubSocket'
     */
    readonly hubSocket: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'L0Ref'
     */
    readonly l0Ref: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'L1BaseCid'
     */
    readonly l1BaseCid: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'L2DepCasCid'
     */
    readonly l2DepCasCid: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'L3DriveId'
     */
    readonly l3DriveId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'L4ScratchPath'
     */
    readonly l4ScratchPath: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'MountedAt'
     */
    readonly mountedAt: $PropType['timestamp'] | undefined;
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
    readonly mountRid: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'OntologyVerificationState'
     */
    readonly ontologyVerificationState: $PropType['string'] | undefined;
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
     *   display name: 'SharedSlabDigest'
     */
    readonly sharedSlabDigest: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'State'
     */
    readonly state: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'TierPolicyId'
     */
    readonly tierPolicyId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Transport'
     */
    readonly transport: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'UnpushedCommits'
     */
    readonly unpushedCommits: $PropType['integer'] | undefined;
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

  export interface ObjectSet extends $ObjectSet<WorktreeMount, WorktreeMount.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof WorktreeMount.Props = keyof WorktreeMount.Props,
  > = $Osdk.Instance<WorktreeMount, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof WorktreeMount.Props = keyof WorktreeMount.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface WorktreeMount extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'WorktreeMount';
  primaryKeyApiName: 'mountRid';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: WorktreeMount.ObjectSet;
    props: WorktreeMount.Props;
    linksType: WorktreeMount.Links;
    strictProps: WorktreeMount.StrictProps;
    requiredProps: 'mountRid';
    apiName: 'WorktreeMount';
    description: 'AWAI-4595 Mount v2 worktree mount record. RID primary key ri.ontology.awaifs.worktree-mount.<locator>.';
    displayName: 'Worktree Mount';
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
      benchRuns: $ObjectMetadata.Link<MountBenchRun, true>;
      designDecision: $ObjectMetadata.Link<MountDesignDecision, false>;
      mountLayers: $ObjectMetadata.Link<MountLayer, true>;
      tierPolicy: $ObjectMetadata.Link<MountTierPolicy, false>;
      virtioFsGrants: $ObjectMetadata.Link<VirtioFsProjectionGrant, true>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'mountRid';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'ActiveLeaseCount'
       */
      activeLeaseCount: $PropertyDef<'integer', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Branch'
       */
      branch: $PropertyDef<'string', 'nullable', 'single'>;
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
       *   display name: 'DeltaFormat'
       */
      deltaFormat: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'DirtyCount'
       */
      dirtyCount: $PropertyDef<'integer', 'nullable', 'single'>;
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
       *   display name: 'HubSocket'
       */
      hubSocket: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'L0Ref'
       */
      l0Ref: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'L1BaseCid'
       */
      l1BaseCid: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'L2DepCasCid'
       */
      l2DepCasCid: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'L3DriveId'
       */
      l3DriveId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'L4ScratchPath'
       */
      l4ScratchPath: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'MountedAt'
       */
      mountedAt: $PropertyDef<'timestamp', 'nullable', 'single'>;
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
      mountRid: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'OntologyVerificationState'
       */
      ontologyVerificationState: $PropertyDef<'string', 'nullable', 'single'>;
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
       *   display name: 'SharedSlabDigest'
       */
      sharedSlabDigest: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'State'
       */
      state: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'TierPolicyId'
       */
      tierPolicyId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Transport'
       */
      transport: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'UnpushedCommits'
       */
      unpushedCommits: $PropertyDef<'integer', 'nullable', 'single'>;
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
    rid: 'ri.WorktreeMount';
    status: 'ACTIVE';
    titleProperty: 'mountRid';
    type: 'object';
    visibility: undefined;
  };
}

export const WorktreeMount = {
  type: 'object',
  apiName: 'WorktreeMount',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'mountRid',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.WorktreeMount',
  },
} satisfies WorktreeMount & { internalDoNotUseMetadata: { rid: string } } as WorktreeMount;
