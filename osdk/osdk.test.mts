import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  assertLoopbackEndpoint,
  ONTOLOGY_API_NAME,
  resolveAwaiFsOsdk,
  type ApprovalAuditEntry,
} from "./client.mts";
import {
  AWAIFS_SCREENS,
  AWAIFS_SEMANTIC_OPERATIONS,
  MAX_BLOCK_PLAINTEXT_BYTES,
  MAX_CAR_BLOCKS,
  MAX_CAR_BYTES,
  projectAwaiFsScreen,
  validateAwaiFsOperation,
} from "./semantic-view.mts";
import { $Objects } from "./sdk/dist/index.js";

const ONTOLOGY_RID = "ri.ontology.main.ontology.awai-fs";
const osdkDir = import.meta.dirname;

function createInProcessFoundryFetch(options?: { validActionResult?: "VALID" | "INVALID" }) {
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const reqUrl = input instanceof Request ? input.url : String(input);
    const parsed = new URL(reqUrl);
    const pathname = parsed.pathname;
    const url = parsed.pathname + parsed.search;
    const method = (input instanceof Request ? input.method : init?.method ?? "GET").toUpperCase();

    let rawBody = "";
    if (input instanceof Request) {
      rawBody = await input.clone().text();
    } else if (typeof init?.body === "string") {
      rawBody = init.body;
    }
    const parsedBody = rawBody ? JSON.parse(rawBody) : undefined;
    requests.push({ method, url, body: parsedBody });

    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "content-type": "application/json" },
      });

    if (method === "GET" && pathname === "/api/v2/ontologies") {
      return json({
        data: [{ apiName: ONTOLOGY_API_NAME, rid: ONTOLOGY_RID, displayName: "Awai FS" }],
      });
    }
    if (method === "GET" && pathname === `/api/v2/ontologies/${ONTOLOGY_RID}/objectTypes/PrivateForestRoot/fullMetadata`) {
      return json({
        objectType: {
          apiName: "PrivateForestRoot",
          displayName: "Private Forest Root",
          pluralDisplayName: "Private Forest Roots",
          primaryKey: "rootObjectId",
          titleProperty: "rootCid",
          status: "ACTIVE",
          icon: { type: "blueprint", name: "folder-close", color: "#2D72D2" },
          rid: "ri.ontology.main.object-type.private-forest-root",
          properties: {
            rootObjectId: { dataType: { type: "string" }, displayName: "Root Object Id" },
            ownerDid: { dataType: { type: "string" }, displayName: "Owner Did" },
            wnfsSpecVersion: { dataType: { type: "string" }, displayName: "Wnfs Spec Version" },
            cidHash: { dataType: { type: "string" }, displayName: "Cid Hash" },
            rootCid: { dataType: { type: "string" }, displayName: "Root Cid" },
            nonceBytes: { dataType: { type: "integer" }, displayName: "Nonce Bytes" },
            blockCount: { dataType: { type: "integer" }, displayName: "Block Count" },
            sealedAt: { dataType: { type: "timestamp" }, displayName: "Sealed At" },
          },
        },
        linkTypes: [],
        implementsInterfaces: [],
        implementsInterfaces2: {},
        sharedPropertyTypeMapping: {},
      });
    }
    if (method === "POST" && pathname.includes("/objectSets/loadObjects")) {
      return json({
        data: [
          {
            __apiName: "PrivateForestRoot",
            __primaryKey: "root-1",
            __title: "bafy-root-cid-1",
            rootObjectId: "root-1",
            ownerDid: "did:key:z6MkOwner",
            wnfsSpecVersion: "0.3.0",
            cidHash: "sha256",
            rootCid: "bafy-root-cid-1",
            nonceBytes: 24,
            blockCount: 12,
            sealedAt: "2026-12-04T00:00:00.000Z",
          },
        ],
        nextPageToken: undefined,
        totalCount: "1",
      });
    }
    if (method === "GET" && pathname.includes("/actionTypes/")) {
      const actionApiName = pathname.split("/actionTypes/")[1] ?? "seal-custody-envelope";
      const ontologyRaw = JSON.parse(await readFile(join(osdkDir, "ontology.json"), "utf8")) as {
        ontology: {
          actionTypes: Record<string, { actionType: { metadata: { apiName: string; parameters: Record<string, { type: { type: string } }> } } }>;
        };
      };
      const entry = Object.values(ontologyRaw.ontology.actionTypes).find(
        (a) => a.actionType.metadata.apiName === actionApiName,
      );
      const parameters = Object.fromEntries(
        Object.entries(entry?.actionType.metadata.parameters ?? {}).map(([k, v]) => [
          k,
          { dataType: { type: v.type.type }, required: true },
        ]),
      );
      return json({
        apiName: actionApiName,
        displayName: actionApiName,
        status: "ACTIVE",
        rid: `ri.actions.main.action-type.${actionApiName}`,
        parameters,
        operations: [],
      });
    }
    if (method === "POST" && pathname.includes("/actions/") && pathname.endsWith("/apply")) {
      return json({
        validation: {
          result: options?.validActionResult ?? "VALID",
          submissionCriteria: [],
          parameters: {},
        },
      });
    }
    return json({ errorCode: "NOT_FOUND", errorName: "NotFound" }, 404);
  };

  return { fetchImpl, requests };
}

