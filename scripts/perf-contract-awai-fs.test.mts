import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { cidOf, HostError, requestBind } from "../host/canon.mts";
import { Volume, type HighWater } from "../host/volume.mts";
import {
  AUTHORITY_INVARIANTS,
  PERF_BOUNDS,
  PERF_CONTRACT_ID,
  PERF_CONTRACT_SCHEMA,
  UNMEASURED,
  evaluatePerfContractN10N,
  measureScale,
  runPerfContract,
} from "./perf-contract-awai-fs.mts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT_PATH = path.join(REPO_ROOT, "scripts/perf-contract-awai-fs.mts");

test("N=20 / 10N=200 indexed block-read and lazy-mount contract passes with exact deterministic counts", () => {
  const report = runPerfContract();
  assert.equal(report.schema, PERF_CONTRACT_SCHEMA);
  assert.equal(report.contractId, PERF_CONTRACT_ID);
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  assert.deepEqual(report.authorityInvariants, AUTHORITY_INVARIANTS);

  for (const m of [report.measurements.N, report.measurements.tenN]) {
    assert.equal(m.mountPackOpenCalls, 0);
    assert.equal(m.mountPackReadCalls, 0);
    assert.equal(m.mountPackBytesRead, 0);
    assert.equal(m.mountPackReaddirCalls, 0);
    assert.equal(m.mountPackStatCalls, 1);
    assert.equal(m.mountPolicyEvaluations, 1);
    assert.equal(m.inodeRoundTripFailures, 0);
    assert.equal(m.packReadCallsPerLookup, 1);
    assert.equal(m.packBytesReadPerLookup, PERF_BOUNDS.N.blockBytes);
    assert.equal(m.fullVolumeScans, 0);
    assert.equal(m.sha256VerifiedCount, 5);
    assert.equal(m.sha256Mismatches, 0);
    assert.equal(m.wallClockMs, UNMEASURED);
    assert.equal(m.gadCuttlefishLatencyMs, UNMEASURED);
  }

  assert.equal(report.ratios.lookupReadsRatio10NtoN, 1);
  assert.equal(report.ratios.lookupBytesRatio10NtoN, 1);
  assert.equal(report.ratios.entryClassificationRatio10NtoN, 10);
});

test("negative control: synthetic full-volume scan fails contract", () => {
  const n = measureScale(20, "indexed");
  const bad10N = measureScale(200, "synthetic-full-scan");
  assert.ok(bad10N.fullVolumeScans > 0);
  const evaluation = evaluatePerfContractN10N(n, bad10N);
  assert.equal(evaluation.ok, false);
  const metrics = new Set(evaluation.violations.map((v) => v.metric));
  assert.equal(metrics.has("fullVolumeScans"), true);
  assert.equal(metrics.has("packBytesReadPerLookup"), true);
});

test("negative control: coerced numeric wallClockMs fails contract per AWAI-18", () => {
  const n = measureScale(20, "indexed");
  const coercedTenN = {
    ...measureScale(200, "indexed"),
    wallClockMs: 0 as unknown as typeof UNMEASURED,
  };
  const evaluation = evaluatePerfContractN10N(n, coercedTenN);
  assert.equal(evaluation.ok, false);
  assert.equal(evaluation.violations.some((v) => v.metric === "wallClockMs"), true);
});

test("SHA-256 tamper integrity fails closed when 1 byte in a sealed CARv2 pack is corrupted", () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()), "awai-fs-tamper-"));
  const metaDir = path.join(root, "meta");
  const packDir = path.join(root, "pack");
  fs.mkdirSync(metaDir, { recursive: true });
  fs.mkdirSync(packDir, { recursive: true });

  const marks = new Map<string, { epoch: number; opens: number }>();
  const highWater: HighWater = {
    read: (l, i) => marks.get(`${l}:${i}`),
    raise: (l, i, epoch, opens) => {
      marks.set(`${l}:${i}`, { epoch, opens });
    },
  };
  const leaseKey = Buffer.alloc(32, 0x33);
  const now = () => Date.UTC(2026, 11, 31);
  const payload = Buffer.alloc(1024, 0x41);
  const cid = cidOf(payload);

  const origFsync = fs.fsyncSync;
  try {
    fs.fsyncSync = () => {};
    Volume.create(metaDir, packDir, "local-meta");
    const vol = Volume.open({
      metaDir,
      packDir,
      hostId: "tamper-host",
      bootId: "b1",
      leaseKey,
      highWater,
      now,
      fsTypes: { meta: "apfs", pack: "apfs" },
    });
    vol.put(cid, payload, requestBind("tamper-client", "01".repeat(16)));
    const { packs } = vol.repack();
    assert.equal(packs.length, 1);
    assert.equal(vol.read(cid).equals(payload), true);

    const packFile = path.join(packDir, "packs", `pack-${packs[0]!}.car`);
    const bytes = fs.readFileSync(packFile);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff;
    fs.writeFileSync(packFile, bytes);

    assert.throws(
      () => vol.read(cid),
      (err: unknown) => err instanceof HostError && err.code === "internal-error",
    );
    vol.close();
  } finally {
    fs.fsyncSync = origFsync;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI supports --help and --check --json with exit code 0", () => {
  const helpRes = spawnSync(process.execPath, ["--no-warnings", SCRIPT_PATH, "--help"], { encoding: "utf8" });
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /Usage:/);

  const checkRes = spawnSync(process.execPath, ["--no-warnings", SCRIPT_PATH, "--check", "--json"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.equal(checkRes.status, 0, `${checkRes.stderr}\n${checkRes.stdout}`);
  const payload = JSON.parse(checkRes.stdout);
  assert.equal(payload.schema, PERF_CONTRACT_SCHEMA);
  assert.equal(payload.ok, true);
});
