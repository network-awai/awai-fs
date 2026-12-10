import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { PerfStage } from './PerfStage.js';
import type { BenchRun } from './BenchRun.js';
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

export namespace PerfBottleneck {
  export type PropertyKeys = 'bottleneckId' | 'name' | 'runId' | 'stageId';

  export interface Links {
    readonly run: $SingleLinkAccessor<BenchRun>;
    readonly stage: $SingleLinkAccessor<PerfStage>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'BottleneckId'
     */
    readonly bottleneckId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'Name'
     */
    readonly name: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'RunId'
     */
    readonly runId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'StageId'
     */
    readonly stageId: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<PerfBottleneck, PerfBottleneck.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PerfBottleneck.Props = keyof PerfBottleneck.Props,
  > = $Osdk.Instance<PerfBottleneck, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PerfBottleneck.Props = keyof PerfBottleneck.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface PerfBottleneck extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'PerfBottleneck';
  primaryKeyApiName: 'bottleneckId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: PerfBottleneck.ObjectSet;
    props: PerfBottleneck.Props;
    linksType: PerfBottleneck.Links;
    strictProps: PerfBottleneck.StrictProps;
    requiredProps: 'bottleneckId';
    apiName: 'PerfBottleneck';
    description: 'The step that took the most time in a bench run: the only step to optimize next.';
    displayName: 'Perf Bottleneck';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      run: $ObjectMetadata.Link<BenchRun, false>;
      stage: $ObjectMetadata.Link<PerfStage, false>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'bottleneckId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'BottleneckId'
       */
      bottleneckId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Name'
       */
      name: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'RunId'
       */
      runId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'StageId'
       */
      stageId: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.PerfBottleneck';
    status: 'ACTIVE';
    titleProperty: 'name';
    type: 'object';
    visibility: undefined;
  };
}

export const PerfBottleneck = {
  type: 'object',
  apiName: 'PerfBottleneck',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'bottleneckId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.PerfBottleneck',
  },
} satisfies PerfBottleneck & { internalDoNotUseMetadata: { rid: string } } as PerfBottleneck;