test("ontology.json has unique property displayNames and zero functionRules", async () => {
  const raw = JSON.parse(await readFile(join(osdkDir, "ontology.json"), "utf8")) as {
    ontology: {
      objectTypes: Record<string, { objectType: { propertyTypes: Record<string, { displayMetadata?: { displayName?: string } }> } }>;
      actionTypes: Record<string, { actionType: { actionTypeLogic: { logic: { rules: Array<{ type: string }> } } } }>;
    };
  };

  for (const [objKey, entry] of Object.entries(raw.ontology.objectTypes)) {
    const names = Object.values(entry.objectType.propertyTypes).map((p) => p.displayMetadata?.displayName);
    assert.equal(new Set(names).size, names.length, `Duplicate property displayName in ${objKey}: ${names.join(",")}`);
  }
  for (const [actKey, entry] of Object.entries(raw.ontology.actionTypes)) {
    const rules = entry.actionType.actionTypeLogic.logic.rules;
    assert(rules.length > 0, `Action ${actKey} must have declarative rules`);
    assert(rules.every((r) => r.type !== "functionRule"), `Action ${actKey} must not use functionRule`);
  }
});

test("enforces 24-byte nonces, WNFS admission bounds, explicit root / no implicit rollback, and zero plaintext/key fields", () => {
  assert.throws(
    () =>
      validateAwaiFsOperation({
        nounVerb: "awaifs.root.seal",
        fields: { nonceBytes: 12, cidHash: "sha256", blockCount: 1 },
      }),
    /AWAIFS_NONCE_12_FORBIDDEN/,
  );

  assert.throws(
    () =>
      validateAwaiFsOperation({
        nounVerb: "awaifs.pack.register",
        fields: {
          carVersion: "carv1",
          cidHash: "blake3",
          blockCount: MAX_CAR_BLOCKS + 1,
          byteLength: 1024,
          maxBlockPlaintextBytes: 1024,
        },
      }),
    /AWAIFS_ADMISSION_BOUND_EXCEEDED/,
  );

  assert.throws(
    () =>
      validateAwaiFsOperation({
        nounVerb: "awaifs.pack.register",
        fields: {
          carVersion: "carv1",
          cidHash: "sha256",
          blockCount: 10,
          byteLength: MAX_CAR_BYTES + 1,
          maxBlockPlaintextBytes: MAX_BLOCK_PLAINTEXT_BYTES,
        },
      }),
    /AWAIFS_ADMISSION_BOUND_EXCEEDED/,
  );

  assert.throws(
    () =>
      validateAwaiFsOperation({
        nounVerb: "awaifs.custody.seal",
        cardConfirmed: true,
        fields: {
          callerSuppliedRoot: false,
          implicitRollbackAllowed: true,
        },
      }),
    /AWAIFS_IMPLICIT_ROLLBACK_FORBIDDEN/,
  );

  assert.throws(
    () =>
      validateAwaiFsOperation({
        nounVerb: "awaifs.root.seal",
        fields: {
          nonceBytes: 24,
          cidHash: "sha256",
          blockCount: 1,
          rootKey: "never-allowed",
        },
      }),
    /AWAIFS_PLAINTEXT_OR_KEY_FORBIDDEN/,
  );
});

