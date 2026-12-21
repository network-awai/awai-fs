import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { executeVirtioFsCtl, parseVirtioFsCtlArgs, probeTransport } from "./virtiofs-ctl.mts";

const rid = "ri.ontology.awaifs.virtiofs-grant.test-001";
const mountRid = "ri.ontology.awaifs.worktree-mount.test-001";
function tmp(): string { return fs.mkdtempSync(path.join(os.tmpdir(), "awaifs-virtio-test-")); }
describe("AWAI-4595 M4 virtiofs-ctl", () => {
  it("parses grant flags", () => {
    const o = parseVirtioFsCtlArgs(["grant", "--execute", "--rid", rid, "--mount-rid", mountRid, "--org", "network-awai", "--repo-id", "network-awai/awai-fs", "--mount-path", "/tmp/wt", "--socket", "/tmp/s.sock", "--mode", "ro", "--ttl-seconds", "600", "--verified-worktree"]);
    assert.equal(o.action, "grant");
    assert.equal(o.mode, "ro");
    assert.equal(o.ttlSeconds, 600);
    assert.equal(o.verifiedWorktree, true);
  });
  it("probe is honest about passthrough on old and new kernels", () => {
    const old = probeTransport({ unameRelease: "6.8.0-31-generic", exists: () => true, which: () => "/usr/bin/x", shmFreeGib: 40 });
    assert.equal(old.kernelAtLeast69, false);
    assert.match(old.passthroughReason, /below 6\.9/);
    const nw = probeTransport({ unameRelease: "6.9.0", exists: () => true, which: (n) => n === "virtiofsd" ? null : "/usr/bin/x", shmFreeGib: 31 });
    assert.equal(nw.kernelAtLeast69, true);
    assert.equal(nw.passthroughVerdict, "rootless-cap gated");
    assert.equal(nw.virtiofsd, false);
  });
  it("VALIDATE_ONLY grant never starts virtiofsd", async () => {
    const d = tmp();
    const r = await executeVirtioFsCtl({ action: "grant", validateOnly: true, execute: false, rid, mountRid, org: "network-awai", repoId: "network-awai/awai-fs", transport: "virtio-fs", mountPath: path.join(d, "mnt"), socketPath: path.join(d, "v.sock"), mode: "ro", ttlSeconds: 600, verifiedWorktree: true });
    assert.equal(r.ok, true);
    assert.equal((r as { executed: boolean }).executed, false);
    assert.equal(fs.existsSync(path.join(d, "v.sock")), false);
    fs.rmSync(d, { recursive: true, force: true });
  });
  it("grant fails closed without verified worktree, ttl, or owned org", async () => {
    const d = tmp();
    const base = { action: "grant" as const, validateOnly: true, execute: false, rid, mountRid, org: "network-awai", repoId: "network-awai/awai-fs", transport: "virtio-fs", mountPath: path.join(d, "mnt"), socketPath: path.join(d, "v.sock"), mode: "ro" as const, ttlSeconds: 600, verifiedWorktree: true };
    const noVerify = await executeVirtioFsCtl({ ...base, verifiedWorktree: false }) as { reasons: string[] };
    assert.ok(noVerify.reasons.includes("unverified-worktree"));
    const badOrg = await executeVirtioFsCtl({ ...base, org: "mithril-lang", repoId: "mithril-lang/x" }) as { reasons: string[] };
    assert.ok(badOrg.reasons.includes("non-owned-org"));
    const badTtl = await executeVirtioFsCtl({ ...base, ttlSeconds: 7200 }) as { reasons: string[] };
    assert.ok(badTtl.reasons.includes("ttl-exceeds-max"));
    const badPath = await executeVirtioFsCtl({ ...base, mountPath: "/etc" }) as { reasons: string[] };
    assert.ok(badPath.reasons.includes("sensitive-path"));
    fs.rmSync(d, { recursive: true, force: true });
  });
  it("execute with a stub virtiofsd creates and revokes cleanly", async () => {
    const d = tmp();
    const work = path.join(d, "wt"); fs.mkdirSync(work, { recursive: true });
    const sock = path.join(d, "v.sock");
    const stub = path.join(d, "virtiofsd-stub.mts");
    fs.writeFileSync(stub, "// stub serves a vhost-user socket for controller lifecycle tests\nimport net from 'node:net'; import fs from 'node:fs'; const a = process.argv.slice(2); const sp = a.find(x => x.startsWith('--socket-path='))!.slice(14); try { fs.unlinkSync(sp); } catch {} const s = net.createServer(() => {}); s.listen(sp); setInterval(() => {}, 1000);\n", { mode: 0o755 });
    const stateFile = path.join(d, "state.json");
    const g = await executeVirtioFsCtl({ action: "grant", validateOnly: false, execute: true, rid, mountRid, org: "network-awai", repoId: "network-awai/awai-fs", transport: "virtio-fs", mountPath: work, hostPath: work, socketPath: sock, mode: "ro", ttlSeconds: 600, verifiedWorktree: true, virtiofsdBin: process.execPath + ' ' + stub, stateFile, tag: "test-tag" });
    const gr = g as { ok: boolean; reasons: string[]; executed?: boolean };
    assert.equal(gr.ok, true, JSON.stringify(gr));
    assert.equal(gr.executed, true);
    assert.equal(fs.existsSync(sock), true);
    const rev = await executeVirtioFsCtl({ action: "revoke", validateOnly: false, execute: true, rid, stateFile, socketPath: sock });
    assert.equal((rev as { mountsRestoredEmpty?: boolean }).mountsRestoredEmpty, true);
    assert.equal(fs.existsSync(stateFile), false);
    assert.equal(fs.existsSync(sock), false);
    fs.rmSync(d, { recursive: true, force: true });
  });
});
