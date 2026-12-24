import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cidOf, HostError, sha256Hex, type Cid, type ErrorCode } from "./canon.mts";
import { RequestIds } from "./client.mts";
import { ControlRecord } from "./control.mts";
import { detectFsType, probe } from "./fs-probe.mts";
import { block, Bench, fast, rid, tree } from "./testkit.mts";
import { Volume } from "./volume.mts";
import { excludeFromBackup } from "./backup-exclusion.mts";

const DAY = 86_400_000;
const bench = (name: string, work: (b: Bench) => void) => test(name, () => { const b = new Bench(); try { work(b); } finally { b.dispose(); } });
const code = (want: ErrorCode, pattern = /./) => (e: unknown) => { assert.ok(e instanceof HostError, String(e)); assert.equal(e.code, want, e.message); assert.match(e.reason, pattern); return true; };
const failed = (r: { state: string; code?: string }, want: ErrorCode) => { assert.equal(r.state, "failed", JSON.stringify(r)); assert.equal(r.code, want); };
const ok = (r: { state: string }) => assert.equal(r.state, "committed", JSON.stringify(r));
const seqOf = (r: unknown) => (r as { commit: { seq: number } }).commit.seq;

// ---------------------------------------------------------------- AWAI-4122: idempotent requests
bench("4122: after a lost answer the status answers, and a repeat commits nothing", (b) => {
  const c = b.start().client(); const id = rid(); const bytes = block("a");
  const first = b.put(c, bytes, id);
  ok(first);
  assert.deepEqual(b.service.commitStatus(c, id), first);
  const before = tree(b.meta) + tree(b.pack);
  assert.deepEqual(b.put(c, bytes, id), first);
  assert.equal(tree(b.meta) + tree(b.pack), before);
});
bench("4122: the same id with another payload or target is a conflict and writes nothing", (b) => {
  const c = b.start().client(); const id = rid();
  ok(b.put(c, block("a"), id));
  const before = tree(b.meta) + tree(b.pack);
  assert.throws(() => b.put(c, block("b"), id), code("idempotency-conflict"));
  assert.throws(() => b.service.pin(c, id, cidOf(block("a")), true), code("idempotency-conflict"));
  assert.equal(tree(b.meta) + tree(b.pack), before);
  assert.equal(b.control.audits().filter((a) => a.reason === "idempotency-conflict").length, 2);
});
bench("4122: an expired record is unknown, stays unknown, and a repeat is not run again", (b) => {
  const c = b.start().client(); const id = rid(); const silent = rid();
  ok(b.put(c, block("a"), id)); ok(b.put(c, block("b"), silent));
  b.now += 29.5 * DAY;
  assert.equal(b.service.commitStatus(c, id).state, "committed"); // starts the 24 h window
  b.now += 0.6 * DAY;
  assert.equal(b.service.commitStatus(c, silent).state, "unknown", "30 days after receipt");
  assert.equal(b.service.commitStatus(c, id).state, "committed", "24 h after the answer have not passed");
  b.now += DAY;
  assert.equal(b.service.commitStatus(c, id).state, "unknown");
  const before = tree(b.meta) + tree(b.pack);
  assert.equal(b.put(c, block("a"), id).state, "unknown");
  assert.equal(tree(b.meta) + tree(b.pack), before);
});
bench("4122: over the cap the oldest records become unknown", (b) => {
  const c = b.start({}, { maxRequests: 2 }).client(); const ids = [rid(), rid(), rid()];
  ids.forEach((id, i) => { b.now += 1; ok(b.put(c, block(String(i)), id)); });
  assert.deepEqual(ids.map((id) => b.service.commitStatus(c, id).state), ["unknown", "committed", "committed"]);
});
bench("4122: false CID, short read and oversize block are refused once and stay refused", (b) => {
  const c = b.start().client(); const good = block("a");
  const cases: [string, Buffer, { cid?: Cid; size?: number }, ErrorCode][] = [
    [rid(), good, { cid: cidOf(block("other")) }, "cid-mismatch"], [rid(), good.subarray(0, 10), { cid: cidOf(good), size: good.length }, "cid-mismatch"], [rid(), block("big", 262_145), {}, "too-large"]];
  const before = tree(b.meta) + tree(b.pack);
  for (const [id, bytes, over, want] of cases) {
    failed(b.put(c, bytes, id, over), want);
    failed(b.service.commitStatus(c, id), want);
    failed(b.put(c, bytes, id, over), want);
  }
  assert.equal(tree(b.meta) + tree(b.pack), before);
  ok(b.put(c, block("max", 262_144)));
});
bench("4122: request ids are random, unique across restarts, and never all zero", (b) => {
  const file = path.join(b.root, "ids");
  const seen = new Set(Array.from({ length: 50 }, () => new RequestIds(file).next())); // a new client each time
  assert.equal(seen.size, 50);
  const used = [...seen][0]!;
  const queue = [Buffer.alloc(32), Buffer.from(used, "hex"), Buffer.alloc(32, 7)];
  assert.equal(new RequestIds(file, () => queue.shift()!).next(), "07".repeat(32));
  b.start(); const c = b.client();
  assert.throws(() => b.put(c, block("a"), "0".repeat(64)), code("unauthorized"));
});
bench("4122: a crash after the WAL sync settles as committed on the next open, with membership", (b) => {
  let armed = false;
  b.start({ fault: (p) => { if (armed && p === "wal-after-sync") throw new Error("power off"); } });
  const c = b.client(); const id = rid(); const bytes = block("a");
  armed = true;
  assert.throws(() => b.put(c, bytes, id), code("internal-error"));
  assert.equal(b.service.commitStatus(c, id).state, "unknown", "the host does not guess");
  assert.equal(b.put(c, bytes, id).state, "unknown", "and does not write twice");
  b.crash().start();
  assert.deepEqual(b.service.recovery, { settled: 1, unmatched: 0 });
  assert.equal(b.service.commitStatus(c, id).state, "committed");
  assert.deepEqual(b.service.get(c, cidOf(bytes)), bytes);
});
bench("4122: a crash before the WAL sync leaves unknown, never committed", (b) => {
  let armed = false;
  b.start({ fault: (p) => { if (armed && p === "wal-before-sync") throw new Error("power off"); } });
  const c = b.client(); const id = rid();
  armed = true;
  assert.equal(b.put(c, block("a"), id).state, "unknown");
  // The medium lost the unsynced frame.
  const wal = path.join(b.meta, "wal"); const last = fs.readdirSync(wal).sort().at(-1)!;
  fs.truncateSync(path.join(wal, last), fs.statSync(path.join(wal, last)).size - 5);
  b.crash().start();
  assert.equal(b.service.commitStatus(c, id).state, "unknown");
  assert.equal(b.service.volume.has(cidOf(block("a"))), false);
  assert.equal(fs.readdirSync(path.join(b.meta, "orphan")).length, 1, "the cut tail is kept as evidence");
});
bench("4122: an acceptance that was lost is not invented from the WAL", (b) => {
  let armed = false;
  b.start({ fault: (p) => { if (armed && p === "wal-after-sync") throw new Error("power off"); } });
  const c = b.client(); const id = rid(); armed = true;
  assert.throws(() => b.put(c, block("a"), id));
  b.now += 31 * DAY; // the acceptance expires before the next open
  b.crash(); const control = new ControlRecord(b.controlDir, { ...fast, now: () => b.now }); control.expire(); control.close();
  b.start();
  assert.deepEqual(b.service.recovery, { settled: 0, unmatched: 1 });
  assert.equal(b.service.commitStatus(c, id).state, "unknown");
});

