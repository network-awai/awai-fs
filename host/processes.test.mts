// Real host processes, real flushes, real sockets (AWAI-4119, 4120, 4121, 4123).
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { cidOf, cidSetDigest, HostError, transcript, type Cid, type ErrorCode, type Json } from "./canon.mts";
import { DriveHostClient, RequestIds, type Credential } from "./client.mts";
import { probe } from "./fs-probe.mts";
import { endpointPath } from "./server.mts";
import { closureSigningBytes } from "./service.mts";
import { block, publicHex, rid } from "./testkit.mts";
import { control, FrameReader } from "./wire.mts";

const cli = path.join(import.meta.dirname, "cli.mts");
const node = (...args: string[]) => ["--no-warnings", cli, ...args];
const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, node(...args), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })) as Record<string, unknown>;
const root = fs.mkdtempSync(path.join(fs.realpathSync(process.env.AWAI_HOST_TEST_DIR ?? (process.platform === "win32" ? os.tmpdir() : "/tmp")), "adp-"));
// The host takes no write on a disk that is not journaled, and there is no switch to change that. On
// such a disk (tmpfs in a CI container) the tests that write are skipped and the refusal is tested.
const disk = probe(root, { deviceId: "test", role: "meta", profile: "local-meta" });
const healthy = disk.grade === "A" ? "ok" : "read-only";
const writes = disk.grade === "A" ? {} : { skip: `needs a journaled disk (AWAI_HOST_TEST_DIR); this is ${disk.fsType}` };
const owner = generateKeyPairSync("ed25519");
const pids = new Set<number>();
after(() => { for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } fs.rmSync(root, { recursive: true, force: true }); });

interface Rig { dirs: string[]; credential: Credential; endpoint: string; file: string }
async function rig(name: string): Promise<Rig> {
  const at = (d: string) => path.join(root, name, d);
  for (const d of ["meta", "usb"]) fs.mkdirSync(at(d), { recursive: true });
  const dirs = ["--meta", at("meta"), "--pack", at("usb"), "--control", at("ctl"), "--runtime", path.join(root, "r")];
  run("create", ...dirs);
  await promisify(execFile)(process.execPath, node("register", ...dirs, "--product", "drive", "--signer", "s", "--install", "1", "--quota", "100000000", "--credential", at("c.json"), "--closure-signer", publicHex(owner.publicKey)));
  const credential = JSON.parse(fs.readFileSync(at("c.json"), "utf8")) as Credential;
  return { dirs, credential, endpoint: endpointPath(path.join(root, "r"), credential.lineage, credential.instance), file: at("c.json") };
}
function serve(r: Rig): Promise<{ child: ChildProcess; said: { role: string; status?: { state: string; epoch: number } } }> {
  const child = spawn(process.execPath, node("serve", ...r.dirs, "--floor-meta", "0", "--floor-pack", "0"), { stdio: ["ignore", "pipe", "pipe"] });
  pids.add(child.pid!);
  return new Promise((resolve, reject) => {
    let out = ""; let err = "";
    child.stderr!.on("data", (d) => { err += d; });
    child.stdout!.on("data", (d) => { out += d; if (out.includes("\n")) resolve({ child, said: JSON.parse(out.split("\n")[0]!) as never }); });
    child.once("exit", (c) => reject(new Error(`host exited ${c}: ${err}`)));
  });
}
const gone = (c: ChildProcess) => c.exitCode !== null || c.signalCode !== null ? Promise.resolve() : new Promise<void>((resolve) => c.once("exit", () => resolve()));
const rejects = (p: Promise<unknown>, want: ErrorCode) => assert.rejects(p, (e: unknown) => { assert.ok(e instanceof HostError, String(e)); assert.equal(e.code, want, e.message); return true; });

const [a, b] = await Promise.all([rig("a"), rig("b")]);
const first = await serve(a);

