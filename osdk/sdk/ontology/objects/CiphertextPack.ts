import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { PrivateForestRoot } from './PrivateForestRoot.js';
import type { BenchmarkRun } from './BenchmarkRun.js';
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

export namespace CiphertextPack {
  export type PropertyKeys =
    | 'blockCount'
    | 'byteLength'
    | 'canonicalTargetId'
    | 'carVersion'
    | 'cidHash'
    | 'createdAt'
    | 'egressPermitted'
    | 'executionMode'
    | 'governanceStatus'
    | 'maxBlockPlaintextBytes'
    | 'ontologyVerificationState'
    | 'packId'
    | 'repositoryAnchorId'
    | 'rootObjectId'
    | 'runId'
    | 'updatedAt'
    | 'validationDigest';

  export interface Links {
    readonly forestRoot: $SingleLinkAccessor<PrivateForestRoot>;
    readonly measuringBenchmarkRun: $SingleLinkAccessor<BenchmarkRun>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'BlockCount'
     */
    readonly blockCount: $PropType['integer'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ByteLength'
     */
    readonly byteLength: $PropType['integer'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'CanonicalTargetId'
     */
    readonly canonicalTargetId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'CarVersion'
     */
    readonly carVersion: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'CidHash'
     */
    readonly cidHash: $PropType['string'] | undefined;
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
     *   display name: 'MaxBlockPlaintextBytes'
     */
    readonly maxBlockPlaintextBytes: $PropType['integer'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'OntologyVerificationState'
     */
    readonly ontologyVerificationState: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'PackId'
     */
    readonly packId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'RepositoryAnchorId'
     */
    readonly repositoryAnchorId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RootObjectId'
     */
    readonly rootObjectId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RunId'
     */
    readonly runId: $PropType['string'] | undefined;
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

  export interface ObjectSet extends $ObjectSet<CiphertextPack, CiphertextPack.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof CiphertextPack.Props = keyof CiphertextPack.Props,
  > = $Osdk.Instance<CiphertextPack, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof CiphertextPack.Props = keyof CiphertextPack.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface CiphertextPack extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'CiphertextPack';
  primaryKeyApiName: 'packId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: CiphertextPack.ObjectSet;
    props: CiphertextPack.Props;
    linksType: CiphertextPack.Links;
    strictProps: CiphertextPack.StrictProps;
    requiredProps: 'packId';
    apiName: 'CiphertextPack';
    description: 'CARv1 ciphertext pack bounded to 10,000 blocks and 256 MiB total size.';
    displayName: 'Ciphertext Pack';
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
      forestRoot: $ObjectMetadata.Link<PrivateForestRoot, false>;
      measuringBenchmarkRun: $ObjectMetadata.Link<BenchmarkRun, false>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'packId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'BlockCount'
       */
      blockCount: $PropertyDef<'integer', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ByteLength'
       */
      byteLength: $PropertyDef<'integer', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'CanonicalTargetId'
       */
      canonicalTargetId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'CarVersion'
       */
      carVersion: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'CidHash'
       */
      cidHash: $PropertyDef<'string', 'nullable', 'single'>;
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
       *   display name: 'MaxBlockPlaintextBytes'
       */
      maxBlockPlaintextBytes: $PropertyDef<'integer', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'OntologyVerificationState'
       */
      ontologyVerificationState: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'PackId'
       */
      packId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RepositoryAnchorId'
       */
      repositoryAnchorId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RootObjectId'
       */
      rootObjectId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RunId'
       */
      runId: $PropertyDef<'string', 'nullable', 'single'>;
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
    rid: 'ri.CiphertextPack';
    status: 'ACTIVE';
    titleProperty: 'packId';
    type: 'object';
    visibility: undefined;
  };
}

export const CiphertextPack = {
  type: 'object',
  apiName: 'CiphertextPack',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'packId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.CiphertextPack',
  },
} satisfies CiphertextPack & { internalDoNotUseMetadata: { rid: string } } as CiphertextPack;
