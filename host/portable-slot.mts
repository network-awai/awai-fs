// The part of the Portable-USB container that needs no key (AWAI-4124): the bytes that a keyslot
// authenticates, what a reader refuses, and who may say which blocks belong to the volume.
// Contract: network-awai-apex docs/awai-disk-format.md §21.4 and app-hozon
// tauri/docs/portable-usb-custody.md §2. Nothing here encrypts, derives a key or writes a medium, and
// host/volume.mts still refuses the profile. The format name is a draft until the outside review.
import { cidSetDigest, HostError, isCid, verifyEd25519, type Cid } from "./canon.mts";

export const PORTABLE_FORMAT = "awai.disk.portable.v3-draft";
/** The newest container version this code can read, and the writer version it is. */
export const PORTABLE_V = 3;
export const WRITER_VERSION = 1;
/** Built into the program: a medium cannot talk a reader into a weaker one. RFC 9106 §4, second choice. */
export const KDF_FLOOR = { m: 65_536, t: 3, p: 4, salt: 16 } as const;

export type Kdf =
  | { readonly alg: "argon2id"; readonly m: number; readonly t: number; readonly p: number; readonly salt: string }
  /** For the 256-bit recovery key, which has nothing to stretch. */
  | { readonly alg: "hkdf-sha-256"; readonly salt: string };
export interface SlotHeader {
  readonly format: string;
  readonly profile: "portable-usb";
  readonly v: number;
  /** 16 bytes in hex, like every byte string here. */
  readonly lineageId: string;
  readonly slot: { readonly index: number; readonly kind: "passphrase" | "recovery" };
  readonly kdf: Kdf;
  readonly wrap: { readonly alg: "aes-256-gcm-siv"; readonly nonce: string };
  readonly minWriterVersion: number;
}

// ---- canonical DAG-CBOR: shortest integers, map keys by length and then by bytes, no floats, no tags

type Cbor = number | string | Uint8Array | readonly Cbor[] | { readonly [k: string]: Cbor };
const bytesOf = (hex: string): Buffer => Buffer.from(hex, "hex");
function head(major: number, n: number): Buffer {
  if (!Number.isSafeInteger(n) || n < 0) throw new HostError("internal-error", "only whole numbers from 0 are encoded");
  if (n < 24) return Buffer.from([major << 5 | n]);
  if (n < 0x100) return Buffer.from([major << 5 | 24, n]);
  if (n < 0x1_0000) { const b = Buffer.from([major << 5 | 25, 0, 0]); b.writeUInt16BE(n, 1); return b; }
  if (n < 0x1_0000_0000) { const b = Buffer.from([major << 5 | 26, 0, 0, 0, 0]); b.writeUInt32BE(n, 1); return b; }
  const b = Buffer.alloc(9); b[0] = major << 5 | 27; b.writeBigUInt64BE(BigInt(n), 1); return b;
}
export function encodeCbor(value: Cbor): Buffer {
  if (typeof value === "number") return head(0, value);
  if (typeof value === "string") { const b = Buffer.from(value, "utf8"); return Buffer.concat([head(3, b.length), b]); }
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...(value as readonly Cbor[]).map(encodeCbor)]);
  const entries = Object.entries(value as Record<string, Cbor>).map(([k, v]) => [Buffer.from(k, "utf8"), v] as const)
    .sort(([a], [b]) => a.length - b.length || Buffer.compare(a, b));
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, v]) => [head(3, k.length), k, encodeCbor(v)])]);
}
function decodeCbor(bytes: Uint8Array): Cbor {
  const b = Buffer.from(bytes); let at = 0;
  const bad = (): never => { throw new HostError("stopped", "the slot header is not readable"); };
  const take = (n: number): Buffer => { if (n > b.length - at) bad(); at += n; return b.subarray(at - n, at); };
  const read = (depth: number): Cbor => {
    const first = take(1)[0]!, major = first >> 5, low = first & 31;
    const n = low < 24 ? low : low === 24 ? take(1)[0]! : low === 25 ? take(2).readUInt16BE() : low === 26 ? take(4).readUInt32BE() : low === 27 ? Number(take(8).readBigUInt64BE()) : bad();
    if (depth > 4 || !Number.isSafeInteger(n)) bad();
    if (major === 0) return n;
    if (major === 2) return new Uint8Array(take(n));
    if (major === 3) return take(n).toString("utf8");
    if (major !== 5) return bad();
    const out: Record<string, Cbor> = Object.create(null);
    for (let i = 0; i < n; i++) { const k = read(depth + 1); if (typeof k !== "string" || k in out) bad(); out[k as string] = read(depth + 1); }
    return out;
  };
  const value = read(0);
  // One header has one encoding. Another one would be another AAD for the same words.
  if (at !== b.length || !encodeCbor(value).equals(b)) bad();
  return value;
}

