import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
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

export namespace PerfMetric {
  export type PropertyKeys = 'metricId' | 'name' | 'runId' | 'samples' | 'unit' | 'value' | 'valueState';

  export interface Links {
    readonly run: $SingleLinkAccessor<BenchRun>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'MetricId'
     */
    readonly metricId: $PropType['string'];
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
     *   display name: 'Samples'
     */
    readonly samples: $PropType['integer'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Unit'
     */
    readonly unit: $PropType['string'] | undefined;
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

  export interface ObjectSet extends $ObjectSet<PerfMetric, PerfMetric.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PerfMetric.Props = keyof PerfMetric.Props,
  > = $Osdk.Instance<PerfMetric, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PerfMetric.Props = keyof PerfMetric.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface PerfMetric extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'PerfMetric';
  primaryKeyApiName: 'metricId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: PerfMetric.ObjectSet;
    props: PerfMetric.Props;
    linksType: PerfMetric.Links;
    strictProps: PerfMetric.StrictProps;
    requiredProps: 'metricId';
    apiName: 'PerfMetric';
    description: 'One value of a bench run. An unmeasured value has valueState unknown and no number, never 0.';
    displayName: 'Perf Metric';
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
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'metricId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'MetricId'
       */
      metricId: $PropertyDef<'string', 'non-nullable', 'single'>;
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
       *   display name: 'Samples'
       */
      samples: $PropertyDef<'integer', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Unit'
       */
      unit: $PropertyDef<'string', 'nullable', 'single'>;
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
    rid: 'ri.PerfMetric';
    status: 'ACTIVE';
    titleProperty: 'name';
    type: 'object';
    visibility: undefined;
  };
}

export const PerfMetric = {
  type: 'object',
  apiName: 'PerfMetric',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'metricId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.PerfMetric',
  },
} satisfies PerfMetric & { internalDoNotUseMetadata: { rid: string } } as PerfMetric;
