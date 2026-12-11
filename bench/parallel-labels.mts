#!/usr/bin/env node
// AWAI-3369: per-block label cost (hash-to-prime + 2048-bit accumulate) across worker_threads.
// Re-implements the same operations as awai.wnfs.accumulator for measurement only (blake3 derive-key,
// little-endian counter, force odd, node:crypto checkPrimeSync(64), modular pow). Synthetic modulus.

import crypto from "node:crypto";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { blake3 } from "@noble/hashes/blake3";
import { mod, pow } from "@noble/curves/abstract/modular";
import { bytesToNumberBE } from "@noble/curves/abstract/utils";

const CONTEXT = "wnfs/1.0/segment derivation for file block";

export interface ParallelLabelsOptions {
  help: boolean;
  dryRun: boolean;
  total: number;
  workerCounts: number[];
}

interface WorkerPayload {
  modulus: bigint;
  base: bigint;
  from: number;
  to: number;
}

export function usage(): string {
  return [
    "Usage: node bench/parallel-labels.mts [--labels <n>] [--workers <csv>] [--dry-run] [--help]",
    "",
    "Measures per-block WNFS label cost across Node.js worker_threads.",
    "",
    "Environment:",
    "  LABELS       Total labels to compute (default: 2000)",
    "",
    "Options:",
    "  --labels <n>     Override LABELS count",
    "  --workers <csv>  Comma-separated worker counts (default: 1,2,4,8)",
    "  --dry-run        Validate arguments and print plan without running workers",
    "  -h, --help       Show this help text",
  ].join("\n");
}

export function parseParallelLabelsArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): ParallelLabelsOptions {
  let help = false;
  let dryRun = false;
  let total = Number(env.LABELS || 2000);
  let workerCounts = [1, 2, 4, 8];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--labels") {
      const next = argv[++i];
      if (!next) throw new Error("--labels requires a positive integer");
      total = Number(next);
    } else if (arg === "--workers") {
      const next = argv[++i];
      if (!next) throw new Error("--workers requires a comma-separated list of positive integers");
      workerCounts = next.split(",").map((s) => Number(s.trim()));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!Number.isInteger(total) || total <= 0) {
    throw new Error(`Invalid label count: ${total}`);
  }
  if (workerCounts.length === 0 || workerCounts.some((w) => !Number.isInteger(w) || w <= 0)) {
    throw new Error(`Invalid worker counts: ${workerCounts.join(",")}`);
  }

  return { help, dryRun, total, workerCounts };
}

export function label(modulus: bigint, base: bigint, key: Uint8Array, index: number): bigint {
  const le = new Uint8Array(8);
  new DataView(le.buffer).setBigUint64(0, BigInt(index), true);
  const material = new Uint8Array(40);
  material.set(key);
  material.set(le, 32);
  for (let counter = 0; ; counter++) {
    const c = new Uint8Array(4);
    new DataView(c.buffer).setUint32(0, counter, true);
    const m = new Uint8Array(44);
    m.set(material);
    m.set(c, 40);
    const cand = blake3(m, { context: CONTEXT }).slice(0, 32);
    cand[31] |= 1;
    if (crypto.checkPrimeSync(cand, { checks: 64 })) {
      return pow(base, bytesToNumberBE(cand), modulus);
    }
  }
}

export async function runMain(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let opts: ParallelLabelsOptions;
  try {
    opts = parseParallelLabelsArgs(argv);
  } catch (err) {
    console.error(`bench/parallel-labels.mts: ${(err as Error).message}`);
    console.error(usage());
    return 2;
  }

  if (opts.help) {
    console.log(usage());
    return 0;
  }

  if (opts.dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          node: process.version,
          arch: process.arch,
          cpus: os.cpus().length,
          labels: opts.total,
          workerCounts: opts.workerCounts,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  const modulus = bytesToNumberBE(
    (() => {
      const m = crypto.randomBytes(256);
      m[0] |= 128;
      m[255] |= 1;
      return m;
    })(),
  );
  const base = mod(bytesToNumberBE(crypto.randomBytes(256)), modulus) | 1n;
  const cpuModel = os.cpus()[0]?.model ?? "unknown";
  console.log(
    `HOST node ${process.version} ${process.arch} cpus ${os.cpus().length} (${cpuModel}) labels ${opts.total}`,
  );

  for (const workers of opts.workerCounts) {
    const per = Math.ceil(opts.total / workers);
    const t0 = process.hrtime.bigint();
    await Promise.all(
      Array.from(
        { length: workers },
        (_, w) =>
          new Promise<void>((resolve, reject) => {
            const payload: WorkerPayload = {
              modulus,
              base,
              from: w * per,
              to: Math.min(opts.total, (w + 1) * per),
            };
            const wk = new Worker(new URL(import.meta.url), { workerData: payload });
            wk.on("message", () => resolve());
            wk.on("error", reject);
          }),
      ),
    );
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    console.log(
      `workers=${workers} total-ms=${ms.toFixed(0)} per-label-ms(wall)=${(ms / opts.total).toFixed(2)} labels/s=${(opts.total / (ms / 1000)).toFixed(0)}`,
    );
  }
  return 0;
}

if (!isMainThread) {
  const { modulus, base, from, to } = workerData as WorkerPayload;
  const key = crypto.randomBytes(32);
  for (let i = from; i < to; i++) {
    label(modulus, base, key, i);
  }
  parentPort?.postMessage("done");
} else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await runMain());
}