// ---------------------------------------------------------------- AWAI-4138: quota and device floor
bench("4138: the device floor answers no-space and writes nothing", (b) => {
  const c = b.start({ floors: { meta: 500, pack: 5000 } }).client();
  for (const [dir, free] of [[b.pack, 5999], [b.meta, 499]] as const) {
    b.free = { [dir]: free };
    const before = tree(b.meta) + tree(b.pack);
    failed(b.put(c, block("a", 1000)), "no-space");
    assert.equal(tree(b.meta) + tree(b.pack), before);
  }
  b.free = { [b.pack]: 6000, [b.meta]: 500 };
  ok(b.put(c, block("a", 1000)));
});
bench("4138: ENOSPC while writing is no-space, keeps every earlier block and confirms nothing", (b) => {
  let full = false;
  b.start({ fault: (p) => { if (full && p === "segment") throw Object.assign(new Error("full"), { code: "ENOSPC" }); } });
  const c = b.client(); ok(b.put(c, block("a")));
  full = true; const id = rid();
  failed(b.put(c, block("b"), id), "no-space");
  full = false;
  assert.equal(b.service.volume.has(cidOf(block("b"))), false);
  assert.deepEqual(b.service.get(c, cidOf(block("a"))), block("a"));
  ok(b.put(c, block("b")));
});
bench("4138: quota-exceeded is a different answer, per client, and also writes nothing", (b) => {
  const c = b.start().client("drive", 2500); const other = b.client("mail", 2500);
  ok(b.put(c, block("a"))); ok(b.put(c, block("b")));
  const before = tree(b.meta) + tree(b.pack);
  failed(b.put(c, block("c")), "quota-exceeded");
  assert.equal(tree(b.meta) + tree(b.pack), before);
  assert.equal(b.control.used(c), 2000);
  assert.equal(b.control.reserved(), 0, "a refused write leaves no reservation");
  ok(b.put(other, block("c")));
  assert.throws(() => b.control.registerClient("x", "s", "i", { quota: Infinity }), code("internal-error", /quota/));
});
bench("4138: live reservations count, and losing them does not reduce actual use", (b) => {
  const c = b.start().client("drive", 2500);
  ok(b.put(c, block("a")));
  const r = b.control.reserve(c, 1000);
  failed(b.put(c, block("b")), "quota-exceeded");
  b.stop().start(); void r;
  assert.equal(b.control.reserved(), 0); assert.equal(b.control.used(c), 1000);
  ok(b.put(c, block("b")));
});
bench("4138: pinning and unpinning never change actual use", (b) => {
  const c = b.start().client("drive", 1000); const cid = cidOf(block("a"));
  ok(b.put(c, block("a")));
  for (const on of [true, false, true]) { ok(b.service.pin(c, rid(), cid, on)); assert.equal(b.control.used(c), 1000); }
});

