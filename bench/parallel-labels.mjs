// AWAI-3369: per-block label cost (hash-to-prime + 2048-bit accumulate) across worker_threads.
// Re-implements the same operations as awai.wnfs.accumulator for measurement only (blake3 derive-key,
// little-endian counter, force odd, node:crypto checkPrimeSync(64), modular pow). Synthetic modulus.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { blake3 } from '@noble/hashes/blake3';
import { pow, mod } from '@noble/curves/abstract/modular';
import { bytesToNumberBE } from '@noble/curves/abstract/utils';
import crypto from 'node:crypto';
import os from 'node:os';
const CONTEXT = 'wnfs/1.0/segment derivation for file block';
function label(modulus, base, key, index) {
  const le = new Uint8Array(8); new DataView(le.buffer).setBigUint64(0, BigInt(index), true);
  const material = new Uint8Array(40); material.set(key); material.set(le, 32);
  for (let counter = 0; ; counter++) {
    const c = new Uint8Array(4); new DataView(c.buffer).setUint32(0, counter, true);
    const m = new Uint8Array(44); m.set(material); m.set(c, 40);
    const cand = blake3(m, { context: CONTEXT }).slice(0, 32); cand[31] |= 1;
    if (crypto.checkPrimeSync(cand, { checks: 64 })) return pow(base, bytesToNumberBE(cand), modulus);
  }
}
if (isMainThread) {
  const total = Number(process.env.LABELS || 2000);
  const modulus = bytesToNumberBE((() => { const m = crypto.randomBytes(256); m[0] |= 128; m[255] |= 1; return m; })());
  const base = mod(bytesToNumberBE(crypto.randomBytes(256)), modulus) | 1n;
  console.log(`HOST node ${process.version} ${process.arch} cpus ${os.cpus().length} (${os.cpus()[0].model}) labels ${total}`);
  for (const workers of [1, 2, 4, 8]) {
    const per = Math.ceil(total / workers); const t0 = process.hrtime.bigint();
    await Promise.all(Array.from({ length: workers }, (_, w) => new Promise((res, rej) => {
      const wk = new Worker(new URL(import.meta.url), { workerData: { modulus, base, from: w * per, to: Math.min(total, (w + 1) * per) } });
      wk.on('message', res); wk.on('error', rej);
    })));
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    console.log(`workers=${workers} total-ms=${ms.toFixed(0)} per-label-ms(wall)=${(ms / total).toFixed(2)} labels/s=${(total / (ms / 1000)).toFixed(0)}`);
  }
} else {
  const { modulus, base, from, to } = workerData; const key = crypto.randomBytes(32);
  for (let i = from; i < to; i++) label(modulus, base, key, i);
  parentPort.postMessage('done');
}
