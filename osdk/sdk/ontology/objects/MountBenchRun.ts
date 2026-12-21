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

export namespace MountBenchRun {
  export type PropertyKeys =
    | 'benchRunRid'
    | 'canonicalTargetId'
    | 'commitSha'
    | 'createdAt'
    | 'egressPermitted'
    | 'executionMode'
    | 'governanceStatus'
    | 'hostPlane'
    | 'metric'
    | 'mountRid'
    | 'ontologyVerificationState'
    | 'rawDigest'
    | 'repositoryAnchorId'
    | 'unit'
    | 'updatedAt'
    | 'validationDigest'
    | 'value'
    | 'valueState';

  export interface Links {
    readonly worktreeMount: $SingleLinkAccessor<WorktreeMount>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'BenchRunRid'
     */
    readonly benchRunRid: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'CanonicalTargetId'
     */
    readonly canonicalTargetId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'CommitSha'
     */
    readonly commitSha: $PropType['string'] | undefined;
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
     *   display name: 'GovernanceStatus'
     */
    readonly governanceStatus: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'HostPlane'
     */
    readonly hostPlane: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Metric'
     */
    readonly metric: $PropType['string'] | undefined;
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
     *   display name: 'RawDigest'
     */
    readonly rawDigest: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RepositoryAnchorId'
     */
    readonly repositoryAnchorId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Unit'
     */
    readonly unit: $PropType['string'] | undefined;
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
    /**
     *   property status: active
     *
     *   display name: 'Value'
     */
    readonly value: $PropType['double'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ValueState'
     */
    readonly valueState: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<MountBenchRun, MountBenchRun.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof MountBenchRun.Props = keyof MountBenchRun.Props,
  > = $Osdk.Instance<MountBenchRun, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof MountBenchRun.Props = keyof MountBenchRun.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface MountBenchRun extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'MountBenchRun';
  primaryKeyApiName: 'benchRunRid';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: MountBenchRun.ObjectSet;
    props: MountBenchRun.Props;
    linksType: MountBenchRun.Links;
    strictProps: MountBenchRun.StrictProps;
    requiredProps: 'benchRunRid';
    apiName: 'MountBenchRun';
    description: 'AWAI-4595 Mount v2 benchmark measurement. valueState keeps measured values separate from target or hypothesis values.';
    displayName: 'Mount Bench Run';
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
    primaryKeyApiName: 'benchRunRid';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'BenchRunRid'
       */
      benchRunRid: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'CanonicalTargetId'
       */
      canonicalTargetId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'CommitSha'
       */
      commitSha: $PropertyDef<'string', 'nullable', 'single'>;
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
       *   display name: 'GovernanceStatus'
       */
      governanceStatus: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'HostPlane'
       */
      hostPlane: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Metric'
       */
      metric: $PropertyDef<'string', 'nullable', 'single'>;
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
       *   display name: 'RawDigest'
       */
      rawDigest: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RepositoryAnchorId'
       */
      repositoryAnchorId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Unit'
       */
      unit: $PropertyDef<'string', 'nullable', 'single'>;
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
      /**
       *   property status: active
       *
       *   display name: 'Value'
       */
      value: $PropertyDef<'double', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ValueState'
       */
      valueState: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.MountBenchRun';
    status: 'ACTIVE';
    titleProperty: 'benchRunRid';
    type: 'object';
    visibility: undefined;
  };
}

export const MountBenchRun = {
  type: 'object',
  apiName: 'MountBenchRun',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'benchRunRid',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.MountBenchRun',
  },
} satisfies MountBenchRun & { internalDoNotUseMetadata: { rid: string } } as MountBenchRun;
