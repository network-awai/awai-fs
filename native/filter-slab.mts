// AWAI-4595 M3: hierarchical awaifs-wal v2 style FilterSlab for layered mounts.
// 3-byte + 4-byte multiplicative gram filters (ASCII case-folded, matching the
// reference design) deduplicated by SHA-256 of filter bytes. One immutable
// slab holds shared L0/L1/L2 filters; a per-worktree O(delta) index overlays
// L3 copy-ups and whiteouts. Hits are always verified against exact content,
// so literal-substring search has 0 false negatives by construction.
import { createHash } from "node:crypto";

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
  readonly sharedSlab = new FilterSlab();
  readonly deltaSlab = new FilterSlab();
  private readonly sharedMap = new Map<string, FilterIndexEntry>();
  private readonly deltaMap = new Map<string, FilterIndexEntry | null>();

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
