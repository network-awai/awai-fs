// AWAI-4595 M3: hierarchical awaifs-wal v2 style FilterSlab for layered mounts.
// 3-byte + 4-byte multiplicative gram filters (ASCII case-folded, matching the
// reference design) deduplicated by SHA-256 of filter bytes. One immutable
// slab holds shared L0/L1/L2 filters; a per-worktree O(delta) index overlays
// L3 copy-ups and whiteouts. Hits are always verified against exact content,
// so literal-substring search has 0 false negatives by construction.
import { createHash } from "node:crypto";
import fs from "node:fs";

export const MAX_FILTER_FILE_BYTES = 1024 * 1024;

function foldAscii(b: number): number {
  return b >= 65 && b <= 90 ? b + 32 : b;
}

export function gramHash16(b0: number, b1: number, b2: number): number {
  const w = (foldAscii(b0) | (foldAscii(b1) << 8) | (foldAscii(b2) << 16)) >>> 0;
  return Math.imul(w, 2654435761) >>> 16;
}

export function gram4Hash16(b0: number, b1: number, b2: number, b3: number): number {
  const w = (foldAscii(b0) | (foldAscii(b1) << 8) | (foldAscii(b2) << 16) | (foldAscii(b3) << 24)) >>> 0;
  return Math.imul(w ^ 0x9e3779b9, 2246822519) >>> 16;
}

export function filterByteLenForSize(size: number): number {
  if (size <= 0 || size > MAX_FILTER_FILE_BYTES) return 0;
  if (size <= 128) return 64;
  if (size <= 512) return 128;
  if (size <= 2048) return 256;
  if (size <= 8192) return 1024;
  if (size <= 32768) return 2048;
  if (size <= 65536) return 4096;
  return 8192;
}

export function buildFilterBytes(buf: Buffer, byteLen: number): Buffer {
  const out = Buffer.alloc(byteLen);
  if (byteLen <= 0) return out;
  const mask = (byteLen << 3) - 1;
  const n = buf.length;
  for (let i = 0; i + 2 < n; i += 1) {
    const bit3 = gramHash16(buf[i], buf[i + 1], buf[i + 2]) & mask;
    out[bit3 >>> 3] |= 1 << (bit3 & 7);
    if (i + 3 < n) {
      const bit4 = gram4Hash16(buf[i], buf[i + 1], buf[i + 2], buf[i + 3]) & mask;
      out[bit4 >>> 3] |= 1 << (bit4 & 7);
    }
  }
  return out;
}

export function filterMayContain(filter: Buffer | null, needle: Buffer): boolean {
  if (filter === null || filter.length === 0 || needle.length < 3) return true;
  const mask = (filter.length << 3) - 1;
  const bit = (h: number): boolean => (filter[h >>> 3]! & (1 << (h & 7))) !== 0;
  for (let i = 0; i + 2 < needle.length; i += 1) {
    if (!bit(gramHash16(needle[i]!, needle[i + 1]!, needle[i + 2]!) & mask)) return false;
    if (i + 3 < needle.length && !bit(gram4Hash16(needle[i]!, needle[i + 1]!, needle[i + 2]!, needle[i + 3]!) & mask)) return false;
  }
  return true;
}

export function filterKeyForBytes(filterBytes: Buffer): string {
  return "sha256:" + createHash("sha256").update(filterBytes).digest("hex");
}

export interface InternResult {
  key: string | null;
  filter: Buffer | null;
  dedupHit: boolean;
  bytesStored: number;
}

export class FilterSlab {
  private readonly byKey = new Map<string, Buffer>();
  private slabBytes = 0;
  private dedupHits = 0;
  private internCalls = 0;

  intern(content: Buffer): InternResult {
    this.internCalls++;
    const byteLen = filterByteLenForSize(content.length);
    if (byteLen === 0) return { key: null, filter: null, dedupHit: false, bytesStored: 0 };
    const bytes = buildFilterBytes(content, byteLen);
    const key = filterKeyForBytes(bytes);
    const existing = this.byKey.get(key);
    if (existing) {
      this.dedupHits++;
      return { key, filter: existing, dedupHit: true, bytesStored: 0 };
    }
    this.byKey.set(key, bytes);
    this.slabBytes += bytes.length;
    return { key, filter: bytes, dedupHit: false, bytesStored: bytes.length };
  }

  get(key: string | null): Buffer | null {
    if (key === null) return null;
    return this.byKey.get(key) ?? null;
  }

  entries(): Array<{ key: string; filter: Buffer }> {
    return [...this.byKey.entries()].map(([key, filter]) => ({ key, filter }));
  }

