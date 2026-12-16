import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { CiphertextPack } from './CiphertextPack.js';
import type { CustodyEnvelope } from './CustodyEnvelope.js';
import type { SourceLock } from './SourceLock.js';
import type { RepositoryAnchor } from './RepositoryAnchor.js';
import type { SekaiShushuDomain } from './SekaiShushuDomain.js';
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

export namespace PrivateForestRoot {
  export type PropertyKeys =
    | 'blockCount'
    | 'canonicalTargetId'
    | 'cidHash'
    | 'createdAt'
    | 'egressPermitted'
    | 'executionMode'
    | 'governanceStatus'
    | 'lockId'
    | 'nonceBytes'
    | 'ontologyVerificationState'
    | 'ownerDid'
    | 'repositoryAnchorId'
    | 'rootCid'
    | 'rootObjectId'
    | 'updatedAt'
    | 'validationDigest'
    | 'wnfsSpecVersion';

  export interface Links {
    readonly canonicalDomain: $SingleLinkAccessor<SekaiShushuDomain>;
    readonly ciphertextPacks: CiphertextPack.ObjectSet;
    readonly custodyEnvelopes: CustodyEnvelope.ObjectSet;
    readonly governingSourceLock: $SingleLinkAccessor<SourceLock>;
    readonly repositoryAnchor: $SingleLinkAccessor<RepositoryAnchor>;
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
     *   display name: 'CanonicalTargetId'
     */
    readonly canonicalTargetId: $PropType['string'] | undefined;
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
     *   display name: 'LockId'
     */
    readonly lockId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'NonceBytes'
     */
    readonly nonceBytes: $PropType['integer'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'OntologyVerificationState'
     */
    readonly ontologyVerificationState: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'OwnerDid'
     */
    readonly ownerDid: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RepositoryAnchorId'
     */
    readonly repositoryAnchorId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RootCid'
     */
    readonly rootCid: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RootObjectId'
     */
    readonly rootObjectId: $PropType['string'];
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
     *   display name: 'WnfsSpecVersion'
     */
    readonly wnfsSpecVersion: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<PrivateForestRoot, PrivateForestRoot.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PrivateForestRoot.Props = keyof PrivateForestRoot.Props,
  > = $Osdk.Instance<PrivateForestRoot, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PrivateForestRoot.Props = keyof PrivateForestRoot.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface PrivateForestRoot extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'PrivateForestRoot';
  primaryKeyApiName: 'rootObjectId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: PrivateForestRoot.ObjectSet;
    props: PrivateForestRoot.Props;
    linksType: PrivateForestRoot.Links;
    strictProps: PrivateForestRoot.StrictProps;
    requiredProps: 'rootObjectId';
    apiName: 'PrivateForestRoot';
    description: 'WNFS 0.3.0 private forest root commitment using 24-byte XChaCha nonces with SHA-256 default CID hash.';
    displayName: 'Private Forest Root';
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
      canonicalDomain: $ObjectMetadata.Link<SekaiShushuDomain, false>;
      ciphertextPacks: $ObjectMetadata.Link<CiphertextPack, true>;
      custodyEnvelopes: $ObjectMetadata.Link<CustodyEnvelope, true>;
      governingSourceLock: $ObjectMetadata.Link<SourceLock, false>;
      repositoryAnchor: $ObjectMetadata.Link<RepositoryAnchor, false>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'rootObjectId';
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
       *   display name: 'CanonicalTargetId'
       */
      canonicalTargetId: $PropertyDef<'string', 'nullable', 'single'>;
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
       *   display name: 'LockId'
       */
      lockId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'NonceBytes'
       */
      nonceBytes: $PropertyDef<'integer', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'OntologyVerificationState'
       */
      ontologyVerificationState: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'OwnerDid'
       */
      ownerDid: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RepositoryAnchorId'
       */
      repositoryAnchorId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RootCid'
       */
      rootCid: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RootObjectId'
       */
      rootObjectId: $PropertyDef<'string', 'non-nullable', 'single'>;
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
       *   display name: 'WnfsSpecVersion'
       */
      wnfsSpecVersion: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.PrivateForestRoot';
    status: 'ACTIVE';
    titleProperty: 'rootObjectId';
    type: 'object';
    visibility: undefined;
  };
}

export const PrivateForestRoot = {
  type: 'object',
  apiName: 'PrivateForestRoot',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'rootObjectId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.PrivateForestRoot',
  },
} satisfies PrivateForestRoot & { internalDoNotUseMetadata: { rid: string } } as PrivateForestRoot;