test("4119: a second start for the same volume becomes a client; another volume gets its own host", async () => {
  assert.equal(first.said.role, "host");
  const [second, other] = await Promise.all([serve(a), serve(b)]);
  assert.equal(second.said.role, "client"); await gone(second.child); assert.equal(second.child.exitCode, 0);
  assert.equal(other.said.role, "host");
  for (const r of [a, b]) { const c = await DriveHostClient.connect(r.endpoint, r.credential); assert.equal((await c.volumeStatus()).state, healthy); c.close(); }
  other.child.kill("SIGTERM"); await gone(other.child);
});
test("4134: a real host on a disk that is not journaled takes no write", { skip: healthy === "ok" && "this disk is journaled" }, async () => {
  const c = await DriveHostClient.connect(a.endpoint, a.credential); const id = rid(); const bytes = block("refused");
  assert.equal((await c.volumeStatus()).state, "read-only");
  const answer = await c.put(id, "x", bytes).then(() => "stored", (e: HostError) => e.code);
  assert.equal(answer, "read-only");
  await assert.rejects(c.get(cidOf(bytes))); c.close();
});
test("4119: a process that skips the election still cannot open the volume", async () => {
  const elsewhere = [...a.dirs.slice(0, -1), path.join(root, "r2")]; // another runtime directory, so it wins that election
  await assert.rejects(serve({ ...a, dirs: elsewhere }), /busy: another process has this volume open/);
});
test("4120 / 4122: bytes cross as data frames, survive SIGKILL, and a lost answer is found again", writes, async () => {
  const ids = new RequestIds(path.join(root, "ids")); const bytes = block("photo", 200_000); const id = ids.next();
  // Send a complete put and vanish before the answer.
  const c = await DriveHostClient.connect(a.endpoint, a.credential);
  const lost = c.put(id, "x", bytes); lost.catch(() => undefined);
  const again = await DriveHostClient.connect(a.endpoint, a.credential);
  for (let i = 0; i < 100 && (await again.commitStatus(id)).state === "unknown"; i++) await new Promise((r) => setTimeout(r, 50));
  const status = await again.commitStatus(id);
  assert.equal(status.state, "committed"); c.close();
  first.child.kill("SIGKILL"); await gone(first.child);
  await assert.rejects(again.volumeStatus(), /transport/);
  const next = await serve(a);
  assert.deepEqual([next.said.role, next.said.status!.state, next.said.status!.epoch], ["host", "ok", first.said.status!.epoch + 1]);
  const d = await DriveHostClient.connect(a.endpoint, a.credential);
  assert.deepEqual(await d.commitStatus(id), status);
  assert.deepEqual((await d.put(id, "x", bytes)).body && await d.commitStatus(id), status, "the repeat is the same commit");
  assert.deepEqual(await d.get(cidOf(bytes)), bytes);
  d.close();
});
test("4120: unknown versions, oversize control messages, inline bytes and short streams are refused", writes, async () => {
  const c = await DriveHostClient.connect(a.endpoint, a.credential);
  await rejects(c.call("get-volume-status", {}, { schemaVersion: 2 }), "version-unsupported");
  await rejects(c.call("get-volume-status", {}, { schemaVersion: 0 }), "version-unsupported");
  await rejects(c.call("format-disk", {}), "version-unsupported");
  const good = block("s", 5000); const cid = cidOf(good); const put = { path: "x", size: 5000, cid, sha256: cid.slice(8), e2eePolicy: "client-sealed" };
  await rejects(c.call("put", put, { requestId: rid(), bytes: good.subarray(0, 100) }), "cid-mismatch");
  await rejects(c.call("put", { ...put, cid: cidOf(block("t")) }, { requestId: rid(), bytes: good }), "cid-mismatch");
  await rejects(c.call("put", { ...put, size: 262_145 }, { requestId: rid(), bytes: block("u", 400_000) }), "too-large");
  assert.equal((await c.volumeStatus()).state, "ok", "the connection stays usable after a typed refusal");
  await rejects(c.call("get-volume-status", { padding: "x".repeat(1 << 20) }), "too-large");
  const e = await DriveHostClient.connect(a.endpoint, a.credential);
  await rejects(e.call("put", { ...put, bytes: good.toString("base64") }, { requestId: rid() }), "unauthorized"); e.close();
  const f = await DriveHostClient.connect(a.endpoint, a.credential); await rejects(f.get(cid), "unauthorized"); f.close();
});
test("4120: a closure over the control limit goes in chunks, and a damaged chunk changes nothing", writes, async () => {
  const c = await DriveHostClient.connect(a.endpoint, a.credential);
  const nodes = [block("n1", 50), block("n2", 50)]; for (const n of nodes) await c.put(rid(), "n", n);
  const cids = nodes.map((n) => cidOf(n)).sort(); const fake = Array.from({ length: 20_000 }, (_, i) => cidOf(Buffer.from(`f${i}`))).sort();
  const send = async (list: Cid[], epoch: number, change: Record<string, Json> = {}, bytes = Buffer.from(list.join(""), "hex")) => {
    const membership = (await c.put(rid(), "n", nodes[0]!).catch(() => undefined))?.body as { membershipDigest?: string } | undefined;
    const chunks: Cid[][] = []; for (let i = 0; i < list.length; i += 16_384) chunks.push(list.slice(i, i + 16_384));
    const body = { v: 1 as const, namespaceId: a.credential.handle, rootCid: list[0]!, epoch, mode: "chunked" as const, chunkCount: chunks.length, membershipDigest: membership?.membershipDigest ?? "", digest: cidSetDigest(list) };
    return c.call("set-closure", { ...body, chunkDigests: chunks.map((x) => cidSetDigest(x)), signer: { keyId: publicHex(owner.publicKey), alg: "Ed25519" }, signature: sign(null, Buffer.from(closureSigningBytes(body)), owner.privateKey).toString("hex"), ...change }, { requestId: rid(), bytes });
  };
  await rejects(send(fake, 1), "closure-unknown"); // 720 kB of CIDs arrive and are checked; none is stored
  const cut = Buffer.from(cids.join(""), "hex").subarray(0, 36);
  await rejects(send(cids, 1, {}, cut), "closure-digest-mismatch");
  assert.equal(((await send(cids, 1)).body as { epoch: number }).epoch > 0, true);
  c.close();
});
test("4121: strangers, stolen handles and impostor hosts are refused", async () => {
  await rejects(DriveHostClient.connect(a.endpoint, { ...a.credential, secret: "11".repeat(32) }), "unauthorized");
  await rejects(DriveHostClient.connect(a.endpoint, { ...a.credential, handle: "0".repeat(32) }), "unauthorized");
  const raw = net.connect(a.endpoint); const reader = new FrameReader(raw);
  raw.write(control({ schemaVersion: 1, op: "get-volume-status" })); await reader.json(); raw.write(control({}));
  assert.equal(((await reader.json()) as { body: { code: string } }).body.code, "unauthorized"); assert.equal(await reader.next(), undefined, "closed"); raw.destroy();
  // A squatter on another path with its own key, and one that replays the real key without holding it.
  const mine = generateKeyPairSync("ed25519"); let proofs = 0;
  for (const key of [publicHex(mine.publicKey), a.credential.hostKey]) {
    const file = path.join(root, `squat-${proofs}-${key.slice(0, 4)}`);
    const server = net.createServer(async (s) => {
      s.on("error", () => undefined); const r = new FrameReader(s); const hello = (await r.json<{ nonce: string; handle: string }>())!;
      const said = transcript(a.credential.lineage, a.credential.instance, hello.handle, hello.nonce, "n");
      s.write(control({ schemaVersion: 1, nonce: "n", hostKey: key, signature: sign(null, Buffer.from(said), mine.privateKey).toString("hex") }));
      if (await r.next().catch(() => undefined)) proofs++;
    });
    await new Promise<void>((resolve) => server.listen(file, resolve));
    await rejects(DriveHostClient.connect(file, a.credential), "unauthorized");
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  assert.equal(proofs, 0, "the client proves nothing to an unverified host");
});
test("4121: endpoint and control record are closed to other users", () => {
  const mode = (f: string) => (fs.statSync(f).mode & 0o777).toString(8);
  assert.deepEqual([mode(path.dirname(a.endpoint)), mode(a.endpoint), mode(path.join(root, "a", "ctl")), mode(a.file)], ["700", "600", "700", "600"]);
});
test("4119: the host outlives the program that started it", async () => {
  const { pid } = run("serve", ...b.dirs, "--floor-meta", "0", "--floor-pack", "0", "--detach") as { pid: number }; // that program has exited now
  pids.add(pid);
  let c: DriveHostClient | undefined;
  for (let i = 0; i < 100 && !c; i++) { c = await DriveHostClient.connect(b.endpoint, b.credential).catch(() => undefined); if (!c) await new Promise((r) => setTimeout(r, 100)); }
  assert.equal((await c!.volumeStatus()).state, healthy); c!.close();
});
test("4123: no module a client or an OS adapter loads can reach the volume", () => {
  const reached = new Set<string>();
  const visit = (file: string) => {
    if (reached.has(file)) return; reached.add(file);
    const source = fs.readFileSync(path.join(import.meta.dirname, file), "utf8");
    for (const m of source.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from "\.\/([^"]+)"/gms)) visit(m[1]!);
    assert.doesNotMatch(source, /import\(/, file);
  };
  visit("client.mts");
  assert.deepEqual([...reached].sort(), ["canon.mts", "client.mts", "wire.mts"]);
});