  restoreEntry(key: string, filter: Buffer): void {
    if (filterKeyForBytes(filter) !== key) throw new Error("slab-entry-digest-mismatch");
    if (!this.byKey.has(key)) {
      this.byKey.set(key, Buffer.from(filter));
      this.slabBytes += filter.length;
    }
  }

  restoreCounters(internCalls: number, dedupHits: number): void {
    if (Number.isInteger(internCalls) && internCalls >= 0) this.internCalls = internCalls;
    if (Number.isInteger(dedupHits) && dedupHits >= 0) this.dedupHits = dedupHits;
  }

  stats(): { uniqueFilters: number; slabBytes: number; internCalls: number; dedupHits: number } {
    return { uniqueFilters: this.byKey.size, slabBytes: this.slabBytes, internCalls: this.internCalls, dedupHits: this.dedupHits };
  }
}

export interface FilterIndexEntry {
  key: string | null;
  size: number;
}

export interface HierarchicalFilterStats {
  sharedEntries: number;
  sharedUniqueFilters: number;
  sharedSlabBytes: number;
  sharedDedupHits: number;
  deltaEntries: number;
  whiteouts: number;
  deltaUniqueFilters: number;
  deltaSlabBytes: number;
  effectiveEntries: number;
  dedupRatio: number;
}

export class HierarchicalFilter {
  readonly sharedSlab: FilterSlab;
  readonly deltaSlab = new FilterSlab();
  private readonly sharedMap = new Map<string, FilterIndexEntry>();
  private readonly deltaMap = new Map<string, FilterIndexEntry | null>();

  constructor(sharedSlab?: FilterSlab) {
    this.sharedSlab = sharedSlab ?? new FilterSlab();
  }

  sharedPaths(): string[] {
    return [...this.sharedMap.keys()];
  }

  setShared(path: string, content: Buffer): void {
    const r = this.sharedSlab.intern(content);
    this.sharedMap.set(path, { key: r.key, size: content.length });
  }

  setDelta(path: string, content: Buffer | null): void {
    if (content === null) {
      this.deltaMap.set(path, null);
      return;
    }
    const r = this.deltaSlab.intern(content);
    this.deltaMap.set(path, { key: r.key, size: content.length });
  }

  clearDelta(path: string): void {
    this.deltaMap.delete(path);
  }

  hasDelta(path: string): boolean {
    return this.deltaMap.has(path);
  }

  isWhiteout(path: string): boolean {
    return this.deltaMap.has(path) && this.deltaMap.get(path) === null;
  }

  paths(): string[] {
    return [...new Set<string>([...this.sharedMap.keys(), ...this.deltaMap.keys()])];
  }

  effectiveEntry(path: string): FilterIndexEntry | null | undefined {
    if (this.deltaMap.has(path)) return this.deltaMap.get(path);
    return this.sharedMap.get(path);
  }

  hasShared(path: string): boolean {
    return this.sharedMap.has(path);
  }

  search(needle: Buffer, readContent: (path: string) => Buffer | null): string[] {
    const hits: string[] = [];
    const paths = new Set<string>([...this.sharedMap.keys(), ...this.deltaMap.keys()]);
    for (const p of paths) {
      const eff = this.effectiveEntry(p);
      if (eff === undefined || eff === null) continue;
      const slab = this.deltaMap.has(p) ? this.deltaSlab : this.sharedSlab;
      if (!filterMayContain(slab.get(eff.key), needle)) continue;
      const content = readContent(p);
      if (content !== null && content.includes(needle)) hits.push(p);
    }
    hits.sort();
    return hits;
  }

  stats(): HierarchicalFilterStats {
    let deltaEntries = 0;
    let whiteouts = 0;
    for (const v of this.deltaMap.values()) {
      if (v === null) whiteouts++;
      else deltaEntries++;
    }
    const shared = this.sharedSlab.stats();
    const delta = this.deltaSlab.stats();
    const effective = new Set<string>();
    for (const p of this.sharedMap.keys()) if (!this.deltaMap.has(p)) effective.add(p);
    for (const [p, v] of this.deltaMap) if (v !== null) effective.add(p);
    const dedupRatio = shared.internCalls > 0 ? 1 - shared.uniqueFilters / shared.internCalls : 0;
    return {
      sharedEntries: this.sharedMap.size,
      sharedUniqueFilters: shared.uniqueFilters,
      sharedSlabBytes: shared.slabBytes,
      sharedDedupHits: shared.dedupHits,
      deltaEntries,
      whiteouts,
      deltaUniqueFilters: delta.uniqueFilters,
      deltaSlabBytes: delta.slabBytes,
      effectiveEntries: effective.size,
      dedupRatio: Math.round(dedupRatio * 1000000) / 1000000,
    };
  }
}

