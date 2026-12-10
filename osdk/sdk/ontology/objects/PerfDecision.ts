import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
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

export namespace PerfDecision {
  export type PropertyKeys = 'decidedAt' | 'decisionId' | 'summary';

  export interface Links {
    readonly resolvedBlockers: PerfBlocker.ObjectSet;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'DecidedAt'
     */
    readonly decidedAt: $PropType['timestamp'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'DecisionId'
     */
    readonly decisionId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'Summary'
     */
    readonly summary: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<PerfDecision, PerfDecision.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PerfDecision.Props = keyof PerfDecision.Props,
  > = $Osdk.Instance<PerfDecision, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof PerfDecision.Props = keyof PerfDecision.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface PerfDecision extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'PerfDecision';
  primaryKeyApiName: 'decisionId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: PerfDecision.ObjectSet;
    props: PerfDecision.Props;
    linksType: PerfDecision.Links;
    strictProps: PerfDecision.StrictProps;
    requiredProps: 'decisionId';
    apiName: 'PerfDecision';
    description: 'An owner decision that the performance work depends on.';
    displayName: 'Perf Decision';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      resolvedBlockers: $ObjectMetadata.Link<PerfBlocker, true>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'decisionId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'DecidedAt'
       */
      decidedAt: $PropertyDef<'timestamp', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'DecisionId'
       */
      decisionId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'Summary'
       */
      summary: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.PerfDecision';
    status: 'ACTIVE';
    titleProperty: 'summary';
    type: 'object';
    visibility: undefined;
  };
}

export const PerfDecision = {
  type: 'object',
  apiName: 'PerfDecision',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'decisionId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.PerfDecision',
  },
} satisfies PerfDecision & { internalDoNotUseMetadata: { rid: string } } as PerfDecision;
