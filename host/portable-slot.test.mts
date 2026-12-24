import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { cidOf, cidSetDigest, HostError, sha256Hex } from "./canon.mts";
import { assertNotWeaker, KDF_FLOOR, manifestText, openAs, PORTABLE_FORMAT, readMembership, readSlot, slotAad, slotRefusal, type PortableManifest, type SlotHeader } from "./portable-slot.mts";

const GOLDEN = JSON.parse(readFileSync(new URL("./fixtures/portable-slot.v3-draft.json", import.meta.url), "utf8")) as {
  slots: { name: string; header: SlotHeader; aad: string; sha256: string; refusal: string | null }[];
  unreadable: { name: string; aad: string }[];
  manifest: { value: PortableManifest; text: string };
};
const stopped = (e: unknown): boolean => e instanceof HostError && e.code === "stopped";
const [pass, recovery] = GOLDEN.slots.map((s) => s.header) as [SlotHeader, SlotHeader];
const using = (patch: object): SlotHeader => ({ ...pass, ...patch }) as SlotHeader;
const kdf = (patch: object): SlotHeader => using({ kdf: { ...pass.kdf, ...patch } });

test("the golden headers give the same bytes, in both directions", () => {
  for (const s of GOLDEN.slots) {
    const aad = slotAad(s.header);
    assert.equal(aad.toString("hex"), s.aad, s.name);
    assert.equal(sha256Hex(aad), s.sha256, s.name);
    assert.deepEqual(readSlot(aad), s.header, s.name);
    assert.equal(slotRefusal(s.header), s.refusal, s.name);
  }
});
test("the order of the fields in memory does not change the bytes", () => {
  const turned = Object.fromEntries(Object.entries(pass).reverse()) as unknown as SlotHeader;
  assert.deepEqual(slotAad(turned), slotAad(pass));
});
test("every field is authenticated: another value gives other bytes", () => {
  const all = [pass, using({ lineageId: "ff".repeat(16) }), using({ slot: { index: 1, kind: "passphrase" } }), using({ minWriterVersion: 2 }), using({ wrap: { ...pass.wrap, nonce: "ff".repeat(12) } }),
    kdf({ m: KDF_FLOOR.m + 1 }), kdf({ t: 4 }), kdf({ p: 5 }), kdf({ salt: "ff".repeat(16) }), recovery];
  assert.equal(new Set(all.map((h) => slotAad(h).toString("hex"))).size, all.length);
});
test("unreadable headers of the corpus stop", () => {
  for (const u of GOLDEN.unreadable) assert.throws(() => readSlot(Buffer.from(u.aad, "hex")), stopped, u.name);
});
test("a header cut off anywhere, or with one byte more, stops", () => {
  const aad = slotAad(pass);
  for (let n = 0; n < aad.length; n++) assert.throws(() => readSlot(aad.subarray(0, n)), stopped, `cut at ${n}`);
  assert.throws(() => readSlot(Buffer.concat([aad, Buffer.from([0])])), stopped);
});
test("a raw container, a passkey slot and an unknown cipher are not taken for a portable slot", () => {
  for (const h of [using({ format: "awai.disk.raw.v1" }), using({ profile: "raw" }), using({ v: 4 }), using({ slot: { index: 0, kind: "passkey" } }), using({ wrap: { alg: "aes-256-gcm", nonce: pass.wrap.nonce } }), using({ extra: 1 })])
    assert.throws(() => slotAad(h), stopped);
});
test("a weak key derivation is refused, one step below the floor each", () => {
  assert.equal(slotRefusal(kdf({ m: KDF_FLOOR.m, t: KDF_FLOOR.t, p: KDF_FLOOR.p })), null);
  for (const weak of [{ m: KDF_FLOOR.m - 1 }, { t: KDF_FLOOR.t - 1 }, { p: KDF_FLOOR.p - 1 }, { salt: "00".repeat(15) }]) assert.equal(slotRefusal(kdf(weak)), "kdf-too-weak", JSON.stringify(weak));
});
test("a new header is never weaker and never lets an older writer in", () => {
  const strong = using({ kdf: { ...pass.kdf, m: 131_072, t: 4 }, minWriterVersion: 3 });
  assert.doesNotThrow(() => assertNotWeaker(pass, strong));
  for (const back of [pass, { ...strong, minWriterVersion: 2 }, { ...strong, kdf: pass.kdf }]) assert.throws(() => assertNotWeaker(strong, back as SlotHeader), stopped);
  assert.throws(() => assertNotWeaker(pass, recovery), stopped);
});
test("opening follows the table of §21.4, and the sidecar decides nothing", () => {
  assert.equal(openAs({ v: 3, minWriterVersion: 1 }, 1), "read-write");
  assert.equal(openAs({ v: 3, minWriterVersion: 2 }, 1), "read-only");
  assert.equal(openAs({ v: 3, minWriterVersion: 2, hint: 1 }, 1), "read-only");
  assert.equal(openAs({ v: 3, minWriterVersion: 1, hint: 9 }, 1), "read-write");
  assert.equal(openAs({ v: 3, minWriterVersion: null, hint: 1 }, 1), "stopped");
  for (const v of [2, 4, null]) assert.equal(openAs({ v, minWriterVersion: 1 }, 1), "stopped");
});

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const owner = publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("hex");
const signed = (m: PortableManifest, key = privateKey): string => sign(null, Buffer.from(manifestText(m)), key).toString("hex");
const cids = ["root", "a", "b", "old"].map((t) => cidOf(Buffer.from(t)));
const closure = cids.slice(0, 3);
const manifest: PortableManifest = { ...GOLDEN.manifest.value, rootCid: cids[0]!, digest: cidSetDigest(closure), membershipDigest: cidSetDigest(cids) };

test("the golden manifest gives the same text to sign", () => assert.equal(manifestText(GOLDEN.manifest.value), GOLDEN.manifest.text));
test("a device that never saw the container reads its closure from it", () => {
  const got = readMembership(manifest, signed(manifest), owner, closure, cids);
  assert.deepEqual([...got.closure], closure);
  assert.equal(got.members.size, 4);
});
test("no pinned key, another signer, another list or an open closure stop", () => {
  const other = generateKeyPairSync("ed25519").privateKey, good = signed(manifest);
  assert.throws(() => readMembership(manifest, good, null, closure, cids), stopped);
  assert.throws(() => readMembership(manifest, signed(manifest, other), owner, closure, cids), stopped);
  assert.throws(() => readMembership({ ...manifest, epoch: manifest.epoch + 1 }, good, owner, closure, cids), stopped);
  assert.throws(() => readMembership(manifest, good, owner, closure.slice(1), cids), stopped);
  assert.throws(() => readMembership(manifest, good, owner, closure, cids.slice(1)), stopped);
  const open = { ...manifest, membershipDigest: cidSetDigest(cids.slice(0, 2)) };
  assert.throws(() => readMembership(open, signed(open), owner, closure, cids.slice(0, 2)), stopped);
});