// ---------------------------------------------------------------- AWAI-4134: probe and FLUSH grade
bench("4134: this machine's filesystem is probed and the result is kept per device", (b) => {
  b.start({ fsTypes: {} });
  const records = b.control.probes() as unknown as { deviceId: string; primitive: string; fsType: string; checks: object; destructive: boolean; powerCut: string }[];
  assert.equal(records.length, 2);
  assert.equal(new Set(records.map((r) => r.deviceId)).size, 2);
  for (const r of records) {
    assert.equal(r.fsType, detectFsType(b.meta));
    assert.equal(r.primitive, process.platform === "darwin" ? "F_FULLFSYNC" : "fsync");
    assert.deepEqual(r.checks, { entrySurvives: "pass", renameAtomic: "pass", over4GiB: "pass" });
    assert.deepEqual([r.destructive, r.powerCut], [false, "unknown"], "no claim about the medium");
  }
  b.stop();
  const control = new ControlRecord(b.controlDir, fast); assert.equal(control.probes().length, 2, "survives a restart"); control.close();
});
bench("4134: a probe with a weaker primitive does not pass", (b) => {
  const base = { deviceId: "d", role: "meta", profile: "local-meta", fsType: "apfs" } as const;
  assert.equal(probe(b.meta, base).grade, "A");
  assert.equal(probe(b.meta, { ...base, primitive: "fsync-without-full-flush" }).grade, "C");
  const c = b.start({ primitive: "fsync-without-full-flush" }).client();
  assert.equal(b.service.volume.status().state, "read-only");
  failed(b.put(c, block("a")), "read-only");
});
bench("4134: SMB and NFS are refused for every profile, exFAT for Portable-USB", (b) => {
  for (const fsType of ["smbfs", "cifs", "nfs", "nfs4", "webdav", "9p"]) for (const profile of ["local-meta", "portable-usb"] as const)
    assert.throws(() => probe(b.pack, { deviceId: "d", role: "pack", profile, fsType }), code("stopped", /network/));
  assert.throws(() => probe(b.pack, { deviceId: "d", role: "pack", profile: "portable-usb", fsType: "exfat" }), code("stopped", /journaled/));
  assert.equal(probe(b.pack, { deviceId: "d", role: "pack", profile: "local-meta", fsType: "exfat" }).grade, "B", "a pack device may be exFAT, but never grade A");
  b.start({ fsTypes: { meta: "apfs", pack: "smbfs" } });
  assert.match(b.service.volume.status().reason, /network filesystem refused/);
  assert.equal(b.service.volume.status().state, "stopped");
});
bench("4134: a failed sync drops A to C and stops writing at once, reads go on", (b) => {
  let broken = false;
  b.start({ fault: (p) => { if (broken && p === "wal-before-sync") throw new Error("EIO"); } });
  const c = b.client(); ok(b.put(c, block("a")));
  assert.equal(b.service.volume.status().grade, "A");
  broken = true;
  assert.equal(b.put(c, block("b")).state, "unknown", "the group is not confirmed");
  broken = false;
  assert.deepEqual([b.service.volume.status().state, b.service.volume.status().grade], ["read-only", "C"]);
  const before = tree(b.meta) + tree(b.pack);
  failed(b.put(c, block("d")), "read-only");
  assert.equal(tree(b.meta) + tree(b.pack), before);
  assert.deepEqual(b.service.get(c, cidOf(block("a"))), block("a"));
});

