// Shared encodings of the Drive host (AWAI-4118). Contract: app-hozon tauri/docs/drive-host-ipc.md.
import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";

export const MAX_BLOCK_BYTES = 262_144;
export const MAX_CONTROL_BYTES = 1 << 20;

export type ErrorCode =
  | "unauthorized" | "version-unsupported" | "too-large" | "cid-mismatch"
  | "closure-unknown" | "closure-stale" | "closure-bad-signature" | "closure-digest-mismatch"
  | "closure-conflict" | "closure-too-large" | "manifest-stale" | "busy" | "volume-absent"
  | "no-space" | "read-only" | "stopped" | "quota-exceeded" | "idempotency-conflict"
  | "commit-unknown" | "internal-error"
  // Not in the table of drive-host-ipc.md §4.5: an eviction whose stage conditions do not hold.
  | "eviction-refused";

export class HostError extends Error {
  readonly code: ErrorCode;
  readonly reason: string;
  constructor(code: ErrorCode, reason: string) {
    super(`${code}: ${reason}`);
    this.code = code;
    this.reason = reason;
  }
}

export type Json = null | boolean | number | string | readonly Json[] | { readonly [k: string]: Json };

/** Deterministic JSON: sorted keys, no whitespace, safe integers only. */
export function canonical(value: Json): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new HostError("internal-error", "non-integer in canonical value");
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v as Json)).join(",")}]`;
  const object = value as { readonly [k: string]: Json };
  return `{${Object.keys(object).sort().map((k) => `${JSON.stringify(k)}:${canonical(object[k]!)}`).join(",")}}`;
}

export const sha256 = (bytes: Uint8Array | string): Buffer => createHash("sha256").update(bytes).digest();
export const sha256Hex = (bytes: Uint8Array | string): string => sha256(bytes).toString("hex");

/** Binary CIDv1, sha2-256, 36 bytes, in lower-case hex. Codecs: raw (0x55) and dag-cbor (0x71). */
export type Cid = string;
const CID = /^01(55|71)1220[0-9a-f]{64}$/;
export const isCid = (value: unknown): value is Cid => typeof value === "string" && CID.test(value);
export const cidOf = (bytes: Uint8Array, codec: 0x55 | 0x71 = 0x55): Cid => `01${codec.toString(16)}1220${sha256Hex(bytes)}`;
export const matchesCid = (cid: Cid, bytes: Uint8Array): boolean => isCid(cid) && cid.slice(8) === sha256Hex(bytes);

/** Digest of a CID set: ascending, unique, 36-byte binary CIDs. */
export function cidSetDigest(cids: Iterable<Cid>): string {
  const sorted = [...new Set(cids)].sort();
  return sha256Hex(Buffer.from(sorted.join(""), "hex"));
}

const lengthPrefixed = (value: Uint8Array): Buffer => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(value.length);
  return Buffer.concat([head, value]);
};

/** awai-disk-format.md §11.1, candidate D: what the WAL carries instead of the client id. */
export function requestBind(clientId: string, requestId: string): string {
  return sha256Hex(Buffer.concat([
    Buffer.from("awai/v1/commit-request-bind\0"),
    lengthPrefixed(Buffer.from(clientId)),
    lengthPrefixed(Buffer.from(requestId, "hex")),
  ]));
}

/** 16 to 32 bytes in hex. All zero marks padding, never an id. */
export const isRequestId = (value: unknown): value is string =>
  typeof value === "string" && /^(?:[0-9a-f]{2}){16,32}$/.test(value) && !/^0+$/.test(value);
export const isId16 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);

/** What both sides sign or MAC when a client connects. Naming the volume stops another host from answering. */
export const transcript = (lineage: string, instance: string, handle: string, clientNonce: string, hostNonce: string): string =>
  ["awai/drive-host/v1", lineage, instance, handle, clientNonce, hostNonce].join("\n");

/** Ed25519 over canonical bytes, public key as 32-byte hex. */
export function verifyEd25519(publicKeyHex: string, message: string, signatureHex: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(publicKeyHex) || !/^[0-9a-f]{128}$/.test(signatureHex)) return false;
  const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(publicKeyHex, "hex")]), format: "der", type: "spki" });
  return verifySignature(null, Buffer.from(message), key, Buffer.from(signatureHex, "hex"));
}
