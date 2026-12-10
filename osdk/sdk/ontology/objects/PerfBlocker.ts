import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { PerfStage } from './PerfStage.js';
import type { PerfDecision } from './PerfDecision.js';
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

export namespace PerfBlocker {
  export type PropertyKeys = 'blockerId' | 'decisionId' | 'stageId' | 'status' | 'summary';

  export interface Links {
    readonly decision: $SingleLinkAccessor<PerfDecision>;
    readonly stage: $SingleLinkAccessor<PerfStage>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'BlockerId'
     */
    readonly blockerId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'DecisionId'
     */
    readonly decisionId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'StageId'
     */
    readonly stageId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Status'
     */
    readonly status: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'Summary'
     */
    readonly summary: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<PerfBlocker, PerfBlocker.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PerfBlocker.Props = keyof PerfBlocker.Props,
  > = $Osdk.Instance<PerfBlocker, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PerfBlocker.Props = keyof PerfBlocker.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface PerfBlocker extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'PerfBlocker';
  primaryKeyApiName: 'blockerId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: PerfBlocker.ObjectSet;
    props: PerfBlocker.Props;
    linksType: PerfBlocker.Links;
    strictProps: PerfBlocker.StrictProps;
    requiredProps: 'blockerId';
    apiName: 'PerfBlocker';
    description: 'What stops a stage, and the decision that resolved it.';
    displayName: 'Perf Blocker';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      decision: $ObjectMetadata.Link<PerfDecision, false>;
      stage: $ObjectMetadata.Link<PerfStage, false>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'blockerId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'BlockerId'
       */
      blockerId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'DecisionId'
       */
      decisionId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'StageId'
       */
      stageId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Status'
       */
      status: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Summary'
       */
      summary: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.PerfBlocker';
    status: 'ACTIVE';
    titleProperty: 'summary';
    type: 'object';
    visibility: undefined;
  };
}

export const PerfBlocker = {
  type: 'object',
  apiName: 'PerfBlocker',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'blockerId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.PerfBlocker',
  },
} satisfies PerfBlocker & { internalDoNotUseMetadata: { rid: string } } as PerfBlocker;
