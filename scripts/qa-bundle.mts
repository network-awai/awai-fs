#!/usr/bin/env node
// The evidence bundle of AWAI-2781: save, stop every process, empty the cache, open again, and damage the storage on
// purpose. It drives the real host process with real flushes and a synthetic corpus; no person's data, no network.
//   node scripts/qa-bundle.mts --out DIR [--kills 20]        exit code 1 when a check fails
// A check that cannot run here is written down as not-run. It is never counted as a success.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { cidOf, sha256Hex, type Cid } from "../host/canon.mts";
import { DriveHostClient, RequestIds, type Credential } from "../host/client.mts";
import { probe } from "../host/fs-probe.mts";
import { endpointPath } from "../host/server.mts";

const { values } = parseArgs({ options: { out: { type: "string" }, kills: { type: "string", default: "20" } } });
if (!values.out) throw new Error("--out DIR is required");
const KILLS = Number(values.kills), CHUNK = 65_536, repo = path.join(import.meta.dirname, "..");
const root = fs.mkdtempSync(path.join(fs.realpathSync(process.env.AWAI_HOST_TEST_DIR ?? "/tmp"), "awai-qa-")), at = (...p: string[]): string => path.join(root, ...p);
for (const d of ["meta", "pack"]) fs.mkdirSync(at(d));
const dirs = ["--meta", at("meta"), "--pack", at("pack"), "--control", at("ctl"), "--runtime", at("r")], cli = path.join(repo, "host/cli.mts");
const run = (...args: string[]): string => execFileSync(process.execPath, ["--no-warnings", cli, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

type Check = { readonly id: string; readonly kind: "correct" | "refusal" | "control"; readonly question: string; readonly result: "pass" | "fail" | "not-run"; readonly seen: string };
const checks: Check[] = [];
const check = (id: string, kind: Check["kind"], question: string, good: boolean, seen: string): void => { checks.push({ id, kind, question, result: good ? "pass" : "fail", seen }); console.log(good ? "pass" : "FAIL", id, seen); };
const notRun = (id: string, question: string, why: string): void => { checks.push({ id, kind: "correct", question, result: "not-run", seen: why }); };

// The corpus is computed, so that anybody gets the same bytes: byte i of file n is a byte of sha256(n, block of i).
const corpus = ([["note.txt", 900], ["empty", 0], ["one-chunk", CHUNK], ["photo", 1_000_003], ["film", 5 * 1_048_576 + 17]] as const).map(([name, size]) => {
  const bytes = Buffer.concat(Array.from({ length: Math.ceil(size / 32) }, (_, i) => Buffer.from(sha256Hex(Buffer.from(`${name}:${i}`)), "hex"))).subarray(0, size);
  const chunks = Array.from({ length: Math.ceil(size / CHUNK) }, (_, i) => bytes.subarray(i * CHUNK, (i + 1) * CHUNK));
  return { name, size, bytes, chunks, sha256: sha256Hex(bytes) };
});
type Entry = { name: string; size: number; sha256: string; chunks: Cid[] };
const manifest: Entry[] = corpus.map((f) => ({ name: f.name, size: f.size, sha256: f.sha256, chunks: f.chunks.map((c) => cidOf(c)) }));
const rootBytes = Buffer.from(JSON.stringify({ v: 1, files: manifest })), rootCid = cidOf(rootBytes);

let child: ChildProcess | undefined;
const gone = (c: ChildProcess): Promise<void> => (c.exitCode !== null || c.signalCode !== null ? Promise.resolve() : new Promise((r) => c.once("exit", () => r())));
async function start(): Promise<{ client: DriveHostClient; state: string; reason: string } | { refused: string }> {
  const c = (child = spawn(process.execPath, ["--no-warnings", cli, "serve", ...dirs, "--floor-meta", "0", "--floor-pack", "0"], { stdio: ["ignore", "pipe", "pipe"] })); let err = "";
  const said = await new Promise<string | null>((resolve) => { let out = ""; c.stderr!.on("data", (d) => { err += d; }); c.stdout!.on("data", (d) => { out += d; if (out.includes("\n")) resolve(out); }); c.once("exit", () => resolve(null)); });
  if (said === null) return { refused: err.trim().split("\n").at(-1) ?? "exit" };
  const client = await DriveHostClient.connect(endpointPath(at("r"), credential.lineage, credential.instance), credential), s = await client.volumeStatus();
  return { client, state: s.state, reason: s.reason };
}
async function kill(): Promise<void> { if (child) { child.kill("SIGKILL"); await gone(child); } }
/** Reads all files again from the root CID alone. */
async function readAll(client: DriveHostClient): Promise<string> {
  const top = JSON.parse((await client.get(rootCid)).toString()) as { v: number; files: Entry[] };
  for (const f of top.files) { const parts: Buffer[] = []; for (const c of f.chunks) parts.push(await client.get(c)); const b = Buffer.concat(parts); if (b.length !== f.size || sha256Hex(b) !== f.sha256 || !b.equals(corpus.find((x) => x.name === f.name)!.bytes)) return `other bytes in ${f.name}`; }
  return "same bytes";
}
const attempt = async (f: () => Promise<string>): Promise<string> => { try { return await f(); } catch (e) { return `refused: ${(e as { code?: string }).code ?? (e as Error).message}`; } };

const disk = probe(at("meta"), { deviceId: "qa", role: "meta", profile: "local-meta" });
if (disk.grade !== "A") throw new Error(`the host takes no write on this disk (${disk.fsType}); set AWAI_HOST_TEST_DIR to a journaled one`);
run("create", ...dirs); run("register", ...dirs, "--product", "qa", "--signer", "qa", "--install", "1", "--quota", "1000000000", "--credential", at("c.json"));
const credential = JSON.parse(fs.readFileSync(at("c.json"), "utf8")) as Credential, ids = new RequestIds(at("ids"));

try {
  let on = await start(); if (!("client" in on)) throw new Error(on.refused);
  for (const f of corpus) for (const c of f.chunks) await on.client.put(ids.next(), "x", c);
  await on.client.put(ids.next(), "x", rootBytes);
  check("save", "correct", "The host confirms every block of five files and of the root", true, `${corpus.reduce((n, f) => n + f.chunks.length, 1)} blocks, root ${rootCid}`);

  await kill(); fs.rmSync(at("meta/cache"), { recursive: true, force: true }); fs.rmSync(at("ids"), { force: true });
  on = await start(); if (!("client" in on)) throw new Error(on.refused);
  check("restore-after-stop-and-empty-cache", "correct", "Every process was killed and the cache was deleted. Does the root CID alone give all files back?", await attempt(() => readAll((on as { client: DriveHostClient }).client)) === "same bytes", "bytes, sizes, SHA-256, CIDs and root are the same");
  const film = manifest.find((f) => f.name === "film")!, [from, to] = [100_000, 200_100], first = Math.floor(from / CHUNK), last = Math.floor((to - 1) / CHUNK), some: Buffer[] = [];
  for (let i = first; i <= last; i++) some.push(await on.client.get(film.chunks[i]!));
  const part = Buffer.concat(some).subarray(from - first * CHUNK, to - first * CHUNK);
  check("range", "correct", `Are bytes ${from} to ${to - 1} of one file the same, read from the ${last - first + 1} blocks that hold them?`, part.equals(corpus.find((f) => f.name === "film")!.bytes.subarray(from, to)), `${part.length} bytes from ${last - first + 1} of ${film.chunks.length} blocks`);

  // Killed while writing: what was confirmed is there, what was not confirmed is whole or absent.
  let confirmed = 0, open = 0, wrong = 0; const early = [cidOf(rootBytes)];
  for (let k = 0; k < KILLS; k++) {
    const mine: { cid: Cid; bytes: Buffer; id: string; ok: boolean }[] = [], client: DriveHostClient = on.client;
    const writing = (async () => { for (let i = 0; i < 400; i++) { const bytes = Buffer.from(sha256Hex(Buffer.from(`kill:${k}:${i}`)).repeat(300)), one = { cid: cidOf(bytes), bytes, id: ids.next(), ok: false }; mine.push(one); await client.put(one.id, "x", bytes); one.ok = true; } })().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 150 + ((k * 137) % 450))); await kill(); await writing;
    on = await start(); if (!("client" in on)) throw new Error(on.refused);
    if (on.state !== "ok") wrong++;
    for (const m of mine) { const s = (await on.client.commitStatus(m.id)).state, got = await on.client.get(m.cid).then((b) => (b.equals(m.bytes) ? "same" : "other"), () => "absent"); if (m.ok) { confirmed++; if (s !== "committed" || got !== "same") wrong++; } else { open++; if (got === "other" || (s === "committed") !== (got === "same")) wrong++; } }
    if (!(await on.client.get(early[0]!)).equals(rootBytes)) wrong++;
  }
  check("killed-while-writing", "correct", `The host was killed ${KILLS} times while it wrote. Is every confirmed block there, and is an unconfirmed one whole or absent?`, wrong === 0 && confirmed > 0, `${confirmed} confirmed blocks kept, ${open} without an answer, ${wrong} wrong`);

  // Damage. A refusal must be an error or a stop, and never an older or another content.
  const files = (d: string): string[] => fs.readdirSync(at(d), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
  const slots = [0, 1].map((n) => at(`meta/root-${n}`));
  async function damaged(id: string, question: string, change: () => void): Promise<void> {
    await kill(); const keep = new Map([...files("meta"), ...files("pack"), ...files("ctl")].map((f) => [f, fs.readFileSync(f)]));
    change();
    const now = await start(); let seen: string;
    if ("refused" in now) seen = `host does not start: ${now.refused}`;
    else { const read = await attempt(() => readAll(now.client)), write = await attempt(async () => { await now.client.put(ids.next(), "x", Buffer.from(id)); return "written"; }); seen = `state ${now.state} (${now.reason}); read: ${read}; write: ${write}`; }
    const stopped = "refused" in now || now.state !== "ok", readBack = seen.includes("read: same bytes"), other = seen.includes("other bytes");
    check(id, "refusal", question, !other && (stopped ? !seen.includes("write: written") : !readBack), seen.replaceAll(root, "<dir>"));
    await kill(); for (const f of [...files("meta"), ...files("pack"), ...files("ctl")]) if (!keep.has(f)) fs.rmSync(f); for (const [f, b] of keep) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); }
  }
  const flip = (f: string, where: number): void => { const b = fs.readFileSync(f); b[where < 0 ? b.length + where : where]! ^= 1; fs.writeFileSync(f, b); };
  await damaged("root-pointer-damaged", "Both records that point to the root are damaged", () => { for (const s of slots) flip(s, 40); });
  await damaged("root-pointer-missing", "Both records that point to the root are gone", () => { for (const s of slots) fs.rmSync(s, { force: true }); });
  await damaged("unknown-version", "The records name a format version that this program does not know, with a correct digest", () => {
    // Only the format name is new: digests and the chain between the two records stay right.
    const read = slots.filter((s) => fs.existsSync(s)).map((s) => ({ s, root: JSON.parse((JSON.parse(fs.readFileSync(s, "utf8")) as { body: string }).body) as { generation: number; prev: string; format: string } })).sort((x, y) => x.root.generation - y.root.generation);
    let before: string | undefined;
    for (const { s, root: r } of read) { const body = JSON.stringify({ ...r, format: "awai-drive-host-99", ...(before ? { prev: before } : {}) }); before = sha256Hex(Buffer.from(body)); fs.writeFileSync(s, JSON.stringify({ body, digest: before })); }
  });
  await damaged("content-damaged", "One bit of the block that holds the root is changed in the data files", () => { let hit = 0; for (const f of [...files("pack"), ...files("meta/wal")]) { const b = fs.readFileSync(f), i = b.indexOf(rootBytes); if (i >= 0) { flip(f, i + 10); hit++; } } if (!hit) throw new Error("the block was not found"); });
  await damaged("content-missing", "The data files are gone", () => { for (const f of files("pack")) fs.rmSync(f); });
  on = await start(); if (!("client" in on)) throw new Error(on.refused);
  const bad = cidOf(Buffer.from("nobody saved this")), here = on.client;
  check("invalid-link", "refusal", "The root names a block that nobody saved", (await attempt(async () => (await here.get(bad)).toString())).startsWith("refused"), await attempt(async () => (await here.get(bad)).toString()));
  check("whole-again", "control", "With the damage undone, is everything readable again? This shows that the damage caused the refusals", on.state === "ok" && await attempt(() => readAll(here)) === "same bytes", `state ${on.state}`);
} finally { await kill(); fs.rmSync(root, { recursive: true, force: true }); }

