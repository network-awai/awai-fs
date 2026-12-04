export type ActorKind = "human" | "agent";
export type ConfirmMode = "none" | "card";
export type AwaiFsNounVerb =
  | "awaifs.root.seal"
  | "awaifs.pack.register"
  | "awaifs.custody.seal";

export interface AwaiFsOperationSpec {
  readonly nounVerb: AwaiFsNounVerb;
  readonly actionApiName: string;
  readonly targetObjectApiName: string;
  readonly confirmMode: ConfirmMode;
  readonly summaryJa: string;
}

export const AWAIFS_SEMANTIC_OPERATIONS: readonly AwaiFsOperationSpec[] = [
  {
    nounVerb: "awaifs.root.seal",
    actionApiName: "seal-forest-root",
    targetObjectApiName: "PrivateForestRoot",
    confirmMode: "none",
    summaryJa: "24バイトnonce・SHA-256既定CIDハッシュで暗号化Forestルートを記録する",
  },
  {
    nounVerb: "awaifs.pack.register",
    actionApiName: "register-ciphertext-pack",
    targetObjectApiName: "CiphertextPack",
    confirmMode: "none",
    summaryJa: "資源境界内のCARv1暗号文パックを登録する",
  },
  {
    nounVerb: "awaifs.custody.seal",
    actionApiName: "seal-custody-envelope",
    targetObjectApiName: "CustodyEnvelope",
    confirmMode: "card",
    summaryJa: "暗黙ロールバック禁止・呼び出し元指定ルートで鍵保護エンベロープを封印する",
  },
] as const;

export const AWAIFS_SCREENS = [
  { screenKey: "awaifs.roots", primaryObjectApiName: "PrivateForestRoot", supportedOps: ["awaifs.root.seal"] },
  { screenKey: "awaifs.packs", primaryObjectApiName: "CiphertextPack", supportedOps: ["awaifs.pack.register"] },
  { screenKey: "awaifs.custody", primaryObjectApiName: "CustodyEnvelope", supportedOps: ["awaifs.custody.seal"] },
] as const;

export const MAX_CAR_BLOCKS = 10_000;
export const MAX_CAR_BYTES = 256 * 1024 * 1024;
export const MAX_BLOCK_PLAINTEXT_BYTES = 262_104;

const FORBIDDEN_SECRET_KEYS = new Set([
  "plaintext",
  "content",
  "rawbytes",
  "rootkey",
  "privatekey",
  "passphrase",
]);
const ALLOWED_CID_HASHES = new Set(["sha256", "blake3"]);

export function validateAwaiFsOperation(input: {
  nounVerb: AwaiFsNounVerb;
  cardConfirmed?: boolean;
  fields: Record<string, string | number | boolean>;
}): AwaiFsOperationSpec {
  const spec = AWAIFS_SEMANTIC_OPERATIONS.find((item) => item.nounVerb === input.nounVerb);
  if (!spec) {
    throw new Error(`AWAIFS_UNKNOWN_OPERATION: ${String(input.nounVerb)}`);
  }

  for (const key of Object.keys(input.fields)) {
    if (FORBIDDEN_SECRET_KEYS.has(key.toLowerCase())) {
      throw new Error("AWAIFS_PLAINTEXT_OR_KEY_FORBIDDEN");
    }
  }

  if (spec.confirmMode === "card" && !input.cardConfirmed) {
    throw new Error("AWAIFS_CONFIRMATION_CARD_REQUIRED");
  }

  if (input.nounVerb === "awaifs.root.seal") {
    if (Number(input.fields.nonceBytes) !== 24) {
      throw new Error("AWAIFS_NONCE_12_FORBIDDEN");
    }
    const cidHash = String(input.fields.cidHash ?? "sha256");
    if (!ALLOWED_CID_HASHES.has(cidHash)) {
      throw new Error("AWAIFS_UNSUPPORTED_CID_HASH");
    }
    const blockCount = Number(input.fields.blockCount);
    if (!Number.isSafeInteger(blockCount) || blockCount < 0 || blockCount > MAX_CAR_BLOCKS) {
      throw new Error("AWAIFS_ADMISSION_BOUND_EXCEEDED");
    }
  }

  if (input.nounVerb === "awaifs.pack.register") {
    if (String(input.fields.carVersion ?? "") !== "carv1") {
      throw new Error("AWAIFS_CARV1_REQUIRED");
    }
    const cidHash = String(input.fields.cidHash ?? "sha256");
    if (!ALLOWED_CID_HASHES.has(cidHash)) {
      throw new Error("AWAIFS_UNSUPPORTED_CID_HASH");
    }
    const blocks = Number(input.fields.blockCount);
    const bytes = Number(input.fields.byteLength);
    const maxPt = Number(input.fields.maxBlockPlaintextBytes);
    if (
      !Number.isSafeInteger(blocks) ||
      blocks < 0 ||
      blocks > MAX_CAR_BLOCKS ||
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      bytes > MAX_CAR_BYTES ||
      !Number.isSafeInteger(maxPt) ||
      maxPt < 0 ||
      maxPt > MAX_BLOCK_PLAINTEXT_BYTES
    ) {
      throw new Error("AWAIFS_ADMISSION_BOUND_EXCEEDED");
    }
  }

  if (input.nounVerb === "awaifs.custody.seal") {
    if (input.fields.callerSuppliedRoot !== true || input.fields.implicitRollbackAllowed !== false) {
      throw new Error("AWAIFS_IMPLICIT_ROLLBACK_FORBIDDEN");
    }
  }

  return spec;
}

export function projectAwaiFsScreen(input: {
  screenKey: (typeof AWAIFS_SCREENS)[number]["screenKey"];
  records: readonly Record<string, unknown>[];
  cursor?: string;
  pageSize?: number;
}) {
  const offset = Number(input.cursor ?? "0") || 0;
  const pageSize = Math.max(1, Math.min(50, input.pageSize ?? 20));
  const slice = input.records.slice(offset, offset + pageSize);
  const nextCursor = offset + pageSize < input.records.length ? String(offset + pageSize) : null;

  return {
    "screen/status": "ready" as const,
    screenKey: input.screenKey,
    locale: "ja" as const,
    defaultCidHash: "sha256" as const,
    items: slice,
    pagination: {
      total: input.records.length,
      nextCursor,
    },
  };
}
