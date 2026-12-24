// The Rust host (rust/) and this reference must open each other's volumes, and the CLJC graph
// reader must read what the Rust app store sealed. AWAI_PARITY_BIN is the built example `parity`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { cidOf, matchesCid, requestBind, sha256Hex } from "./canon.mts";
import { Volume } from "./volume.mts";

const bin = process.env.AWAI_PARITY_BIN;
interface Written { client: string; root: string; epoch: number; closure: string[]; members: string[]; graphSecret: string }

test("the Rust host and the reference read each other's volumes", { skip: bin ? false : "AWAI_PARITY_BIN is not set" }, () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "parity-"));
  try {
    const rust = (mode: string) => execFileSync(bin!, [mode, root], { encoding: "utf8" });
    const w = JSON.parse(rust("write")) as Written;
    const [metaDir, packDir] = [path.join(root, "host/meta"), path.join(root, "host/pack")];
    // The same host in another language: it takes over the lease with the same key.
    const control = new DatabaseSync(path.join(root, "host/control/control.db"), { readOnly: true });
    const secret = (name: string) => control.prepare("SELECT value FROM secret WHERE name=?").get(name)!.value as Uint8Array;
    const [leaseKey, hostId] = [secret("lease"), sha256Hex(secret("host-id")).slice(0, 32)];
    control.close();
    assert.equal(JSON.parse(fs.readFileSync(path.join(metaDir, "lease"), "utf8")).state, "held");
    const volume = Volume.open({
      metaDir, packDir, hostId, bootId: "b", leaseKey,
      highWater: { read: () => undefined, raise: () => {} }, fsTypes: { meta: "ext4", pack: "ext4" },
    });
    assert.equal(volume.status().state, "ok", volume.status().reason);
    assert.equal(volume.closures().get(w.client)?.root, w.root);
    assert.equal(volume.closures().get(w.client)?.epoch, w.epoch);
    assert.deepEqual([...volume.closureCids(w.client)].sort(), w.closure);
    assert.ok(w.members.length > 9 && w.closure.length === 4);
    for (const cid of [...w.closure, ...w.members]) assert.ok(matchesCid(cid, volume.read(cid)));

    // The reference goes on writing: a block, a pack, and one group that stays in the WAL.
    const more = [Buffer.from("one"), Buffer.from("two")];
    volume.put(cidOf(more[0]!), more[0]!, requestBind("x", "01".repeat(16)));
    volume.repack();
    volume.put(cidOf(more[1]!), more[1]!, requestBind("x", "02".repeat(16)));
    volume.close();
    const text = `7${Array.from({ length: 400_000 }, (_, n) => `${n}あ`).join("")}`;
    assert.equal(Number(rust("read")), Buffer.byteLength(text));

    const nbb = path.join(import.meta.dirname, "../node_modules/.bin/nbb");
    const read = JSON.parse(execFileSync(nbb, ["-cp", "src:test", "test/graph-rust.cljs", root, w.graphSecret], { cwd: path.join(import.meta.dirname, ".."), encoding: "utf8" }));
    assert.deepEqual(read, { sequence: 7, files: ["memo/journal.json"], size: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex") });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
