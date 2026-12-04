import { createClient } from "@osdk/client";
import { $Actions } from "./sdk/dist/index.js";
import {
  AWAIFS_SEMANTIC_OPERATIONS,
  validateAwaiFsOperation,
  type ActorKind,
  type AwaiFsNounVerb,
  type ConfirmMode,
} from "./semantic-view.mts";

export const LOOPBACK_ORIGIN = "http://127.0.0.1:8788";
export const ONTOLOGY_API_NAME = "awai-fs";

export type OsdkMode = "off" | "auto" | "require";
export type ActionFields = Record<string, string | number | boolean>;

export interface ConsentPrompt {
  readonly actionApiName: string;
  readonly nounVerb: AwaiFsNounVerb;
  readonly target: string;
  readonly endpoint: string;
  readonly actorKind: ActorKind;
  readonly confirmMode: ConfirmMode;
  readonly fields: Readonly<ActionFields>;
}

export interface ApprovalAuditEntry {
  readonly actionApiName: string;
  readonly nounVerb: AwaiFsNounVerb;
  readonly actorKind: ActorKind;
  readonly confirmMode: ConfirmMode;
  readonly dryRunPassed: boolean;
  readonly decision: "approved" | "denied";
  readonly recordedAt: string;
}

export interface AdapterOptions {
  mode?: OsdkMode;
  token?: string;
  endpoint?: string;
  consent: (operation: ConsentPrompt) => Promise<boolean>;
  onAudit?: (entry: ApprovalAuditEntry) => void;
  fetchImpl?: typeof fetch;
}

export interface ActionRequest {
  nounVerb: AwaiFsNounVerb;
  actorKind: ActorKind;
  cardConfirmed?: boolean;
  fields: ActionFields;
}

const sdkActions = Object.values($Actions) as Array<{
  unsanitizedApiName?: string;
  apiName?: string;
}>;

function stableFingerprint(fields: Readonly<ActionFields>): string {
  return JSON.stringify(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)));
}

export function assertLoopbackEndpoint(rawEndpoint: string): string {
  const parsed = new URL(rawEndpoint);
  if (parsed.origin !== LOOPBACK_ORIGIN || parsed.username || parsed.password || parsed.hash) {
    throw new Error("OSDK_NON_LOOPBACK_REFUSED");
  }
  return parsed.origin;
}

export async function resolveAwaiFsOsdk(options: AdapterOptions, request?: ActionRequest) {
  const mode: OsdkMode = options.mode ?? "off";
  const endpoint = assertLoopbackEndpoint(options.endpoint ?? LOOPBACK_ORIGIN);

  const localFallback = (reason: string) => {
    if (mode === "require") {
      throw new Error(`OSDK_REQUIRED: ${reason}`);
    }
    return { route: "local", reason, ontologyName: ONTOLOGY_API_NAME } as const;
  };

  if (mode === "off") return localFallback("disabled");
  if (!options.token) return localFallback("no-token");
  if (!request) return localFallback("no-authorized-operation");

  const spec = validateAwaiFsOperation({
    nounVerb: request.nounVerb,
    cardConfirmed: request.cardConfirmed,
    fields: request.fields,
  });

  const definition = sdkActions.find(
    (candidate) => candidate.unsanitizedApiName === spec.actionApiName || candidate.apiName === spec.actionApiName,
  );
  const catalogSpec = AWAIFS_SEMANTIC_OPERATIONS.find((c) => c.actionApiName === spec.actionApiName);
  if (!definition || !catalogSpec) {
    throw new Error("OSDK_ACTION_MISMATCH");
  }

  const transport = options.fetchImpl ?? fetch;
  const guardedFetch: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== endpoint || url.username || url.password || url.hash) {
      throw new Error("OSDK_NON_LOOPBACK_REFUSED");
    }
    return transport(input, {
      ...init,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(3_000),
    });
  };

  const payload = Object.freeze({ ...request.fields });
  const approved = await options.consent({
    actionApiName: spec.actionApiName,
    nounVerb: spec.nounVerb,
    target: spec.targetObjectApiName,
    endpoint,
    actorKind: request.actorKind,
    confirmMode: spec.confirmMode,
    fields: payload,
  });

  if (!approved) {
    options.onAudit?.({
      actionApiName: spec.actionApiName,
      nounVerb: spec.nounVerb,
      actorKind: request.actorKind,
      confirmMode: spec.confirmMode,
      dryRunPassed: false,
      decision: "denied",
      recordedAt: new Date().toISOString(),
    });
    throw new Error("OSDK_CONSENT_REQUIRED");
  }

  let response: Response;
  try {
    response = await guardedFetch(`${endpoint}/api/v2/ontologies`, {
      headers: { authorization: `Bearer ${options.token}` },
    });
  } catch {
    return localFallback("unreachable");
  }
  if (!response.ok) {
    throw new Error(`OSDK_DISCOVERY_FAILED: ${response.status}`);
  }

  const body = (await response.json()) as { data?: Array<{ apiName: string; rid: string }> };
  const rid = body.data?.find((entry) => entry.apiName === ONTOLOGY_API_NAME)?.rid;
  if (!rid) return localFallback("ontology-missing");
  if (!/^ri\.ontology\.[\w.-]+\.ontology\.[\w-]+$/.test(rid)) {
    throw new Error("OSDK_INVALID_ONTOLOGY");
  }

  const client = createClient(endpoint, rid, async () => options.token!, { logger: undefined }, guardedFetch);
  const runner = client(definition as never) as {
    applyAction: (params: ActionFields, opts: { $validateOnly?: boolean }) => Promise<{ result?: string }>;
  };

  let used = false;
  const expectedFingerprint = stableFingerprint(payload);

  async function validateOnly(candidateNounVerb: AwaiFsNounVerb, params: ActionFields) {
    if (used || candidateNounVerb !== spec.nounVerb || stableFingerprint(params) !== expectedFingerprint) {
      throw new Error("OSDK_ACTION_MISMATCH");
    }
    used = true;
    const validation = await runner.applyAction(payload, { $validateOnly: true });
    const dryRunPassed = validation?.result === "VALID";
    options.onAudit?.({
      actionApiName: spec.actionApiName,
      nounVerb: spec.nounVerb,
      actorKind: request!.actorKind,
      confirmMode: spec.confirmMode,
      dryRunPassed,
      decision: "approved",
      recordedAt: new Date().toISOString(),
    });
    if (!dryRunPassed) {
      throw new Error("OSDK_VALIDATION_REJECTED");
    }
    return validation;
  }

  return {
    route: "osdk",
    ontologyName: ONTOLOGY_API_NAME,
    rid,
    client,
    validateOnly,
  } as const;
}