// ---------------------------------------------------------------- AWAI-4135: removal, safe eject, replacement
bench("4135: while the device is away, reads come from verified cache only and writes are refused", (b) => {
  const c = b.start().client(); const a = block("a"); const d = block("d");
  ok(b.put(c, a)); ok(b.put(c, d)); b.service.volume.cacheFill(cidOf(a), a);
  fs.renameSync(b.pack, `${b.pack}-away`);
  assert.equal(b.service.volume.status().state, "degraded-pack-absent");
  assert.deepEqual(b.service.get(c, cidOf(a)), a);
  assert.throws(() => b.service.get(c, cidOf(d)), code("volume-absent"));
  failed(b.put(c, block("e")), "volume-absent");
  fs.writeFileSync(path.join(b.meta, "cache", cidOf(a)), "tampered");
  assert.throws(() => b.service.get(c, cidOf(a)), code("volume-absent"));
  assert.throws(() => b.service.volume.cacheFill(cidOf(d), a), code("cid-mismatch"));
  b.service.volume.cacheFill(cidOf(d), d); // fetched from the network by the sync client
  assert.deepEqual(b.service.get(c, cidOf(d)), d);
  fs.renameSync(`${b.pack}-away`, b.pack);
  assert.equal(b.service.volume.status().state, "ok");
  assert.deepEqual(b.service.get(c, cidOf(a)), a);
});
bench("4135: an empty mount point never becomes a new volume on the internal disk", (b) => {
  const c = b.start().client(); ok(b.put(c, block("a")));
  fs.renameSync(b.pack, `${b.pack}-away`); fs.mkdirSync(b.pack);
  failed(b.put(c, block("b")), "volume-absent");
  assert.deepEqual(fs.readdirSync(b.pack), []);
  b.crash().start();
  assert.equal(b.service.volume.status().state, "degraded-pack-absent");
  assert.deepEqual(fs.readdirSync(b.pack), []);
});
bench("4135: a foreign or damaged device is stopped, not degraded", (b) => {
  const c = b.start().client(); ok(b.put(c, block("a")));
  const other = new Bench(); fs.renameSync(b.pack, `${b.pack}-away`); fs.cpSync(other.pack, b.pack, { recursive: true }); other.dispose();
  assert.equal(b.service.volume.status().state, "stopped");
  assert.throws(() => b.service.get(c, cidOf(block("a"))), code("stopped", /different pack device/));
});
bench("4135: a device that comes back without an acknowledged block is stopped", (b) => {
  const c = b.start().client(); ok(b.put(c, block("a")));
  fs.renameSync(b.pack, `${b.pack}-away`); assert.equal(b.service.volume.status().state, "degraded-pack-absent");
  const open = path.join(`${b.pack}-away`, "open"); fs.truncateSync(path.join(open, fs.readdirSync(open)[0]!), 100);
  fs.renameSync(`${b.pack}-away`, b.pack);
  assert.match(b.service.volume.status().reason, /acknowledged block/);
  assert.equal(b.service.volume.status().state, "stopped");
});
bench("4135: safe eject seals, releases the lease, and only then reports volume-absent", (b) => {
  const c = b.start().client(); ok(b.put(c, block("a")));
  assert.equal(b.service.volume.dirtyBlocks(), 1);
  b.service.volume.safeEject();
  assert.equal(b.service.volume.dirtyBlocks(), 0);
  assert.equal(b.service.volume.status().state, "volume-absent");
  assert.match(fs.readFileSync(path.join(b.meta, "lease"), "utf8"), /"state":"released"/);
  failed(b.put(c, block("b")), "volume-absent");
  b.control.close(); b.start();
  assert.equal(b.service.volume.status().state, "ok");
  assert.deepEqual(b.service.get(c, cidOf(block("a"))), block("a"));
});
bench("4135: a grade C volume is not ejected as clean", (b) => {
  b.start(); b.service.volume.degrade("sync failed");
  assert.throws(() => b.service.volume.safeEject(), code("read-only"));
  assert.notEqual(b.service.volume.status().state, "volume-absent");
});
bench("4135: replacing a lost device refuses to forget unsent data, then refills from the network", (b) => {
  const c = b.start().client(); const a = block("a"); const d = block("d");
  ok(b.put(c, a)); ok(b.put(c, d));
  const oldLabel = fs.readFileSync(path.join(b.pack, "AWAI-DISK"), "utf8");
  fs.renameSync(b.pack, `${b.pack}-lost`); fs.mkdirSync(b.pack);
  assert.throws(() => b.service.volume.replacePackDevice(b.pack, new Set([cidOf(a)])), code("eviction-refused", /1 blocks exist only/));
  assert.deepEqual(fs.readdirSync(b.pack), []);
  assert.deepEqual(b.service.volume.replacePackDevice(b.pack, new Set([cidOf(a), cidOf(d)])).sort(), [cidOf(a), cidOf(d)].sort());
  assert.notEqual(fs.readFileSync(path.join(b.pack, "AWAI-DISK"), "utf8"), oldLabel);
  assert.equal(b.service.volume.status().state, "ok");
  ok(b.put(c, a)); assert.deepEqual(b.service.get(c, cidOf(a)), a);
  fs.rmSync(b.pack, { recursive: true }); fs.renameSync(`${b.pack}-lost`, b.pack);
  assert.equal(b.service.volume.status().state, "stopped", "the retired device is not accepted again");
});

// ---------------------------------------------------------------- AWAI-4136: high-water
bench("4136: this device refuses an older copy of a volume it has seen newer", (b) => {
  const c = b.start().client(); ok(b.put(c, block("a"))); b.stop();
  const old = path.join(b.root, "dd"); fs.cpSync(b.meta, old, { recursive: true });
  b.start(); ok(b.put(c, block("b"))); b.stop();
  fs.rmSync(b.meta, { recursive: true }); fs.cpSync(old, b.meta, { recursive: true });
  const before = tree(b.meta);
  b.start();
  assert.equal(b.service.volume.status().state, "stopped");
  assert.match(b.service.volume.status().reason, /^rollback: this device has already seen epoch 2/);
  failed(b.put(c, block("d")), "stopped");
  b.service.volume.close();
  assert.equal(tree(b.meta).replace(/^lock.*$/gm, ""), before.replace(/^lock.*$/gm, ""), "the medium is left as it was");
});
bench("4136: a clone with its own instance is not mistaken for a rollback", (b) => {
  b.start().stop().start().stop().start().stop();
  const id = Volume.identify(b.meta);
  const clone = new Bench();
  fs.rmSync(clone.meta, { recursive: true }); fs.rmSync(clone.pack, { recursive: true }); fs.mkdirSync(clone.meta); fs.mkdirSync(clone.pack);
  const made = Volume.create(clone.meta, clone.pack, "local-meta", id.lineage);
  assert.equal(made.lineage, id.lineage); assert.notEqual(made.instance, id.instance);
  const control = new ControlRecord(b.controlDir, fast);
  const v = Volume.open({ metaDir: clone.meta, packDir: clone.pack, hostId: "h", bootId: "b", leaseKey: control.secret("lease"), highWater: control, fsTypes: { meta: "apfs", pack: "apfs" } });
  assert.equal(v.status().state, "ok");
  v.close(); control.close(); clone.dispose();
});
bench("4136: another device cannot detect the same old copy, and the record says where the mark lives", (b) => {
  b.start().stop(); const old = path.join(b.root, "dd"); fs.cpSync(b.meta, old, { recursive: true });
  b.start().stop();
  const elsewhere = new ControlRecord(path.join(b.root, "other-device"), fast);
  const v = Volume.open({ metaDir: old, packDir: b.pack, hostId: "other", bootId: "b", leaseKey: b.start().control.secret("lease"), highWater: elsewhere, fsTypes: { meta: "apfs", pack: "apfs" } });
  assert.equal(v.status().state, "ok", "documented limit: not detectable");
  v.close(); elsewhere.close();
  assert.equal(b.control.dir, b.controlDir); assert.ok(b.control.read(Volume.identify(b.meta).lineage, Volume.identify(b.meta).instance)!.epoch >= 3);
  assert.throws(() => new ControlRecord(path.join(b.meta, "control"), { volumeDirs: [b.meta] }), code("internal-error", /must not be on a volume/));
});