// ---- AWAI-4595 M3.5: deterministic binary .slab cache with SHA-256 header ----
// Layout: magic line, hex sha256(payload), hex internCalls, hex dedupHits,
// then payload entries "<key> <byteLen>" line followed by raw filter bytes.
// Loading verifies the header digest and every entry key fail-closed.

export const SLAB_MAGIC = "AWAI-SLAB-1";
export class SlabDigestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SlabDigestError";
  }
}
function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}
export function serializeSlab(slab: FilterSlab): Buffer {
  const entries = slab.entries().sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const parts: Buffer[] = [];
  for (const e of entries) {
    parts.push(Buffer.from(e.key + " " + e.filter.length + "\n", "utf8"));
    parts.push(e.filter);
  }
  const payload = Buffer.concat(parts);
  const st = slab.stats();
  const header = Buffer.from(SLAB_MAGIC + "\n" + sha256Hex(payload) + "\n" + st.internCalls.toString(16) + "\n" + st.dedupHits.toString(16) + "\n", "utf8");
  return Buffer.concat([header, payload]);
}
export function deserializeSlab(buf: Buffer): FilterSlab {
  const nl1 = buf.indexOf(10);
  if (nl1 < 0 || buf.subarray(0, nl1).toString("utf8") !== SLAB_MAGIC) throw new SlabDigestError("slab-bad-magic");
  let off = nl1 + 1;
  const takeLine = (): string => {
    const nl = buf.indexOf(10, off);
    if (nl < 0) throw new SlabDigestError("slab-truncated-header");
    const line = buf.subarray(off, nl).toString("utf8");
    off = nl + 1;
    return line;
  };
  const digest = takeLine();
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new SlabDigestError("slab-bad-digest-format");
  const internCalls = Number.parseInt(takeLine(), 16);
  const dedupHits = Number.parseInt(takeLine(), 16);
  if (!Number.isInteger(internCalls) || !Number.isInteger(dedupHits)) throw new SlabDigestError("slab-bad-counters");
  const payload = buf.subarray(off);
  if (sha256Hex(payload) !== digest) throw new SlabDigestError("slab-digest-mismatch");
  const slab = new FilterSlab();
  let pos = 0;
  while (pos < payload.length) {
    const nl = payload.indexOf(10, pos);
    if (nl < 0) throw new SlabDigestError("slab-truncated-entry");
    const meta = payload.subarray(pos, nl).toString("utf8");
    const sp = meta.indexOf(" ");
    if (sp < 0) throw new SlabDigestError("slab-bad-entry");
    const key = meta.slice(0, sp);
    const len = Number(meta.slice(sp + 1));
    if (!Number.isInteger(len) || len <= 0) throw new SlabDigestError("slab-bad-entry-length");
    const start = nl + 1;
    if (start + len > payload.length) throw new SlabDigestError("slab-truncated-entry");
    const bytes = payload.subarray(start, start + len);
    if (filterKeyForBytes(bytes) !== key) throw new SlabDigestError("slab-entry-digest-mismatch");
    slab.restoreEntry(key, bytes);
    pos = start + len;
  }
  slab.restoreCounters(internCalls, dedupHits);
  return slab;
}
export interface SlabLoadResult {
  slab: FilterSlab;
  status: "loaded" | "missing" | "rebuilt";
  error?: string;
  digest: string;
}
export function loadSlabFileOrRebuild(filePath: string): SlabLoadResult {
  let raw: Buffer;
  try {
    raw = fs.readFileSync(filePath);
  } catch {
    return { slab: new FilterSlab(), status: "missing", digest: sha256Hex(Buffer.alloc(0)) };
  }
  try {
    const slab = deserializeSlab(raw);
    return { slab, status: "loaded", digest: sha256Hex(raw) };
  } catch (err) {
    return { slab: new FilterSlab(), status: "rebuilt", error: (err as Error).message, digest: sha256Hex(raw) };
  }
}
export function saveSlabFileAtomic(filePath: string, slab: FilterSlab): string {
  const bytes = serializeSlab(slab);
  const tmp = filePath + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, bytes, { mode: 0o600 });
  const fd = fs.openSync(tmp, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, filePath);
  return sha256Hex(bytes);
}
export function slabFileDigest(slab: FilterSlab): string {
  return sha256Hex(serializeSlab(slab));
}