// ---- the slot header

const shape = (o: unknown, ...keys: string[]): o is Record<string, unknown> =>
  typeof o === "object" && o !== null && !(o instanceof Uint8Array) && !Array.isArray(o) && Object.keys(o).sort().join() === keys.sort().join();
const count = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const hexOf = (length: number, most = length) => (t: unknown): t is string => typeof t === "string" && /^([0-9a-f]{2})*$/.test(t) && t.length >= 2 * length && t.length <= 2 * most;

function check(h: SlotHeader): SlotHeader {
  const no = (why: string): never => { throw new HostError("stopped", `slot header: ${why}`); };
  if (!shape(h, "format", "profile", "v", "lineageId", "slot", "kdf", "wrap", "minWriterVersion")) no("its fields");
  // A raw container (§15.3) has another name and another classifier. Its slots are never taken for these.
  if (h.format !== PORTABLE_FORMAT || h.profile !== "portable-usb") no("another format");
  if (h.v !== PORTABLE_V) no("an unknown version");
  if (!hexOf(16)(h.lineageId) || !count(h.minWriterVersion) || h.minWriterVersion < 1) no("lineage or writer version");
  // How a passkey gives a key is not decided (custody §2.1), so there is no such slot yet.
  if (!shape(h.slot, "index", "kind") || !count(h.slot.index) || h.slot.index > 7 || !["passphrase", "recovery"].includes(h.slot.kind)) no("the slot");
  if (!shape(h.wrap, "alg", "nonce") || h.wrap.alg !== "aes-256-gcm-siv" || !hexOf(12)(h.wrap.nonce)) no("the wrapping");
  const k = h.kdf;
  if (h.slot.kind === "recovery") { if (!shape(k, "alg", "salt") || k.alg !== "hkdf-sha-256") no("the key derivation"); }
  else if (!shape(k, "alg", "m", "t", "p", "salt") || k.alg !== "argon2id" || ![k.m, k.t, k.p].every(count)) no("the key derivation");
  if (!hexOf(1, 64)(k.salt)) no("the salt");
  return h;
}
/** The bytes a keyslot authenticates: the header without the wrapped key and its tag. */
export function slotAad(header: SlotHeader): Buffer {
  const h = check(header);
  return encodeCbor({ ...h, lineageId: bytesOf(h.lineageId), slot: { ...h.slot }, kdf: { ...h.kdf, salt: bytesOf(h.kdf.salt) }, wrap: { ...h.wrap, nonce: bytesOf(h.wrap.nonce) } });
}
export function readSlot(bytes: Uint8Array): SlotHeader {
  const text = (v: Cbor): Cbor => v instanceof Uint8Array ? Buffer.from(v).toString("hex")
    : typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, Cbor>).map(([k, x]) => [k, text(x)])) : v;
  const value = decodeCbor(bytes);
  const header = check(text(value) as unknown as SlotHeader);
  // Text where bytes belong would read the same after `text`.
  if (!slotAad(header).equals(Buffer.from(bytes))) throw new HostError("stopped", "the slot header is not readable");
  return header;
}
/** Why a slot must not be tried, or null. A weak slot is refused; it is not opened in the weak way. */
export function slotRefusal(h: SlotHeader): "kdf-too-weak" | null {
  const k = h.kdf;
  const weak = k.salt.length < 2 * KDF_FLOOR.salt || (k.alg === "argon2id" && (k.m < KDF_FLOOR.m || k.t < KDF_FLOOR.t || k.p < KDF_FLOOR.p));
  return weak ? "kdf-too-weak" : null;
}
/** A new header for the same slot may never be weaker or let an older writer in again. */
export function assertNotWeaker(before: SlotHeader, after: SlotHeader): void {
  const a = check(before), b = check(after), no = (what: string): never => { throw new HostError("stopped", `${what} may not go down`); };
  if (a.lineageId !== b.lineageId || a.slot.index !== b.slot.index || a.slot.kind !== b.slot.kind) throw new HostError("stopped", "another slot");
  if (b.minWriterVersion < a.minWriterVersion) no("the oldest allowed writer");
  if (a.kdf.alg === "argon2id" && b.kdf.alg === "argon2id" && (b.kdf.m < a.kdf.m || b.kdf.t < a.kdf.t || b.kdf.p < a.kdf.p)) no("the key derivation");
  if (b.kdf.salt.length < a.kdf.salt.length) no("the length of the salt");
}

