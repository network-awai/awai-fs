#!/usr/bin/env node
/**
 * Deterministic N / 10N block-read & mount Performance Contract for network-awai/awai-fs
 * (`perf-awai-fs-block-read-mount`, AWAI-5019 / parent AWAI-4729 / Item #1753 / canonical §7.4).
 *
 * Exercises the real `host/volume.mts` CARv2 pack storage engine and `osdk/mount-policy.mts`
 * admission/classification/inode helpers with zero external dependencies (Node built-ins only).
 *
 * Wall-clock timings and live Cuttlefish latency are explicitly kept as `"unmeasured"`
 * per AWAI-18 so shared CI contention never causes flaky failures or coerced `0`/`pass` claims.
 *
 * Usage:
 *   node --no-warnings scripts/perf-contract-awai-fs.mts [--check] [--json] [--help]
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { cidOf, matchesCid, requestBind, sha256Hex, type Cid } from "../host/canon.mts";
import { Volume, type HighWater } from "../host/volume.mts";
import {
  classifyMountPathTier,
  decodeStableInode,
  encodeStableInode,
  evaluateMountAction,
} from "../osdk/mount-policy.mts";

export const PERF_CONTRACT_SCHEMA = "awai.perf-contract.awai-fs.v1" as const;
export const PERF_CONTRACT_ID = "perf-awai-fs-block-read-mount" as const;
export const HANDAN_SCOPE = "codex:AWAI-5019" as const;
export const UNMEASURED = "unmeasured" as const;
export type Unmeasured = typeof UNMEASURED;

export type PerfMode = "indexed" | "synthetic-full-scan";

export interface AuthorityInvariants {
  readonly proposalOnly: true;
  readonly grantsAuthority: false;
  readonly dataEqualsAuthority: false;
}

export const AUTHORITY_INVARIANTS: AuthorityInvariants = Object.freeze({
  proposalOnly: true,
  grantsAuthority: false,
  dataEqualsAuthority: false,
});

export const PERF_BOUNDS = Object.freeze({
  N: Object.freeze({
    blockCount: 20,
    entryCount: 20,
    lookupSamples: 5,
    blockBytes: 1024,
  }),
  tenN: Object.freeze({
    blockCount: 200,
    entryCount: 200,
    lookupSamples: 5,
    blockBytes: 1024,
  }),
  limits: Object.freeze({
    maxMountPackOpenCalls: 0,
    maxMountPackReadCalls: 0,
    maxMountPackBytesRead: 0,
    maxMountPackReaddirCalls: 0,
    maxMountPackStatCalls: 1,
    maxMountPolicyEvaluations: 1,
    maxPackOpenCallsPerLookup: 1,
    maxPackReadCallsPerLookup: 1,
    maxPackBytesPerLookup: 1024,
    maxFullVolumeScans: 0,
    maxLookupReadsRatio10NtoN: 1.0,
    maxLookupBytesRatio10NtoN: 1.0,
    maxEntryClassificationRatio10NtoN: 10.5,
    maxSha256Mismatches: 0,
    maxInodeRoundTripFailures: 0,
  }),
});

export interface ScaleMeasurement {
  readonly blockCount: number;
  readonly entryCount: number;
  readonly mode: PerfMode;
  readonly sealedBlockCount: number;
  readonly mountPackOpenCalls: number;
  readonly mountPackReadCalls: number;
  readonly mountPackBytesRead: number;
  readonly mountPackReaddirCalls: number;
  readonly mountPackStatCalls: number;
  readonly mountPolicyEvaluations: number;
  readonly entryClassifications: number;
  readonly inodeRoundTripFailures: number;
  readonly lookupSampleCount: number;
  readonly packOpenCalls: number;
  readonly packReadCalls: number;
  readonly packReadCallsPerLookup: number;
  readonly packBytesRead: number;
  readonly packBytesReadPerLookup: number;
  readonly fullVolumeScans: number;
  readonly sha256VerifiedCount: number;
  readonly sha256Mismatches: number;
  readonly wallClockMs: Unmeasured;
  readonly gadCuttlefishLatencyMs: Unmeasured;
}

export interface PerfViolation {
  readonly scale: "N" | "10N" | "ratio";
  readonly metric: string;
  readonly actual: unknown;
  readonly limit: string;
  readonly reason: string;
}

export interface PerfRatios {
  readonly lookupReadsRatio10NtoN: number;
  readonly lookupBytesRatio10NtoN: number;
  readonly entryClassificationRatio10NtoN: number;
}

export interface PerfEvaluation {
  readonly ok: boolean;
  readonly ratios: PerfRatios;
  readonly violations: PerfViolation[];
  readonly authorityInvariants: AuthorityInvariants;
}

export interface PerfContractReport {
  readonly schema: typeof PERF_CONTRACT_SCHEMA;
  readonly contractId: typeof PERF_CONTRACT_ID;
  readonly scope: typeof HANDAN_SCOPE;
  readonly ok: boolean;
  readonly authorityInvariants: AuthorityInvariants;
  readonly bounds: typeof PERF_BOUNDS;
  readonly measurements: {
    readonly N: ScaleMeasurement;
    readonly tenN: ScaleMeasurement;
  };
  readonly ratios: PerfRatios;
  readonly violations: PerfViolation[];
}

interface FsCounters {
  openCalls: number;
  readCalls: number;
  bytesRead: number;
  readdirCalls: number;
  statCalls: number;
}

class MemoryHighWater implements HighWater {
  readonly #marks = new Map<string, { epoch: number; opens: number }>();
  read(lineage: string, instance: string): { readonly epoch: number; readonly opens: number } | undefined {
    return this.#marks.get(`${lineage}:${instance}`);
  }
  raise(lineage: string, instance: string, epoch: number, opens: number): void {
    const key = `${lineage}:${instance}`;
    const prev = this.#marks.get(key);
    this.#marks.set(key, {
      epoch: Math.max(prev?.epoch ?? 0, epoch),
      opens: Math.max(prev?.opens ?? 0, opens),
    });
  }
}

function makeDeterministicBlock(blockCount: number, index: number, byteLen: number): Buffer {
  const seed = `awai-fs-perf:${blockCount}:${index}`;
  const chunks: Buffer[] = [];
  let total = 0;
  let counter = 0;
  while (total < byteLen) {
    const digest = Buffer.from(sha256Hex(`${seed}:${counter}`), "hex");
    chunks.push(digest);
    total += digest.length;
    counter += 1;
  }
  return Buffer.concat(chunks).subarray(0, byteLen);
}

function pickSampleIndices(total: number, sampleCount: number): number[] {
  if (total <= sampleCount) return Array.from({ length: total }, (_, i) => i);
  const raw = [
    0,
    Math.floor(total / 4),
    Math.floor(total / 2),
    Math.floor((3 * total) / 4),
    total - 1,
  ];
  return raw.slice(0, sampleCount);
}

function syntheticWorktreePath(index: number): string {
  const mod = index % 5;
  if (mod === 0) return `src/mod-${index}.mts`;
  if (mod === 1) return `target/obj-${index}.o`;
  if (mod === 2) return ".git/HEAD";
  if (mod === 3) return ".git/refs/heads/main";
  return ".git/index";
}

function withNoFsync<T>(fn: () => T): T {
  const origFsync = fs.fsyncSync;
  fs.fsyncSync = () => {};
  try {
    return fn();
  } finally {
    fs.fsyncSync = origFsync;
  }
}

function withScopedFsCounters<T>(packDir: string, fn: () => T): { result: T; counters: FsCounters } {
  const counters: FsCounters = { openCalls: 0, readCalls: 0, bytesRead: 0, readdirCalls: 0, statCalls: 0 };
  const packsDir = path.resolve(packDir, "packs");
  const openDir = path.resolve(packDir, "open");
  const packsPrefix = `${packsDir}${path.sep}`;
  const openPrefix = `${openDir}${path.sep}`;
  const isPackPayload = (p: string): boolean => p.startsWith(packsPrefix) || p.startsWith(openPrefix);
  const isPackContainerDir = (p: string): boolean => p === packsDir || p === openDir;
  const resolvePathArg = (p: fs.PathLike | number): string | null => {
    if (typeof p === "number") return null;
    return path.resolve(typeof p === "string" ? p : p instanceof URL ? p.pathname : p.toString("utf8"));
  };

  const fdPaths = new Map<number, string>();
  const origOpenSync = fs.openSync;
  const origCloseSync = fs.closeSync;
  const origReadSync = fs.readSync;
  const origReadFileSync = fs.readFileSync;
  const origReaddirSync = fs.readdirSync;
  const mutableFs = fs as unknown as { statSync: typeof fs.statSync };
  const origStatSync = fs.statSync;

  fs.openSync = ((target: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode | null) => {
    const fd = origOpenSync(target, flags as fs.OpenMode, mode as fs.Mode | undefined);
    const abs = resolvePathArg(target);
    if (abs && isPackPayload(abs)) {
      counters.openCalls += 1;
      fdPaths.set(fd, abs);
    }
    return fd;
  }) as typeof fs.openSync;

  fs.closeSync = ((fd: number) => {
    fdPaths.delete(fd);
    return origCloseSync(fd);
  }) as typeof fs.closeSync;

  fs.readSync = ((fd: number, buffer: NodeJS.ArrayBufferView, offsetOrOpts?: unknown, length?: unknown, position?: unknown) => {
    const n =
      typeof offsetOrOpts === "object" && offsetOrOpts !== null
        ? origReadSync(fd, buffer, offsetOrOpts as fs.ReadSyncOptions)
        : origReadSync(fd, buffer, offsetOrOpts as number, length as number, position as fs.ReadPosition | null);
    if (fdPaths.has(fd)) {
      counters.readCalls += 1;
      counters.bytesRead += n;
    }
    return n;
  }) as typeof fs.readSync;

  fs.readFileSync = ((target: fs.PathOrFileDescriptor, options?: unknown) => {
    const data = origReadFileSync(target, options as BufferEncoding | undefined);
    const abs = typeof target === "number" ? fdPaths.get(target) ?? null : resolvePathArg(target);
    if (abs && isPackPayload(abs)) {
      counters.readCalls += 1;
      counters.bytesRead += typeof data === "string" ? Buffer.byteLength(data, "utf8") : data.byteLength;
    }
    return data;
  }) as typeof fs.readFileSync;

  fs.readdirSync = ((target: fs.PathLike, options?: unknown) => {
    const abs = resolvePathArg(target);
    if (abs && (isPackContainerDir(abs) || isPackPayload(abs))) {
      counters.readdirCalls += 1;
    }
    return origReaddirSync(target, options as BufferEncoding | undefined);
  }) as typeof fs.readdirSync;

  mutableFs.statSync = ((target: fs.PathLike, options?: unknown) => {
    const abs = resolvePathArg(target);
    if (abs && isPackPayload(abs)) {
      counters.statCalls += 1;
    }
    return origStatSync(target, options as fs.StatSyncOptions);
  }) as typeof fs.statSync;

  try {
    return { result: fn(), counters };
  } finally {
    fs.openSync = origOpenSync;
    fs.closeSync = origCloseSync;
    fs.readSync = origReadSync;
    fs.readFileSync = origReadFileSync;
    fs.readdirSync = origReaddirSync;
    mutableFs.statSync = origStatSync;
  }
}

export function measureScale(
  blockCount: number,
  mode: PerfMode = "indexed",
  lookupSamples = PERF_BOUNDS.N.lookupSamples,
  blockBytes = PERF_BOUNDS.N.blockBytes,
): ScaleMeasurement {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()), "awai-fs-perf-"));
  const metaDir = path.join(root, "meta");
  const packDir = path.join(root, "pack");
  fs.mkdirSync(metaDir, { recursive: true });
  fs.mkdirSync(packDir, { recursive: true });
  const highWater = new MemoryHighWater();
  const leaseKey = Buffer.alloc(32, 0x5a);
  const fixedNow = () => Date.UTC(2026, 11, 31);

  const blocks: Array<{ readonly cid: Cid; readonly bytes: Buffer; readonly sha256: string }> = [];
  let sealedBlockCount = 0;

  try {
    // Unmeasured setup: create volume, append N deterministic blocks, seal into immutable CARv2 pack.
    withNoFsync(() => {
      Volume.create(metaDir, packDir, "local-meta");
      const setupVol = Volume.open({
        metaDir,
        packDir,
        hostId: "perf-host",
        bootId: "perf-boot-setup",
        leaseKey,
        highWater,
        now: fixedNow,
        fsTypes: { meta: "apfs", pack: "apfs" },
      });
      for (let i = 0; i < blockCount; i++) {
        const bytes = makeDeterministicBlock(blockCount, i, blockBytes);
        const cid = cidOf(bytes);
        const bind = requestBind("perf-client", i.toString(16).padStart(32, "0"));
        setupVol.put(cid, bytes, bind);
        blocks.push({ cid, bytes, sha256: sha256Hex(bytes) });
      }
      setupVol.repack();
      for (const b of blocks) {
        assert.equal(setupVol.isPacked(b.cid), true);
        sealedBlockCount += 1;
      }
      setupVol.close();
    });

    // Measured Phase A: lazy mount reopen, mount policy admission, entry classification, stable inode round-trip.
    let volume!: Volume;
    let mountPolicyEvaluations = 0;
    let entryClassifications = 0;
    let inodeRoundTripFailures = 0;

    const mountResult = withScopedFsCounters(packDir, () => {
      volume = Volume.open({
        metaDir,
        packDir,
        hostId: "perf-host",
        bootId: "perf-boot-measure",
        leaseKey,
        highWater,
        now: fixedNow,
        fsTypes: { meta: "apfs", pack: "apfs" },
      });
      assert.equal(volume.status().state, "ok");
      mountPolicyEvaluations += 1;
      const decision = evaluateMountAction("mount-worktree", {
        rid: `ri.ontology.awaifs.mount.perf-${blockCount}`,
        tierPolicyId: "ri.ontology.awaifs.tier-policy.default",
        transport: "fuse3",
        mountPath: "/mnt/awai-perf",
        keyRef: "kagi://awai-fs/perf-test",
        keyFingerprint: "fp-perf-001",
        freeApfsGib: 120,
        egressPermitted: false,
      });
      assert.equal(decision.ok, true, decision.reasons.join(","));

      for (let i = 0; i < blockCount; i++) {
        const tier = classifyMountPathTier(syntheticWorktreePath(i));
        const layerId = tier === "tier-a" ? 3 : 4;
        const seq = i + 1;
        const decoded = decodeStableInode(encodeStableInode(layerId, seq));
        if (!decoded || decoded.layerId !== layerId || decoded.seq !== BigInt(seq)) {
          inodeRoundTripFailures += 1;
        }
        entryClassifications += 1;
      }
    });

    try {
      // Measured Phase B: O(1) indexed block lookup & SHA-256 verification (or synthetic full-scan negative control).
      const sampleIndices = pickSampleIndices(blocks.length, lookupSamples);
      let fullVolumeScans = 0;
      let sha256VerifiedCount = 0;
      let sha256Mismatches = 0;

      const lookupResult = withScopedFsCounters(packDir, () => {
        for (const idx of sampleIndices) {
          const target = blocks[idx]!;
          if (mode === "synthetic-full-scan") {
            const packsDir = path.join(packDir, "packs");
            for (const name of fs.readdirSync(packsDir)) {
              fs.readFileSync(path.join(packsDir, name));
            }
            fullVolumeScans += 1;
          }
          const actual = volume.read(target.cid);
          if (matchesCid(target.cid, actual) && sha256Hex(actual) === target.sha256 && actual.equals(target.bytes)) {
            sha256VerifiedCount += 1;
          } else {
            sha256Mismatches += 1;
          }
        }
      });

      const nSamples = sampleIndices.length;
      return {
        blockCount,
        entryCount: blockCount,
        mode,
        sealedBlockCount,
        mountPackOpenCalls: mountResult.counters.openCalls,
        mountPackReadCalls: mountResult.counters.readCalls,
        mountPackBytesRead: mountResult.counters.bytesRead,
        mountPackReaddirCalls: mountResult.counters.readdirCalls,
        mountPackStatCalls: mountResult.counters.statCalls,
        mountPolicyEvaluations,
        entryClassifications,
        inodeRoundTripFailures,
        lookupSampleCount: nSamples,
        packOpenCalls: lookupResult.counters.openCalls,
        packReadCalls: lookupResult.counters.readCalls,
        packReadCallsPerLookup: lookupResult.counters.readCalls / nSamples,
        packBytesRead: lookupResult.counters.bytesRead,
        packBytesReadPerLookup: lookupResult.counters.bytesRead / nSamples,
        fullVolumeScans,
        sha256VerifiedCount,
        sha256Mismatches,
        wallClockMs: UNMEASURED,
        gadCuttlefishLatencyMs: UNMEASURED,
      };
    } finally {
      volume.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function checkScale(scale: "N" | "10N", m: ScaleMeasurement, violations: PerfViolation[]): void {
  const L = PERF_BOUNDS.limits;
  const checkMax = (metric: string, actual: number, max: number, reason: string): void => {
    if (actual > max) {
      violations.push({ scale, metric, actual, limit: `<= ${max}`, reason });
    }
  };
  checkMax("mountPackOpenCalls", m.mountPackOpenCalls, L.maxMountPackOpenCalls, "mount must not open pack files");
  checkMax("mountPackReadCalls", m.mountPackReadCalls, L.maxMountPackReadCalls, "mount must be lazy with 0 pack reads");
  checkMax("mountPackBytesRead", m.mountPackBytesRead, L.maxMountPackBytesRead, "mount must read 0 pack bytes");
  checkMax("mountPackReaddirCalls", m.mountPackReaddirCalls, L.maxMountPackReaddirCalls, "mount must not scan packs/");
  checkMax("mountPackStatCalls", m.mountPackStatCalls, L.maxMountPackStatCalls, "mount stats each sealed pack once");
  checkMax("mountPolicyEvaluations", m.mountPolicyEvaluations, L.maxMountPolicyEvaluations, "one mount policy admission");
  checkMax("inodeRoundTripFailures", m.inodeRoundTripFailures, L.maxInodeRoundTripFailures, "stable inodes must round-trip");
  checkMax("packOpenCallsPerLookup", m.packOpenCalls / m.lookupSampleCount, L.maxPackOpenCallsPerLookup, "O(1) pack open per lookup");
  checkMax("packReadCallsPerLookup", m.packReadCallsPerLookup, L.maxPackReadCallsPerLookup, "O(1) indexed block read per lookup");
  checkMax("packBytesReadPerLookup", m.packBytesReadPerLookup, L.maxPackBytesPerLookup, "read only requested block bytes");
  checkMax("fullVolumeScans", m.fullVolumeScans, L.maxFullVolumeScans, "zero full-volume scans allowed");
  checkMax("sha256Mismatches", m.sha256Mismatches, L.maxSha256Mismatches, "every read block must verify SHA-256");

  if (m.sha256VerifiedCount !== m.lookupSampleCount) {
    violations.push({
      scale,
      metric: "sha256VerifiedCount",
      actual: m.sha256VerifiedCount,
      limit: `=== ${m.lookupSampleCount}`,
      reason: "every sampled block lookup must verify SHA-256",
    });
  }
  if (m.wallClockMs !== UNMEASURED) {
    violations.push({
      scale,
      metric: "wallClockMs",
      actual: m.wallClockMs,
      limit: `=== "${UNMEASURED}"`,
      reason: "AWAI-18: wall-clock timings must remain unmeasured, never coerced to 0 or pass",
    });
  }
  if (m.gadCuttlefishLatencyMs !== UNMEASURED) {
    violations.push({
      scale,
      metric: "gadCuttlefishLatencyMs",
      actual: m.gadCuttlefishLatencyMs,
      limit: `=== "${UNMEASURED}"`,
      reason: "AWAI-18: Cuttlefish VM latency must remain unmeasured on headless host",
    });
  }
}

export function evaluatePerfContractN10N(n: ScaleMeasurement, tenN: ScaleMeasurement): PerfEvaluation {
  const violations: PerfViolation[] = [];
  checkScale("N", n, violations);
  checkScale("10N", tenN, violations);

  const L = PERF_BOUNDS.limits;
  const ratios: PerfRatios = {
    lookupReadsRatio10NtoN: tenN.packReadCallsPerLookup / n.packReadCallsPerLookup,
    lookupBytesRatio10NtoN: tenN.packBytesReadPerLookup / n.packBytesReadPerLookup,
    entryClassificationRatio10NtoN: tenN.entryClassifications / n.entryClassifications,
  };

  if (ratios.lookupReadsRatio10NtoN > L.maxLookupReadsRatio10NtoN) {
    violations.push({
      scale: "ratio",
      metric: "lookupReadsRatio10NtoN",
      actual: ratios.lookupReadsRatio10NtoN,
      limit: `<= ${L.maxLookupReadsRatio10NtoN}`,
      reason: "block reads per lookup must stay O(1) from N=20 to 10N=200",
    });
  }
  if (ratios.lookupBytesRatio10NtoN > L.maxLookupBytesRatio10NtoN) {
    violations.push({
      scale: "ratio",
      metric: "lookupBytesRatio10NtoN",
      actual: ratios.lookupBytesRatio10NtoN,
      limit: `<= ${L.maxLookupBytesRatio10NtoN}`,
      reason: "bytes read per lookup must stay O(1) from N=20 to 10N=200",
    });
  }
  if (ratios.entryClassificationRatio10NtoN > L.maxEntryClassificationRatio10NtoN) {
    violations.push({
      scale: "ratio",
      metric: "entryClassificationRatio10NtoN",
      actual: ratios.entryClassificationRatio10NtoN,
      limit: `<= ${L.maxEntryClassificationRatio10NtoN}`,
      reason: "entry classification must scale linearly with zero quadratic blow-up",
    });
  }

  return {
    ok: violations.length === 0,
    ratios,
    violations,
    authorityInvariants: AUTHORITY_INVARIANTS,
  };
}

export function runPerfContract(): PerfContractReport {
  const n = measureScale(PERF_BOUNDS.N.blockCount, "indexed", PERF_BOUNDS.N.lookupSamples, PERF_BOUNDS.N.blockBytes);
  const tenN = measureScale(
    PERF_BOUNDS.tenN.blockCount,
    "indexed",
    PERF_BOUNDS.tenN.lookupSamples,
    PERF_BOUNDS.tenN.blockBytes,
  );
  const evaluation = evaluatePerfContractN10N(n, tenN);
  return {
    schema: PERF_CONTRACT_SCHEMA,
    contractId: PERF_CONTRACT_ID,
    scope: HANDAN_SCOPE,
    ok: evaluation.ok,
    authorityInvariants: AUTHORITY_INVARIANTS,
    bounds: PERF_BOUNDS,
    measurements: { N: n, tenN },
    ratios: evaluation.ratios,
    violations: evaluation.violations,
  };
}

function usage(): string {
  return [
    "Usage: node --no-warnings scripts/perf-contract-awai-fs.mts [--check] [--json] [--help]",
    "",
    "Runs the deterministic N=20 / 10N=200 block-read and lazy-mount performance contract.",
  ].join("\n");
}

function formatText(report: PerfContractReport): string {
  const { N, tenN } = report.measurements;
  const lines = [
    `perf-contract (${report.contractId}): ${report.ok ? "PASS" : "FAIL"}`,
    `  N=${N.blockCount}: mountReads=${N.mountPackReadCalls} mountBytes=${N.mountPackBytesRead} reads/lookup=${N.packReadCallsPerLookup} bytes/lookup=${N.packBytesReadPerLookup} fullScans=${N.fullVolumeScans} sha256=${N.sha256VerifiedCount}/${N.lookupSampleCount}`,
    `  10N=${tenN.blockCount}: mountReads=${tenN.mountPackReadCalls} mountBytes=${tenN.mountPackBytesRead} reads/lookup=${tenN.packReadCallsPerLookup} bytes/lookup=${tenN.packBytesReadPerLookup} fullScans=${tenN.fullVolumeScans} sha256=${tenN.sha256VerifiedCount}/${tenN.lookupSampleCount}`,
    `  ratios: lookupReads=${report.ratios.lookupReadsRatio10NtoN} lookupBytes=${report.ratios.lookupBytesRatio10NtoN} entryClassify=${report.ratios.entryClassificationRatio10NtoN}`,
    `  wallClockMs=${N.wallClockMs} gadCuttlefishLatencyMs=${N.gadCuttlefishLatencyMs}`,
  ];
  for (const v of report.violations) {
    lines.push(`  [FAIL] ${v.scale}.${v.metric}: actual=${JSON.stringify(v.actual)} limit=${v.limit} (${v.reason})`);
  }
  return lines.join("\n");
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let json = false;
  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      console.log(usage());
      return 0;
    } else if (arg === "--check") {
      // default mode
    } else if (arg === "--json") {
      json = true;
    } else {
      console.error(`scripts/perf-contract-awai-fs.mts: Unknown argument: ${arg}`);
      console.error(usage());
      return 2;
    }
  }
  const report = runPerfContract();
  console.log(json ? JSON.stringify(report, null, 2) : formatText(report));
  return report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(main());
}
