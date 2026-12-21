import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FilterSlab, serializeSlab, deserializeSlab, loadSlabFileOrRebuild, saveSlabFileAtomic, SlabDigestError } from "./filter-slab.mts";
import { parseHubArgs, hubRequest, MountHub } from "./mount-hub.mts";
import { parseWorktreeCtlArgs } from "./worktree-ctl.mts";

describe("AWAI-4595 M3.5 shared hub and slab cache", () => {
  it("serializes and restores a slab deterministically", () => {
    const slab = new FilterSlab();
    slab.intern(Buffer.from("alpha-shared-content"));
    slab.intern(Buffer.from("beta-shared-content"));
    slab.intern(Buffer.from("alpha-shared-content"));
    const bytes = serializeSlab(slab);
    const restored = deserializeSlab(bytes);
    assert.equal(restored.stats().uniqueFilters, 2);
    assert.equal(restored.stats().dedupHits, 1);
    assert.equal(restored.stats().slabBytes, slab.stats().slabBytes);
    const again = serializeSlab(restored);
    assert.deepEqual([...again], [...bytes]);
  });

  it("rejects a tampered slab digest fail-closed and rebuilds empty", () => {
    const slab = new FilterSlab();
    slab.intern(Buffer.from("tamper-me-content"));
    const bytes = Buffer.from(serializeSlab(slab));
    const headerEnd = bytes.indexOf(10, bytes.indexOf(10) + 1) + 1;
    const payloadStart = bytes.indexOf(10, headerEnd) + 1;
    const payloadStart2 = bytes.indexOf(10, payloadStart) + 1;
    bytes[payloadStart2] = bytes[payloadStart2]! ^ 1;
    assert.throws(() => deserializeSlab(bytes), SlabDigestError);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awai-slab-tamper-"));
    const file = path.join(dir, "shared.slab");
    try {
      saveSlabFileAtomic(file, slab);
      const raw = fs.readFileSync(file);
      raw[raw.length - 1] = raw[raw.length - 1]! ^ 1;
      fs.writeFileSync(file, raw);
      const loaded = loadSlabFileOrRebuild(file);
      assert.equal(loaded.status, "rebuilt");
      assert.equal(loaded.slab.stats().uniqueFilters, 0);
      assert.ok(loaded.error && loaded.error.includes("mismatch"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses hub args and ctl hub actions", () => {
    const opts = parseHubArgs(["/bin/awaifs", "/tmp/key", "--base-drive", "/tmp/base", "--base-key", "/tmp/key", "--slab-file", "/tmp/shared.slab", "--hub-socket", "/tmp/hub.sock", "--hub-root", "/tmp/hubroot"]);
    assert.equal(opts.baseDrive, "/tmp/base");
    assert.equal(opts.controlSocket, "/tmp/hub.sock");
    const ctl = parseWorktreeCtlArgs(["attach-worktree", "--execute", "--hub-socket", "/tmp/hub.sock", "--mount-path", "/tmp/mnt", "--delta-drive", "/tmp/delta", "--delta-format", "folder"]);
    assert.equal(ctl.action, "attach-worktree");
    assert.equal(ctl.hubSocket, "/tmp/hub.sock");
    assert.equal(ctl.deltaFormat, "folder");
    const stats = parseWorktreeCtlArgs(["stats", "--hub-socket", "/tmp/hub.sock"]);
    assert.equal(stats.action, "stats");
  });

  it("folder delta fork allocates no fixed disk image", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awai-delta-folder-"));
    try {
      const { executeWorktreeCtl } = await import("./worktree-ctl.mts");
      const delta = path.join(dir, "delta");
      const o = parseWorktreeCtlArgs(["fork-worktree-mount", "--execute", "--rid", "ri.ontology.awaifs.worktree-mount.folder-test", "--tier-policy-id", "ri.ontology.awaifs.mount-tier-policy.default", "--transport", "nfsv3", "--mount-path", path.join(dir, "mnt"), "--key-ref", "keystore:test", "--key-fingerprint", "sha256:test", "--free-apfs-gib", "80", "--delta-drive", delta, "--scratch-dir", path.join(dir, "scratch"), "--awaifs-bin", "/bin/true", "--key-path", "/tmp/key"]);
      assert.equal(o.deltaFormat, undefined);
      const r = executeWorktreeCtl(o);
      assert.equal(r.ok, true);
      assert.equal(r.deltaFormat, "folder");
      const st = fs.lstatSync(delta);
      assert.equal(st.isDirectory(), true);
      let total = 0;
      const walk = (d: string) => { for (const e of fs.readdirSync(d)) { const f = path.join(d, e); if (fs.lstatSync(f).isDirectory()) walk(f); else total += fs.lstatSync(f).size; } };
      walk(delta);
      assert.equal(total, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hubRequest resolves on a newline reply without half-close", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awai-hub-req-"));
    try {
      const hub = new MountHub({
        awaifsBin: "/bin/true",
        keyPath: "/tmp/key",
        baseDrive: "/nonexistent-base",
        baseKey: "/tmp/key",
        slabFile: path.join(dir, "shared.slab"),
        controlSocket: path.join(dir, "hub.sock"),
        hubRoot: dir,
        cacheMib: 128,
      });
      await hub.startControlSocket();
      try {
        const reply = await hubRequest(hub.opts.controlSocket, { action: "stats" }, 5000);
        assert.equal(reply.ok, true);
        const stats = reply.stats as Record<string, unknown>;
        assert.equal(stats.sharedSlabInstances, 1);
        assert.equal(stats.mountedWorktrees, 0);
      } finally {
        await hub.stop();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