notRun("operating-system-restart", "Is everything there after the machine restarts and the cache of the system is lost?", "needs a machine that may be restarted");
notRun("power-cut", "Is everything there after the power was cut?", "needs a device with a switched supply; the raw disk format has a simulation in native/disk_test.py");
notRun("loss-of-a-node", "Is everything there after an independent machine is lost?", "one machine only; copies on other nodes are outside this program");

const git = (...a: string[]): string => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
const inputs = ["scripts/qa-bundle.mts", ...fs.readdirSync(path.join(repo, "host")).filter((f) => f.endsWith(".mts")).map((f) => `host/${f}`), "pnpm-lock.yaml"].sort();
const count = (r: Check["result"]): number => checks.filter((c) => c.result === r).length;
const bundle = {
  schema: "awai.qa-bundle.v1", issue: "AWAI-2781", at: new Date().toISOString(), command: `node scripts/qa-bundle.mts --kills ${KILLS}`,
  source: { repository: "network-awai/awai-fs", commit: process.env.AWAI_SOURCE_COMMIT ?? git("rev-parse", "HEAD"), files: Object.fromEntries(inputs.map((f) => [f, sha256Hex(fs.readFileSync(path.join(repo, f)))])) },
  environment: { system: `${os.type()} ${os.release()}`, architecture: process.arch, node: process.version, disk: disk.fsType, diskGrade: disk.grade },
  corpus: { note: "synthetic, computed by the program", root: rootCid, files: manifest.map(({ name, size, sha256 }) => ({ name, size, sha256 })) },
  counts: { pass: count("pass"), fail: count("fail"), notRun: count("not-run") }, checks,
};
fs.mkdirSync(values.out, { recursive: true }); fs.writeFileSync(path.join(values.out, "bundle.json"), `${JSON.stringify(bundle, null, 1)}\n`);
console.log(JSON.stringify(bundle.counts)); process.exitCode = bundle.counts.fail ? 1 : 0;