// ---------------------------------------------------------------- AWAI-4127 / 4137: closure, repack, stage 1
const dirNode = (entries: Record<string, Cid>) => Buffer.from(JSON.stringify(entries));
function resolve(read: (cid: Cid) => Buffer, root: Cid, p: string): Cid {
  let at = root;
  for (const name of p.split("/")) { const next = (JSON.parse(read(at).toString()) as Record<string, Cid>)[name]; if (!next) throw new Error(`no entry ${name}`); at = next; }
  return at;
}
function album(b: Bench) {
  const c = b.start().client(); const photos = ["1", "2", "3"].map((n) => block(`photo${n}`, 5000));
  const sub = dirNode(Object.fromEntries(photos.map((p, i) => [`${i}.jpg`, cidOf(p)]))); const root = dirNode({ album: cidOf(sub) });
  for (const x of [...photos, sub, root]) ok(b.put(c, x));
  ok(b.closure(c, 1, [cidOf(sub), cidOf(root)], cidOf(root)));
  return { c, photos, sub, root };
}
bench("4137: listing and path resolution work without the USB device; the closure is not in cache/", (b) => {
  const { c, photos, sub, root } = album(b);
  assert.deepEqual(fs.readdirSync(path.join(b.meta, "closure")).sort(), [cidOf(sub), cidOf(root)].sort());
  assert.deepEqual(fs.readdirSync(path.join(b.meta, "cache")), []);
  fs.renameSync(b.pack, `${b.pack}-away`);
  assert.equal(resolve((x) => b.service.get(c, x), cidOf(root), "album/1.jpg"), cidOf(photos[1]!));
  assert.throws(() => b.service.get(c, cidOf(photos[1]!)), code("volume-absent"));
});
bench("4127: only cache/ content goes; directory nodes stay; a sealed or open block is not cut out", (b) => {
  const { c, photos, sub, root } = album(b);
  const [p0, p1, p2] = photos.map((p) => cidOf(p)) as [Cid, Cid, Cid];
  for (const p of photos) { b.now += 1000; b.service.volume.cacheFill(cidOf(p), p); }
  b.service.volume.cacheFill(cidOf(root), root); // even if a node was cached, it is not a target
  failed(b.service.evict(c, rid(), cidOf(root), "stage1"), "eviction-refused");
  failed(b.service.evict(c, rid(), cidOf(sub), "stage1"), "eviction-refused");
  ok(b.service.pin(c, rid(), p0, true));
  failed(b.service.evict(c, rid(), p0, "stage1"), "eviction-refused");
  b.now += 1000; b.service.get(c, p1); // recently used
  assert.deepEqual(b.service.trimCache(5000 + root.length + 5000), [p2], "least recently used and unpinned first");
  assert.equal(b.service.volume.isCached(p0), true);
  failed(b.service.evict(c, rid(), p2, "stage1"), "eviction-refused"); // now only in open/: a partial eviction
  assert.deepEqual(b.service.get(c, p2), photos[2]);
  assert.equal(resolve((x) => b.service.get(c, x), cidOf(root), "album/2.jpg"), p2);
});
bench("4127: a repack keeps every CID and survives a crash half way", (b) => {
  const { c, photos } = album(b);
  b.service.volume.repack();
  for (const p of photos) assert.deepEqual(b.service.get(c, cidOf(p)), p);
  assert.deepEqual(fs.readdirSync(path.join(b.pack, "open")), [], "old segments go once both root slots moved on");
  b.stop();
  let armed = false;
  b.start({ fault: (p) => { if (armed && p === "seal-before-wal") throw new Error("power off"); } });
  armed = true;
  const victim = cidOf(photos[0]!);
  assert.throws(() => b.service.evict(c, rid(), victim, "stage2", { policy: b.policy([victim]), grant: b.grant() }), /power off/);
  b.crash().start();
  for (const p of photos) assert.deepEqual(b.service.get(c, cidOf(p)), p);
});
bench("4127: a directory node that loses an entry is noticed (N4)", (b) => {
  const { c, root } = album(b); const file = path.join(b.meta, "closure", cidOf(root));
  fs.writeFileSync(file, dirNode({}));
  assert.throws(() => resolve((x) => b.service.get(c, x), cidOf(root), "album/1.jpg"), code("internal-error", /damaged/));
  const honest = dirNode({}); ok(b.put(c, honest));
  assert.throws(() => resolve((x) => b.service.get(c, x), cidOf(honest), "album/1.jpg"), /no entry album/);
});
bench("4127 / 4121: pins outside the membership and other clients' pins are refused and audited", (b) => {
  const { c, photos, root } = album(b); const other = b.client("yataverse"); const cid = cidOf(photos[0]!);
  failed(b.service.pin(c, rid(), cidOf(block("never stored")), true), "closure-unknown");
  failed(b.service.pin(other, rid(), cid, true), "closure-unknown");
  failed(b.service.pin(c, rid(), cidOf(root), true), "closure-conflict");
  assert.throws(() => b.service.get(other, cid), code("unauthorized"));
  failed(b.put(other, photos[0]!), "closure-conflict");
  b.control.addPin(other, cid); b.service.volume.cacheFill(cid, photos[0]!); // as if sharing existed
  failed(b.service.evict(c, rid(), cid, "stage1"), "unauthorized");
  assert.ok(b.control.audits().some((a) => a.op === "evict" && a.allowed === false && a.reason === "unauthorized"));
  assert.equal(b.control.auditIntact(), true);
});
bench("4120 / 4137: set-closure refuses stale, forged, mismatching and foreign sets and changes nothing", (b) => {
  const { c, photos, sub, root } = album(b); const nodes = [cidOf(sub), cidOf(root)]; const other = b.client("mail");
  const before = JSON.stringify([...b.service.volume.closures()]);
  failed(b.closure(c, 1, nodes, cidOf(root)), "closure-stale");
  failed(b.closure(c, 2, nodes, cidOf(root), { signature: "00".repeat(64) }), "closure-bad-signature");
  failed(b.closure(c, 2, nodes, cidOf(root), { mode: "chunked" }), "closure-bad-signature");
  failed(b.closure(c, 2, nodes, cidOf(photos[0]!)), "closure-digest-mismatch");
  failed(b.closure(other, 1, nodes, cidOf(root)), "closure-conflict");
  failed(b.closure(c, 2, [...nodes, cidOf(block("missing"))], cidOf(root)), "closure-unknown");
  assert.equal(JSON.stringify([...b.service.volume.closures()]), before);
});
bench("4137: a node that leaves the closure becomes content again, also across a crash", (b) => {
  const { c, photos, sub, root } = album(b); const next = dirNode({ first: cidOf(photos[0]!) }); ok(b.put(c, next)); b.stop();
  let armed = false; b.start({ fault: (p) => { if (armed && p === "wal-after-sync") throw new Error("power off"); } });
  armed = true; const id = rid();
  assert.throws(() => b.closure(c, 2, [cidOf(next)], cidOf(next), {}, id));
  b.crash().start();
  assert.equal(b.service.commitStatus(c, id).state, "committed");
  for (const old of [sub, root]) { assert.equal(b.control.owner(cidOf(old)), c); assert.deepEqual(b.service.get(c, cidOf(old)), old); }
  assert.equal(b.control.owner(cidOf(next)), undefined);
  assert.equal(b.service.volume.inClosure(cidOf(next)), true);
});