test("semantic screens project default sha256 cidHash and pagination cleanly", () => {
  assert.equal(AWAIFS_SCREENS.length, 3);
  assert.equal(AWAIFS_SEMANTIC_OPERATIONS.length, 3);
  const screen = projectAwaiFsScreen({
    screenKey: "awaifs.roots",
    records: [{ rootObjectId: "r1" }, { rootObjectId: "r2" }],
    cursor: "0",
    pageSize: 1,
  });
  assert.equal(screen["screen/status"], "ready");
  assert.equal(screen.defaultCidHash, "sha256");
  assert.equal(screen.pagination.nextCursor, "1");
});

test("loopback adapter refuses non-loopback endpoints and denied consent", async () => {
  assert.throws(() => assertLoopbackEndpoint("https://awaifs.example.com:8788"), /OSDK_NON_LOOPBACK_REFUSED/);
  const audits: ApprovalAuditEntry[] = [];
  await assert.rejects(
    () =>
      resolveAwaiFsOsdk(
        {
          mode: "require",
          token: "tok-awaifs",
          consent: async () => false,
          onAudit: (e) => audits.push(e),
        },
        {
          nounVerb: "awaifs.custody.seal",
          actorKind: "human",
          cardConfirmed: true,
          fields: {
            envelopeId: "env-1",
            rootObjectId: "root-1",
            ownerDid: "did:key:z6MkOwner",
            envelopeFormat: "kotoba-hybrid-v1",
            implicitRollbackAllowed: false,
            callerSuppliedRoot: true,
            sealedAt: "2026-12-04T00:00:00.000Z",
          },
        },
      ),
    /OSDK_CONSENT_REQUIRED/,
  );
  assert.equal(audits[0]?.decision, "denied");
});

test("real @osdk/client loads PrivateForestRoot and runs single-use $validateOnly on seal-custody-envelope", async () => {
  const { fetchImpl, requests } = createInProcessFoundryFetch({ validActionResult: "VALID" });
  const audits: ApprovalAuditEntry[] = [];
  const fields = {
    envelopeId: "env-1",
    rootObjectId: "root-1",
    ownerDid: "did:key:z6MkOwner",
    envelopeFormat: "kotoba-hybrid-v1",
    implicitRollbackAllowed: false,
    callerSuppliedRoot: true,
    sealedAt: "2026-12-04T00:00:00.000Z",
  };

  const resolved = await resolveAwaiFsOsdk(
    {
      mode: "require",
      token: "tok-awaifs",
      consent: async (p) => p.confirmMode === "card",
      onAudit: (e) => audits.push(e),
      fetchImpl,
    },
    {
      nounVerb: "awaifs.custody.seal",
      actorKind: "human",
      cardConfirmed: true,
      fields,
    },
  );

  assert.equal(resolved.route, "osdk");
  const roots = await resolved.client($Objects.PrivateForestRoot).fetchPage({ $pageSize: 5 });
  assert.equal(roots.data[0]?.rootObjectId, "root-1");

  const validation = await resolved.validateOnly("awaifs.custody.seal", fields);
  assert.equal(validation.result, "VALID");
  assert.equal(audits[0]?.dryRunPassed, true);
  assert(requests.some((r) => r.url.includes("/actions/seal-custody-envelope/apply")));
  await assert.rejects(() => resolved.validateOnly("awaifs.custody.seal", fields), /OSDK_ACTION_MISMATCH/);
});
