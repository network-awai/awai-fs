// AWAI-4130. The server here is a small copy of the gateway's rules that can be told to misbehave.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { cidOf, type Cid } from "./canon.mts";
import { CommitChain, cidText, commitDigest, commitText, makeCommit, refusalText, SeenRecord, signerFromSeed, SyncError, type Base, type Commit, type Signer, type SyncRefusal } from "./commit-chain.mts";

const NONE: Base = { epoch: 0, digest: null };
const root = (name: string): Cid => cidOf(Buffer.from(name));
function newSigner(): Signer {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return signerFromSeed(privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32), publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex"));
}
const refused = (code: SyncRefusal) => (e: unknown) => { assert.ok(e instanceof SyncError, String(e)); assert.equal(e.code, code, e.message); return true; };

class Server {
  commits: Commit[] = []; posts = 0; loseAnswer = false; before: (() => void) | undefined; answer: Response | undefined;
  readonly fetch = (async (url: string, init?: RequestInit) => {
    if (this.answer) return this.answer.clone();
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const at = url.split("/commits")[1]!;
    if (init?.method !== "POST") {
      const c = at === "/head" ? this.commits.at(-1) : this.commits[Number(at.slice(1)) - 1];
      return c ? json(200, { commit: c }) : json(404, { error: "commit-not-found" });
    }
    this.posts++; this.before?.(); this.before = undefined;
    const c = JSON.parse(String(init.body)) as Commit;
    if (c.baseEpoch < this.commits.length) return json(409, { error: "base-epoch-stale", headEpoch: this.commits.length });
    this.commits.push(c);
    if (this.loseAnswer) { this.loseAnswer = false; throw new Error("socket closed"); }
    return json(201, { commit: c });
  }) as typeof fetch;
}
const rig = (name: string, work: (r: { server: Server; signer: Signer; device: (id: string) => CommitChain; dir: (id: string) => string }) => Promise<void>) => test(name, async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "awai-chain-"));
  const server = new Server(); const signer = newSigner();
  const dir = (id: string) => { const d = path.join(base, id); fs.mkdirSync(d, { recursive: true }); return d; };
  try { await work({ server, signer, dir, device: (id) => new CommitChain("https://gateway.invalid", signer, dir(id), { fetch: server.fetch }) }); } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

rig("4130: a commit on an old base is not sent, and the reason is one a person can read", async ({ server, device }) => {
  const a = device("a"); const b = device("b");
  const one = await a.push(NONE, root("1"));
  await a.push(one, root("2"));
  const sent = server.posts;
  await assert.rejects(b.push(one, root("b")), (e) => { refused("base-epoch-stale")(e); assert.equal((e as SyncError).headEpoch, 2); return true; });
  assert.equal(server.posts, sent);
  assert.equal(server.commits.length, 2);
  assert.match(refusalText("base-epoch-stale", "ja"), /新しい内容/);
  assert.match(refusalText("base-epoch-stale", "en"), /newer content/);
});
rig("4130: losing the race after the check is the same refusal, without a silent rebase", async ({ server, signer, device }) => {
  const one = await device("a").push(NONE, root("1"));
  server.before = () => { server.commits.push(makeCommit(signer, one, root("other"))); };
  await assert.rejects(device("b").push(one, root("b")), refused("base-epoch-stale"));
  assert.deepEqual(server.commits.map((c) => c.root), [cidText(root("1")), cidText(root("other"))]);
});
rig("4130: after a lost answer the same push succeeds and adds nothing", async ({ server, device }) => {
  const a = device("a"); server.loseAnswer = true;
  await assert.rejects(a.push(NONE, root("1")), refused("unavailable"));
  assert.equal((await a.push(NONE, root("1"))).epoch, 1);
  assert.equal(server.commits.length, 1); assert.equal(server.posts, 1);
});
rig("4130: an older or emptied server is refused after a restart of the client", async ({ server, device }) => {
  const one = await device("a").push(NONE, root("1")); const two = await device("a").push(one, root("2"));
  const all = server.commits;
  server.commits = all.slice(0, 1);
  await assert.rejects(device("a").look(), refused("rolled-back"));
  await assert.rejects(device("a").push(one, root("3")), refused("rolled-back"));
  server.commits = [];
  await assert.rejects(device("a").look(), refused("rolled-back"));
  assert.equal(server.posts, 2);
  server.commits = all;
  assert.deepEqual((await device("a").look()).head, two);
});
rig("4130: another history is refused at the same epoch and at a later one", async ({ server, signer, device }) => {
  const a = device("a"); const one = await a.push(NONE, root("1")); await a.push(one, root("2"));
  const real = server.commits;
  const fork = [real[0]!]; const add = (name: string) => { const last = fork.at(-1)!; fork.push(makeCommit(signer, { epoch: last.epoch, digest: commitDigest(last) }, root(name))); };
  add("x"); server.commits = fork;
  await assert.rejects(a.look(), refused("history-split"));
  add("y"); add("z");
  await assert.rejects(a.look(), refused("history-split"));
  server.commits = real;
  assert.equal((await a.look()).trust, "continues");
});
rig("4130: without a memory an old state is accepted, and the answer says so", async ({ server, dir, device }) => {
  const a = device("a"); await a.push(await a.push(NONE, root("1")), root("2"));
  server.commits = server.commits.slice(0, 1);
  const fresh = await device("new").look();
  assert.deepEqual([fresh.head.epoch, fresh.trust], [1, "first-use"]);
  fs.rmSync(path.join(dir("a"), `seen-${a.volume}.json`));
  assert.equal((await device("a").look()).trust, "first-use");
});
rig("4130: a damaged memory stops, it does not count as a new device", async ({ dir, device }) => {
  const a = device("a"); await a.push(NONE, root("1"));
  fs.writeFileSync(path.join(dir("a"), `seen-${a.volume}.json`), '{"epoch":1');
  await assert.rejects(device("a").look(), refused("pin-unreadable"));
});
rig("4130: a commit that another key signed, or that was changed, is refused", async ({ server, device }) => {
  const a = device("a"); await a.push(NONE, root("1")); const good = server.commits[0]!;
  for (const bad of [makeCommit(newSigner(), NONE, root("1")), { ...good, root: cidText(root("2")) }, { ...good, epoch: 2, baseEpoch: 1 }, { ...good, sig: "" }]) {
    server.commits = [bad];
    await assert.rejects(device("b").look(), refused("commit-not-valid"));
  }
  server.answer = new Response("x".repeat(20_000));
  await assert.rejects(a.look(), refused("unavailable"));
});
rig("4130: the memory only moves forward", async ({ dir }) => {
  const seen = new SeenRecord(dir("m"), "0".repeat(64)); const digest = "a".repeat(64);
  seen.raise({ epoch: 5, digest }); seen.raise({ epoch: 4, digest: "b".repeat(64) }); seen.raise({ epoch: 5, digest: "c".repeat(64) });
  assert.deepEqual(seen.read(), { epoch: 5, digest });
});
test("4130: the signed text and the CID text are the ones the gateway reads", () => {
  const c = { v: 1 as const, volume: "1".repeat(64), epoch: 1, baseEpoch: 0, base: null, root: cidText(root("hello")), key: "2".repeat(64) };
  assert.equal(c.root, "bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq");
  assert.equal(commitText(c), `awai-volume-commit/v1\n${c.volume}\n1\n0\n-\n${c.root}\n${c.key}`);
});