// ---------------------------------------------------------------- AWAI-4128 / 4140: stage 2, stage 3, grants
function sealed(b: Bench) { const s = album(b); b.service.volume.repack(); return { ...s, cids: s.photos.map((p) => cidOf(p)) }; }
bench("4128: every missing retention condition refuses the eviction and keeps the block", (b) => {
  const { c, cids, photos } = sealed(b); const cid = cids[0]!; const g = b.grant(); const good = b.policy([cid]);
  const lock = { versionId: "v1", mode: "COMPLIANCE", until: b.now + 30 * DAY };
  const archive = { role: "operator-archive", storeClass: 1, failureDomain: "a", lock } as const;
  const node = { role: "provider-node", storeClass: 2, failureDomain: "b", lock } as const;
  const refused: [string, ReturnType<Bench["policy"]> | undefined, RegExp][] = [
    ["no record", undefined, /unknown/], ["expired (N9)", b.policy([cid], { validUntil: b.now }), /unknown/],
    ["future", b.policy([cid], { observedAt: b.now + 5 * 60_000 + 1 }), /future/], ["no end date (N8)", b.policy([cid], { retentionUntil: 0 }), /not a promise/],
    ["not in the inventory", b.policy([cids[1]!]), /inventory/], ["store class 3 only (N10)", b.policy([cid], { copies: [archive, { ...node, storeClass: 3 }] }), /fewer independent/],
    ["lock by name", b.policy([cid], { copies: [archive, { ...node, lock: { ...lock, versionId: "" } }] }), /fewer/], ["governance mode", b.policy([cid], { copies: [archive, { ...node, lock: { ...lock, mode: "GOVERNANCE" } }] }), /fewer/],
    ["lock ends early", b.policy([cid], { copies: [archive, { ...node, lock: { ...lock, until: lock.until - 1 } }] }), /fewer/], ["one domain", b.policy([cid], { copies: [archive, { ...node, failureDomain: "a" }] }), /fewer/],
    ["forged", { ...good, record: { ...good.record, inventory: [cid, cids[1]!] } }, /signature/]];
  for (const [name, policy, why] of refused) {
    const r = b.service.evict(c, rid(), cid, "stage2", { grant: g, ...(policy ? { policy } : {}) });
    assert.equal(r.state, "failed", name); assert.match((r as { reason: string }).reason, why, name);
  }
  assert.deepEqual(b.control.grantUse(g), { count: 0, bytes: 0 });
  assert.deepEqual(b.service.get(c, cid), photos[0]);
  b.control.setSetting("verifier-key", ""); // the verifier is gone
  failed(b.service.evict(c, rid(), cid, "stage2", { grant: g, policy: good }), "eviction-refused");
});
bench("4128: with all conditions a sealed block leaves through a repack and can come back", (b) => {
  const { c, cids, photos } = sealed(b); const cid = cids[0]!; const before = fs.readdirSync(path.join(b.pack, "packs"));
  ok(b.service.evict(c, rid(), cid, "stage2", { grant: b.grant(), policy: b.policy([cid]) }));
  const after = fs.readdirSync(path.join(b.pack, "packs"));
  assert.equal(after.length, 1); assert.notDeepEqual(after, before);
  assert.throws(() => b.service.get(c, cid), code("internal-error", /fetch it/));
  assert.deepEqual(b.service.get(c, cids[1]!), photos[1]);
  assert.equal(b.control.used(c), 10_000);
  b.stop().start(); assert.deepEqual(b.service.get(c, cids[2]!), photos[2]);
  ok(b.put(c, photos[0]!)); assert.deepEqual(b.service.get(c, cid), photos[0]); assert.equal(b.control.used(c), 15_000);
});
bench("4140: eviction stops at N, at B, at revocation and at expiry; manual and unattended share one grant", (b) => {
  const { c, cids } = sealed(b); const policy = b.policy(cids); const [x, y, z] = cids as [Cid, Cid, Cid];
  const two = b.grant(2);
  ok(b.service.evict(c, rid(), x, "stage2", { grant: two, policy }));
  assert.deepEqual(b.service.evictUnattended(two, policy, [y, z]).evicted, [y], "one manual and one unattended use up N = 2");
  assert.deepEqual(b.control.grantUse(two), { count: 2, bytes: 10_000 });
  assert.match(b.service.evictUnattended(two, policy, [z]).stopped!, /used up/);
  for (const g of [b.grant(9, 4999), b.grant(9, 1e6, ["stage2"]), "none"]) assert.deepEqual(b.service.evictUnattended(g, policy, [z]).evicted, []);
  const revoked = b.grant(); b.control.revokeGrant(revoked);
  assert.deepEqual(b.service.evictUnattended(revoked, policy, [z]).evicted, []);
  const late = b.grant(9, 1e6, ["stage3"], b.now + 1000); b.now += 1000;
  assert.deepEqual(b.service.evictUnattended(late, b.policy(cids), [z]).evicted, []);
  assert.equal(b.service.volume.has(z), true);
  ok(b.service.pin(c, rid(), z, true));
  const fresh = b.grant();
  assert.deepEqual(b.service.evictUnattended(fresh, b.policy(cids), [z]), { evicted: [], stopped: null });
  assert.deepEqual(b.service.evictUnattended(fresh, undefined, [z]).evicted, []);
  ok(b.service.pin(c, rid(), z, false));
  assert.match(b.service.evictUnattended(fresh, undefined, [z]).stopped!, /unknown/);
  assert.deepEqual(b.service.evictUnattended(fresh, b.policy(cids), [z]).evicted, [z]);
  assert.ok(b.control.audits().some((a) => a.grant === fresh));
});

