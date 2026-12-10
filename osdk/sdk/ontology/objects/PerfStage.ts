import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { BenchRun } from './BenchRun.js';
import type { PerfBottleneck } from './PerfBottleneck.js';
import type { PerfBlocker } from './PerfBlocker.js';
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

export namespace PerfStage {
  export type PropertyKeys = 'acceptedRunId' | 'linearIssue' | 'mergedPullRequest' | 'stageId' | 'status' | 'title';

  export interface Links {
    readonly benchRuns: BenchRun.ObjectSet;
    readonly blockers: PerfBlocker.ObjectSet;
    readonly bottlenecks: PerfBottleneck.ObjectSet;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'AcceptedRunId'
     */
    readonly acceptedRunId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'LinearIssue'
     */
    readonly linearIssue: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'MergedPullRequest'
     */
    readonly mergedPullRequest: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'StageId'
     */
    readonly stageId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'Status'
     */
    readonly status: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Title'
     */
    readonly title: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<PerfStage, PerfStage.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PerfStage.Props = keyof PerfStage.Props,
  > = $Osdk.Instance<PerfStage, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PerfStage.Props = keyof PerfStage.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface PerfStage extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'PerfStage';
  primaryKeyApiName: 'stageId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: PerfStage.ObjectSet;
    props: PerfStage.Props;
    linksType: PerfStage.Links;
    strictProps: PerfStage.StrictProps;
    requiredProps: 'stageId';
    apiName: 'PerfStage';
    description: 'One stage of the AwaiFS performance plan; accepted only with a measurement and a merged pull request.';
    displayName: 'Perf Stage';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      benchRuns: $ObjectMetadata.Link<BenchRun, true>;
      blockers: $ObjectMetadata.Link<PerfBlocker, true>;
      bottlenecks: $ObjectMetadata.Link<PerfBottleneck, true>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'stageId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'AcceptedRunId'
       */
      acceptedRunId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'LinearIssue'
       */
      linearIssue: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'MergedPullRequest'
       */
      mergedPullRequest: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'StageId'
       */
      stageId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Status'
       */
      status: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Title'
       */
      title: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.PerfStage';
    status: 'ACTIVE';
    titleProperty: 'title';
    type: 'object';
    visibility: undefined;
  };
}

export const PerfStage = {
  type: 'object',
  apiName: 'PerfStage',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'stageId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.PerfStage',
  },
} satisfies PerfStage & { internalDoNotUseMetadata: { rid: string } } as PerfStage;
