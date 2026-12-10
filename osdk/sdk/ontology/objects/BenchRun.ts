import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { PerfStage } from './PerfStage.js';
import type { PerfMetric } from './PerfMetric.js';
import type { PerfBottleneck } from './PerfBottleneck.js';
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

export namespace BenchRun {
  export type PropertyKeys = 'command' | 'commitSha' | 'measuredAt' | 'resultPath' | 'runId' | 'stageId';

  export interface Links {
    readonly bottlenecks: PerfBottleneck.ObjectSet;
    readonly metrics: PerfMetric.ObjectSet;
    readonly stage: $SingleLinkAccessor<PerfStage>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'Command'
     */
    readonly command: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'CommitSha'
     */
    readonly commitSha: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'MeasuredAt'
     */
    readonly measuredAt: $PropType['timestamp'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ResultPath'
     */
    readonly resultPath: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RunId'
     */
    readonly runId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'StageId'
     */
    readonly stageId: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<BenchRun, BenchRun.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof BenchRun.Props = keyof BenchRun.Props,
  > = $Osdk.Instance<BenchRun, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof BenchRun.Props = keyof BenchRun.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface BenchRun extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'BenchRun';
  primaryKeyApiName: 'runId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: BenchRun.ObjectSet;
    props: BenchRun.Props;
    linksType: BenchRun.Links;
    strictProps: BenchRun.StrictProps;
    requiredProps: 'runId';
    apiName: 'BenchRun';
    description: 'A recorded measurement with the commit and command that produced it.';
    displayName: 'Bench Run';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      bottlenecks: $ObjectMetadata.Link<PerfBottleneck, true>;
      metrics: $ObjectMetadata.Link<PerfMetric, true>;
      stage: $ObjectMetadata.Link<PerfStage, false>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'runId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'Command'
       */
      command: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'CommitSha'
       */
      commitSha: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'MeasuredAt'
       */
      measuredAt: $PropertyDef<'timestamp', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ResultPath'
       */
      resultPath: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RunId'
       */
      runId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'StageId'
       */
      stageId: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.BenchRun';
    status: 'ACTIVE';
    titleProperty: 'runId';
    type: 'object';
    visibility: undefined;
  };
}

export const BenchRun = {
  type: 'object',
  apiName: 'BenchRun',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'runId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.BenchRun',
  },
} satisfies BenchRun & { internalDoNotUseMetadata: { rid: string } } as BenchRun;