// ---------------------------------------------------------------- AWAI-4121 / 4139 and the volume itself
bench("4121: an operation that cannot be audited is not done; edits of the audit log are visible", (b) => {
  const c = b.start().client(); ok(b.put(c, block("a")));
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const raw = new DatabaseSync(path.join(b.controlDir, "control.db"));
  raw.exec("CREATE TRIGGER deny BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT, 'disk'); END");
  const before = tree(b.meta) + tree(b.pack);
  assert.throws(() => b.put(c, block("b")), code("internal-error", /audit/));
  assert.equal(tree(b.meta) + tree(b.pack), before);
  raw.exec("DROP TRIGGER deny"); assert.equal(b.control.auditIntact(), true);
  raw.exec("DELETE FROM audit WHERE seq=(SELECT max(seq) FROM audit)"); assert.equal(b.control.auditIntact(), false, "a cut tail");
  raw.close();
});
bench("4121: a read-only client changes nothing", (b) => {
  const c = b.start().client("viewer", 1000, "read-only");
  failed(b.put(c, block("a")), "read-only");
  assert.throws(() => b.put("f".repeat(32), block("a")), code("unauthorized"));
});
bench("4139: the exclusion is set, or its failure is recorded, per platform", (b) => {
  const seen: string[][] = [];
  const mac = excludeFromBackup(b.pack, "darwin", (_f, a) => { seen.push([...a]); return seen.length === 1 ? `[Included]    ${b.pack}` : `[Excluded]    ${b.pack}`; });
  assert.deepEqual(mac.failed, []); assert.deepEqual(seen.map((a) => a[0]), ["isexcluded", "addexclusion", "isexcluded"]);
  assert.match(excludeFromBackup(b.pack, "darwin", () => "[Included]").failed[0]!, /not reported as excluded/);
  assert.ok(fs.existsSync(path.join(b.pack, ".metadata_never_index")));
  excludeFromBackup(b.pack, "android"); assert.ok(fs.existsSync(path.join(b.pack, ".nomedia")));
  const refused = excludeFromBackup(b.pack, "win32", () => { throw new Error("access denied"); });
  assert.equal(refused.failed.length, 2); assert.equal(refused.unquiescedBackup, "inconsistent");
  assert.ok(b.start({}, { exclude: excludeFromBackup }).control.backup.applied.includes("CACHEDIR.TAG"));
});
bench("volume: damage inside the WAL stops, a torn tail does not, one damaged root slot is survived", (b) => {
  const c = b.start().client(); for (const t of ["a", "b", "d"]) ok(b.put(c, block(t)));
  const crashed = () => { b.crash(); return path.join(b.meta, "wal", fs.readdirSync(path.join(b.meta, "wal")).sort().at(-1)!); };
  const wal = crashed(); const good = fs.readFileSync(wal);
  fs.appendFileSync(wal, good.subarray(0, 50)); b.start();
  assert.equal(b.service.volume.status().state, "ok"); assert.deepEqual(b.service.get(c, cidOf(block("d"))), block("d"));
  ok(b.put(c, block("e"))); ok(b.put(c, block("f")));
  const again = crashed(); const bytes = fs.readFileSync(again); bytes[80]! ^= 1; fs.writeFileSync(again, bytes); b.start();
  assert.match(b.service.volume.status().reason, /^recovery: WAL frame \d+ is damaged but later groups exist/);
  assert.throws(() => b.service.volume.inspect(false), code("stopped")); assert.ok(b.service.volume.inspect(true).stop);
  bytes[80]! ^= 1; b.crash(); fs.writeFileSync(again, bytes);
  const slots = [0, 1].map((n) => path.join(b.meta, `root-${n}`)); const newest = slots.sort((x, y) => fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs)[0]!;
  fs.writeFileSync(newest, "torn"); b.start();
  assert.equal(b.service.volume.status().state, "ok", b.service.volume.status().reason);
  for (const t of ["a", "b", "d", "e", "f"]) assert.deepEqual(b.service.get(c, cidOf(block(t))), block(t));
});
bench("volume: a root of an unknown format stops the volume, also when its digests are right", (b) => {
  const c = b.start().client(); ok(b.put(c, block("a"))); b.stop();
  const slots = [0, 1].map((n) => path.join(b.meta, `root-${n}`)).filter((f) => fs.existsSync(f));
  const read = (f: string) => JSON.parse((JSON.parse(fs.readFileSync(f, "utf8")) as { body: string }).body) as { generation: number };
  let prev: string | undefined;
  for (const f of slots.sort((x, y) => read(x).generation - read(y).generation)) {
    const body = JSON.stringify({ ...read(f), format: "awai.disk.otehon-host.v9", ...(prev && { prev }) }); prev = sha256Hex(body);
    fs.writeFileSync(f, JSON.stringify({ body, digest: prev }));
  }
  const before = tree(b.pack); b.start();
  assert.match(b.service.volume.status().reason, /format this program does not know/);
  failed(b.put(c, block("b")), "stopped"); assert.throws(() => b.service.get(c, cidOf(block("a"))), code("stopped"));
  assert.equal(tree(b.pack), before);
});
bench("volume: a newer lease fences the old writer before its next commit", (b) => {
  const c = b.start().client(); ok(b.put(c, block("a")));
  const file = path.join(b.meta, "lease"); const { DatabaseSync } = process.getBuiltinModule("node:sqlite"); void DatabaseSync;
  const { mac: _mac, ...lease } = JSON.parse(fs.readFileSync(file, "utf8")) as { mac: string; epoch: number };
  const { createHmac } = process.getBuiltinModule("node:crypto"); const body = Object.fromEntries(Object.entries({ ...lease, epoch: lease.epoch + 1, host: "newer" }).sort());
  fs.writeFileSync(file, JSON.stringify({ ...body, mac: createHmac("sha256", b.control.secret("lease")).update(JSON.stringify(body)).digest("hex") }));
  failed(b.put(c, block("b")), "stopped");
  assert.match(b.service.volume.status().reason, /^fenced/);
});
bench("volume: a pack is a CARv2 file whose name is its digest", (b) => {
  sealed(b); const [name] = fs.readdirSync(path.join(b.pack, "packs")); const bytes = fs.readFileSync(path.join(b.pack, "packs", name!));
  assert.equal(name, `pack-${sha256Hex(bytes)}.car`); assert.equal(bytes.toString("hex", 0, 11), "0aa16776657273696f6e02");
  assert.equal(Number(bytes.readBigUInt64LE(27)) + Number(bytes.readBigUInt64LE(35)), bytes.length);
});
