import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import fs from "node:fs";
import { test } from "node:test";
import { cidOf, cidSetDigest } from "./canon.mts";
import { refuseSignerChange, signerChangeText, type SignerChangeOf, type SignerState } from "./signer-change.mts";
import { closureSigningBytes } from "./service.mts";
import { block, Bench, publicHex, rid } from "./testkit.mts";

const vectors = JSON.parse(fs.readFileSync(new URL("./signer-change.vectors.json", import.meta.url), "utf8")) as { text: string; cases: { name: string; code: string | null; state: SignerState; change: SignerChangeOf; signed: { fromSignature: string; toSignature: string } }[] };
test("4126: the shared vectors", () => {
  assert.equal(signerChangeText(vectors.cases[0]!.change), vectors.text);
  for (const v of vectors.cases) assert.equal(refuseSignerChange(v.state, v.change, v.signed)?.code ?? null, v.code, v.name);
  assert.equal(vectors.cases.length, 20);
});

type Pair = { publicKey: KeyObject; privateKey: KeyObject };
const bench = (name: string, work: (b: Bench, c: string, save: (epoch: number, by: Pair, change?: { n: number; from: Pair; leave?: "from" | "to" }) => ReturnType<Bench["closure"]>) => void) => test(name, () => {
  const b = new Bench();
  try {
    const c = b.start().client();
    work(b, c, (epoch, by, change) => {
      const node = block(`node ${epoch} ${rid()}`); const root = cidOf(node); b.put(c, node);
      const body = { v: 1 as const, namespaceId: c, rootCid: root, epoch, mode: "inline" as const, chunkCount: 0, membershipDigest: b.service.membershipDigest(c), digest: cidSetDigest([root]) };
      const signed = (k: Pair, text: string) => sign(null, Buffer.from(text), k.privateKey).toString("hex");
      const to = publicHex(by.publicKey);
      let extra = {};
      if (change) {
        const from = publicHex(change.from.publicKey); const text = signerChangeText({ space: c, n: change.n, from, to, root, epoch, digest: body.digest });
        extra = { change: { n: change.n, from, fromSignature: change.leave === "from" ? "" : signed(change.from, text), toSignature: change.leave === "to" ? "" : signed(by, text) } };
      }
      return b.closure(c, epoch, [root], root, { signer: { keyId: to, alg: "Ed25519" }, signature: signed(by, closureSigningBytes(body)), ...extra });
    });
  } finally { b.stop(); b.dispose(); }
});
const code = (r: { state: string; code?: string }) => r.code ?? r.state;

bench("4126: the new key takes over with its first closure, and the old key is refused from then on", (b, c, save) => {
  const [old, next] = [b.owner as Pair, generateKeyPairSync("ed25519")];
  assert.equal(code(save(1, old)), "committed");
  assert.equal(code(save(2, next)), "closure-bad-signature");
  for (const leave of ["from", "to"] as const) assert.equal(code(save(2, next, { n: 1, from: old, leave })), "closure-bad-signature");
  assert.equal(b.service.volume.closures().get(c)!.epoch, 1);
  assert.equal(code(save(1, next, { n: 1, from: old })), "closure-stale");
  assert.equal(code(save(2, next, { n: 1, from: old })), "committed");
  assert.equal(code(save(3, old)), "closure-bad-signature");
  assert.equal(code(save(3, next)), "committed");
  // Registering the app again names the first key. That does not bring it back.
  b.client();
  assert.equal(code(save(4, old)), "closure-bad-signature");
  assert.equal(code(save(4, next)), "committed");
});
bench("4126: back to the first key needs a new number, also after a restart", (b, c, save) => {
  const [old, next] = [b.owner as Pair, generateKeyPairSync("ed25519")];
  save(1, old); save(2, next, { n: 1, from: old });
  assert.equal(code(save(3, old, { n: 1, from: next })), "closure-stale");
  assert.equal(code(save(3, old, { n: 2, from: next })), "committed");
  b.stop().start();
  assert.equal(code(save(4, next, { n: 2, from: old })), "closure-stale");
  assert.equal(b.control.client(c)!.changes, 2);
  assert.equal(code(save(4, old)), "committed");
});
