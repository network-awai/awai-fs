import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace probeTransportCapabilities {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    canonicalTargetId: {
      displayName: 'CanonicalTargetId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    createdAt: {
      displayName: 'CreatedAt';
      multiplicity: false;
      nullable: false;
      type: 'timestamp';
    };
    crosvm: {
      displayName: 'Crosvm';
      multiplicity: false;
      nullable: true;
      type: 'boolean';
    };
    devFuse: {
      displayName: 'DevFuse';
      multiplicity: false;
      nullable: true;
      type: 'boolean';
    };
    egressPermitted: {
      displayName: 'EgressPermitted';
      multiplicity: false;
      nullable: false;
      type: 'boolean';
    };
    executionMode: {
      displayName: 'ExecutionMode';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    fusermount3: {
      displayName: 'Fusermount3';
      multiplicity: false;
      nullable: true;
      type: 'boolean';
    };
    governanceStatus: {
      displayName: 'GovernanceStatus';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    kernelAtLeast69: {
      displayName: 'KernelAtLeast69';
      multiplicity: false;
      nullable: true;
      type: 'boolean';
    };
    kernelRelease: {
      displayName: 'KernelRelease';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    ontologyVerificationState: {
      displayName: 'OntologyVerificationState';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    passthroughReason: {
      displayName: 'PassthroughReason';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    passthroughVerdict: {
      displayName: 'PassthroughVerdict';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    probeRid: {
      displayName: 'ProbeRid';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    repositoryAnchorId: {
      displayName: 'RepositoryAnchorId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    updatedAt: {
      displayName: 'UpdatedAt';
      multiplicity: false;
      nullable: true;
      type: 'timestamp';
    };
    validationDigest: {
      displayName: 'ValidationDigest';
      multiplicity: false;
      nullable: false;
      type: 'string';
    };
    virtiofsd: {
      displayName: 'Virtiofsd';
      multiplicity: false;
      nullable: true;
      type: 'boolean';
    };
  };

  /**
   * Probe FUSE3 and virtio-fs transport capabilities on the host and record the honest passthrough verdict.
   */
  export interface Params {
    readonly canonicalTargetId?: ActionParam.PrimitiveType<'string'> | null;

    readonly createdAt: ActionParam.PrimitiveType<'timestamp'>;

    readonly crosvm?: ActionParam.PrimitiveType<'boolean'> | null;

    readonly devFuse?: ActionParam.PrimitiveType<'boolean'> | null;

    readonly egressPermitted: ActionParam.PrimitiveType<'boolean'>;

    readonly executionMode: ActionParam.PrimitiveType<'string'>;

    readonly fusermount3?: ActionParam.PrimitiveType<'boolean'> | null;

    readonly governanceStatus: ActionParam.PrimitiveType<'string'>;

    readonly kernelAtLeast69?: ActionParam.PrimitiveType<'boolean'> | null;

    readonly kernelRelease: ActionParam.PrimitiveType<'string'>;

    readonly ontologyVerificationState?: ActionParam.PrimitiveType<'string'> | null;

    readonly passthroughReason?: ActionParam.PrimitiveType<'string'> | null;

    readonly passthroughVerdict?: ActionParam.PrimitiveType<'string'> | null;

    readonly probeRid: ActionParam.PrimitiveType<'string'>;

    readonly repositoryAnchorId?: ActionParam.PrimitiveType<'string'> | null;

    readonly updatedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly validationDigest: ActionParam.PrimitiveType<'string'>;

    readonly virtiofsd?: ActionParam.PrimitiveType<'boolean'> | null;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Probe FUSE3 and virtio-fs transport capabilities on the host and record the honest passthrough verdict.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: probeTransportCapabilities.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<probeTransportCapabilities.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Probe FUSE3 and virtio-fs transport capabilities on the host and record the honest passthrough verdict.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"string">} [canonicalTargetId]
 * @param {ActionParam.PrimitiveType<"timestamp">} createdAt
 * @param {ActionParam.PrimitiveType<"boolean">} [crosvm]
 * @param {ActionParam.PrimitiveType<"boolean">} [devFuse]
 * @param {ActionParam.PrimitiveType<"boolean">} egressPermitted
 * @param {ActionParam.PrimitiveType<"string">} executionMode
 * @param {ActionParam.PrimitiveType<"boolean">} [fusermount3]
 * @param {ActionParam.PrimitiveType<"string">} governanceStatus
 * @param {ActionParam.PrimitiveType<"boolean">} [kernelAtLeast69]
 * @param {ActionParam.PrimitiveType<"string">} kernelRelease
 * @param {ActionParam.PrimitiveType<"string">} [ontologyVerificationState]
 * @param {ActionParam.PrimitiveType<"string">} [passthroughReason]
 * @param {ActionParam.PrimitiveType<"string">} [passthroughVerdict]
 * @param {ActionParam.PrimitiveType<"string">} probeRid
 * @param {ActionParam.PrimitiveType<"string">} [repositoryAnchorId]
 * @param {ActionParam.PrimitiveType<"timestamp">} [updatedAt]
 * @param {ActionParam.PrimitiveType<"string">} validationDigest
 * @param {ActionParam.PrimitiveType<"boolean">} [virtiofsd]
 */
export interface probeTransportCapabilities extends ActionDefinition<probeTransportCapabilities.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'probeTransportCapabilities';
    description: 'Probe FUSE3 and virtio-fs transport capabilities on the host and record the honest passthrough verdict.';
    displayName: 'Probe Transport Capabilities';
    modifiedEntities: {
      TransportCapabilityProbe: {
        created: true;
        modified: false;
      };
    };
    parameters: probeTransportCapabilities.ParamsDefinition;
    rid: 'ri.action.probe-transport-capabilities';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'probe-transport-capabilities';

    signatures: probeTransportCapabilities.Signatures;
  };
  apiName: 'probeTransportCapabilities';
  type: 'action';
  unsanitizedApiName: 'probe-transport-capabilities';
  osdkMetadata: typeof $osdkMetadata;
}

export const probeTransportCapabilities: probeTransportCapabilities = {
  apiName: 'probeTransportCapabilities',
  type: 'action',
  unsanitizedApiName: 'probe-transport-capabilities',
  osdkMetadata: $osdkMetadata,
};
