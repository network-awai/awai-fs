import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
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

export namespace TransportCapabilityProbe {
  export type PropertyKeys =
    | 'canonicalTargetId'
    | 'createdAt'
    | 'crosvm'
    | 'devFuse'
    | 'egressPermitted'
    | 'executionMode'
    | 'fusermount3'
    | 'governanceStatus'
    | 'kernelAtLeast69'
    | 'kernelRelease'
    | 'ontologyVerificationState'
    | 'passthroughReason'
    | 'passthroughVerdict'
    | 'probeRid'
    | 'repositoryAnchorId'
    | 'updatedAt'
    | 'validationDigest'
    | 'virtiofsd';

  export type Links = {};

  export interface Props {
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
     *   display name: 'Crosvm'
     */
    readonly crosvm: $PropType['boolean'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'DevFuse'
     */
    readonly devFuse: $PropType['boolean'] | undefined;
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
     *   display name: 'Fusermount3'
     */
    readonly fusermount3: $PropType['boolean'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'GovernanceStatus'
     */
    readonly governanceStatus: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'KernelAtLeast69'
     */
    readonly kernelAtLeast69: $PropType['boolean'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'KernelRelease'
     */
    readonly kernelRelease: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'OntologyVerificationState'
     */
    readonly ontologyVerificationState: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'PassthroughReason'
     */
    readonly passthroughReason: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'PassthroughVerdict'
     */
    readonly passthroughVerdict: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ProbeRid'
     */
    readonly probeRid: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'RepositoryAnchorId'
     */
    readonly repositoryAnchorId: $PropType['string'] | undefined;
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
     *   display name: 'Virtiofsd'
     */
    readonly virtiofsd: $PropType['boolean'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<TransportCapabilityProbe, TransportCapabilityProbe.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof TransportCapabilityProbe.Props = keyof TransportCapabilityProbe.Props,
  > = $Osdk.Instance<TransportCapabilityProbe, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof TransportCapabilityProbe.Props = keyof TransportCapabilityProbe.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface TransportCapabilityProbe extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'TransportCapabilityProbe';
  primaryKeyApiName: 'probeRid';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: TransportCapabilityProbe.ObjectSet;
    props: TransportCapabilityProbe.Props;
    linksType: TransportCapabilityProbe.Links;
    strictProps: TransportCapabilityProbe.StrictProps;
    requiredProps: 'probeRid';
    apiName: 'TransportCapabilityProbe';
    description: 'AWAI-4595 M4 recorded host capability probe for FUSE3 and virtio-fs transport availability.';
    displayName: 'Transport Capability Probe';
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
    links: {};
    pluralDisplayName: '';
    primaryKeyApiName: 'probeRid';
    primaryKeyType: 'string';
    properties: {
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
       *   display name: 'Crosvm'
       */
      crosvm: $PropertyDef<'boolean', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'DevFuse'
       */
      devFuse: $PropertyDef<'boolean', 'nullable', 'single'>;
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
       *   display name: 'Fusermount3'
       */
      fusermount3: $PropertyDef<'boolean', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'GovernanceStatus'
       */
      governanceStatus: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'KernelAtLeast69'
       */
      kernelAtLeast69: $PropertyDef<'boolean', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'KernelRelease'
       */
      kernelRelease: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'OntologyVerificationState'
       */
      ontologyVerificationState: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'PassthroughReason'
       */
      passthroughReason: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'PassthroughVerdict'
       */
      passthroughVerdict: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ProbeRid'
       */
      probeRid: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RepositoryAnchorId'
       */
      repositoryAnchorId: $PropertyDef<'string', 'nullable', 'single'>;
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
       *   display name: 'Virtiofsd'
       */
      virtiofsd: $PropertyDef<'boolean', 'nullable', 'single'>;
    };
    rid: 'ri.TransportCapabilityProbe';
    status: 'ACTIVE';
    titleProperty: 'probeRid';
    type: 'object';
    visibility: undefined;
  };
}

export const TransportCapabilityProbe = {
  type: 'object',
  apiName: 'TransportCapabilityProbe',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'probeRid',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.TransportCapabilityProbe',
  },
} satisfies TransportCapabilityProbe & { internalDoNotUseMetadata: { rid: string } } as TransportCapabilityProbe;