// ---- may it be opened (§21.4, the table; the first line that fits decides)

export interface Outside {
  /** Version in the outer shell, or null when the shell is not readable. */
  readonly v: number | null;
  /** From the authenticated area, or null when it could not be authenticated. */
  readonly minWriterVersion: number | null;
  /** From the sidecar. A hint: it decides nothing. */
  readonly hint?: number;
}
export function openAs(o: Outside, writer: number = WRITER_VERSION): "stopped" | "read-only" | "read-write" {
  if (o.v !== PORTABLE_V) return "stopped";
  if (!count(o.minWriterVersion) || o.minWriterVersion < 1) return "stopped";
  return o.minWriterVersion > writer ? "read-only" : "read-write";
}

// ---- which blocks belong to the volume (custody §2.8, and AWAI-4137: the closure lives in the container)

export interface PortableManifest {
  readonly v: 1;
  readonly namespaceId: string;
  readonly rootCid: Cid;
  readonly epoch: number;
  readonly mode: "inline" | "chunked";
  readonly chunkCount: number;
  /** Digest of the closure, and of every block that the volume holds. */
  readonly digest: string;
  readonly membershipDigest: string;
}
const MANIFEST = ["v", "namespaceId", "rootCid", "epoch", "mode", "chunkCount", "digest", "membershipDigest"] as const;
export function manifestBytes(m: PortableManifest): Buffer {
  if (!shape(m, ...MANIFEST) || m.v !== 1 || !hexOf(16)(m.namespaceId) || !isCid(m.rootCid) || !count(m.epoch) || !["inline", "chunked"].includes(m.mode)
    || !count(m.chunkCount) || (m.mode === "inline") !== (m.chunkCount === 0) || !hexOf(32)(m.digest) || !hexOf(32)(m.membershipDigest)) throw new HostError("stopped", "the manifest is not readable");
  return encodeCbor({ ...m, namespaceId: bytesOf(m.namespaceId), rootCid: bytesOf(m.rootCid), digest: bytesOf(m.digest), membershipDigest: bytesOf(m.membershipDigest) });
}
/** What the owner signs. The prefix keeps it apart from every other signature of the same key. */
export const manifestText = (m: PortableManifest): string => `awai/portable-manifest/v1\n${manifestBytes(m).toString("hex")}`;

/**
 * The closure and the membership of a container on a device that has never seen it. `owner` was pinned
 * from the authenticated header or a pairing. A key that only the manifest names proves nothing.
 */
export function readMembership(m: PortableManifest, signature: string, owner: string | null, closure: readonly Cid[], members: readonly Cid[]): { closure: Set<Cid>; members: Set<Cid> } {
  if (!owner) throw new HostError("stopped", "no pinned owner key");
  if (!verifyEd25519(owner, manifestText(m), signature)) throw new HostError("stopped", "the manifest is not signed by the owner");
  const c = new Set(closure), all = new Set(members);
  if (cidSetDigest(c) !== m.digest || cidSetDigest(all) !== m.membershipDigest) throw new HostError("stopped", "the lists are not those of the manifest");
  if (!c.has(m.rootCid) || [...c].some((cid) => !all.has(cid))) throw new HostError("stopped", "the closure is not complete");
  return { closure: c, members: all };
}
