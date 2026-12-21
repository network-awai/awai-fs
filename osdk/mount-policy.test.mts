import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MOUNT_V2_DESIGN_DECISION, MOUNT_V2_M4_DESIGN_DECISION, classifyMountPathTier, decodeStableInode, encodeStableInode, evaluateMountAction, evaluateTransportProbe, evaluateVirtioFsGrant, evaluateVirtioFsRevoke, validateMountRid, validateMountTierPolicy, validateSymlinkTarget } from "./mount-policy.mts";
const mountRid = "ri.ontology.awaifs.worktree-mount.test-001";
const tierRid = "ri.ontology.awaifs.mount-tier-policy.default";
const layerRid = "ri.ontology.awaifs.mount-layer.l3-test-001";
const cid = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
describe("AWAI-4595 mount policy", () => {
  it("validates RID shape and separates CID identity", () => {
    assert.equal(validateMountRid(mountRid), true);
    assert.equal(validateMountRid(cid), false);
    assert.equal(validateMountRid("ri.ontology.awaifs.WorktreeMount.x"), false);
    assert.equal(validateMountRid("ri.ontology.awaifs.worktree-mount." + "x".repeat(120)), false);
  });
  it("mount-worktree requires key ref, fingerprint, transport, and free space", () => {
    const base = { rid: mountRid, tierPolicyId: tierRid, transport: "nfsv3", mountPath: "/tmp/mnt", keyRef: "keystore:awaifs-test", keyFingerprint: "sha256:abc123", freeApfsGib: 80 };
    assert.equal(evaluateMountAction("mount-worktree", base).ok, true);
    assert.ok(evaluateMountAction("mount-worktree", { ...base, freeApfsGib: 10 }).reasons.includes("insufficient-free-space"));
    assert.ok(evaluateMountAction("mount-worktree", { ...base, secretHex: "0123456789abcdef0123456789abcdef" }).reasons.includes("raw-secret-forbidden"));
  });
  it("snapshot requires a Tier A receipt and a CID", () => {
    assert.equal(evaluateMountAction("snapshot-worktree-mount", { rid: layerRid, mountRid, cid, tierASyncReceipt: "receipt:tier-a:1" }).ok, true);
    assert.ok(evaluateMountAction("snapshot-worktree-mount", { rid: layerRid, mountRid, cid }).reasons.includes("missing-tier-a-sync-receipt"));
  });
  it("reap fails closed unless all counters are zero", () => {
    const base = { rid: mountRid, mountPath: "/tmp/mnt", unpushedCommits: 0, dirtyCount: 0, activeLeaseCount: 0 };
    assert.equal(evaluateMountAction("reap-worktree-mount", base).ok, true);
    assert.equal(evaluateMountAction("reap-worktree-mount", { ...base, unpushedCommits: 1 }).ok, false);
    assert.equal(evaluateMountAction("reap-worktree-mount", { ...base, dirtyCount: 1 }).ok, false);
    assert.equal(evaluateMountAction("reap-worktree-mount", { ...base, activeLeaseCount: 1 }).ok, false);
  });
  it("records the Mount v2 design decision scores", () => {
    assert.equal(MOUNT_V2_DESIGN_DECISION.scoreTotal, 148);
    assert.equal(MOUNT_V2_DESIGN_DECISION.requiresOwner, false);
    assert.equal(MOUNT_V2_DESIGN_DECISION.proposalOnly, true);
    assert.equal(MOUNT_V2_DESIGN_DECISION.grantsAuthority, false);
    assert.deepEqual(MOUNT_V2_DESIGN_DECISION.options.map((o) => o.scoreTotal), [148, 119, 87, 73]);
  });
  it("classifies Tier B only for regenerable paths and fails closed", () => {
    assert.equal(classifyMountPathTier(".git/index"), "tier-b");
    assert.equal(classifyMountPathTier("./.git/index.lock"), "tier-b");
    assert.equal(classifyMountPathTier(".git/foo.lock"), "tier-b");
    assert.equal(classifyMountPathTier("target/debug/build"), "tier-b");
    assert.equal(classifyMountPathTier("node_modules/.cache/x"), "tier-b");
    assert.equal(classifyMountPathTier("src/main.ts"), "tier-a");
    assert.equal(classifyMountPathTier(".git/HEAD"), "tier-a");
    assert.equal(classifyMountPathTier(".git/config"), "tier-a");
    assert.equal(classifyMountPathTier(".git/refs/heads/main"), "tier-a");
    assert.equal(classifyMountPathTier(".git/objects/ab/cdef"), "tier-a");
    assert.equal(classifyMountPathTier("../etc/passwd"), "tier-a");
    assert.equal(classifyMountPathTier("a/../../b"), "tier-a");
    assert.equal(classifyMountPathTier("a" + String.fromCharCode(0) + "b"), "tier-a");
    assert.equal(classifyMountPathTier("."), "tier-a");
    assert.equal(classifyMountPathTier(".git/index", { allTierA: true }), "tier-a");
  });
  it("rejects custom policies demoting protected Tier A paths", () => {
    assert.equal(validateMountTierPolicy({ ephemeralGlobs: [".git/refs/**"] }).ok, false);
    assert.equal(validateMountTierPolicy({ ephemeralGlobs: [".git/objects/**"] }).ok, false);
    assert.equal(validateMountTierPolicy({ ephemeralGlobs: [".git/HEAD"] }).ok, false);
    assert.equal(validateMountTierPolicy({ ephemeralGlobs: ["src/**"] }).ok, false);
    assert.equal(validateMountTierPolicy({ ephemeralGlobs: ["target/**"] }).ok, true);
    assert.equal(classifyMountPathTier(".git/refs/heads/main", { ephemeralGlobs: [".git/refs/**"] }), "tier-a");
  });
  it("encodes stable 64-bit inodes with layer in top byte", () => {
    assert.equal(encodeStableInode(3, 42), (3n << 56n) | 42n);
    assert.equal(encodeStableInode(4, 7), (4n << 56n) | 7n);
    assert.deepEqual(decodeStableInode(encodeStableInode(3, 42)), { layerId: 3, seq: 42n });
    assert.equal(decodeStableInode(0n), null);
    assert.throws(() => encodeStableInode(5, 1));
    assert.throws(() => encodeStableInode(3, 0));
  });
  it("validates symlink targets", () => {
    assert.equal(validateSymlinkTarget("../.pnpm/store"), true);
    assert.equal(validateSymlinkTarget(""), false);
    assert.equal(validateSymlinkTarget("x".repeat(1025)), false);
    assert.equal(validateSymlinkTarget("a" + String.fromCharCode(0) + "b"), false);
  });
  it("M4 records the adopted design decision at 149/160", () => {
    assert.equal(MOUNT_V2_M4_DESIGN_DECISION.scoreTotal, 149);
    assert.equal(MOUNT_V2_M4_DESIGN_DECISION.requiresOwner, false);
    assert.deepEqual(MOUNT_V2_M4_DESIGN_DECISION.options.map((o) => o.scoreTotal), [149, 109, 91]);
  });
  it("M4 virtio-fs grant is fail-closed by default (mounts [])", () => {
    const ok = { rid: "ri.ontology.awaifs.virtiofs-grant.g1", mountRid, org: "network-awai", repoId: "network-awai/awai-fs", transport: "virtio-fs", mountPath: "/tmp/wt1-mnt", mode: "ro", ttlSeconds: 600, allowOutsideSymlink: false, verifiedWorktree: true, egressPermitted: false };
    assert.equal(evaluateVirtioFsGrant(ok).ok, true);
    assert.ok(evaluateVirtioFsGrant({ ...ok, ttlSeconds: 3601 }).reasons.includes("ttl-exceeds-max"));
    assert.ok(evaluateVirtioFsGrant({ ...ok, ttlSeconds: undefined }).reasons.includes("missing-ttl"));
    assert.ok(evaluateVirtioFsGrant({ ...ok, allowOutsideSymlink: true }).reasons.includes("allow-outside-symlink-forbidden"));
    assert.ok(evaluateVirtioFsGrant({ ...ok, org: "mithril-lang", repoId: "mithril-lang/x" }).reasons.includes("non-owned-org"));
    assert.ok(evaluateVirtioFsGrant({ ...ok, repoId: "kotoba-lang/hikari-baito-ludo" }).reasons.includes("excluded-repo"));
    assert.ok(evaluateVirtioFsGrant({ ...ok, mountPath: "/etc" }).reasons.includes("sensitive-path"));
    assert.ok(evaluateVirtioFsGrant({ ...ok, mountPath: "/home/gad/.ssh" }).reasons.includes("sensitive-path"));
    assert.ok(evaluateVirtioFsGrant({ ...ok, verifiedWorktree: false }).reasons.includes("unverified-worktree"));
    assert.ok(evaluateVirtioFsGrant({ ...ok, secretHex: "0123456789abcdef0123456789abcdef" }).reasons.includes("raw-secret-forbidden"));
    assert.ok(evaluateVirtioFsGrant({ ...ok, expiresAt: "2000-01-01T00:00:00.000Z" }).reasons.includes("grant-expired"));
    assert.equal(evaluateVirtioFsGrant({ rid: "", mountPath: "/tmp/wt1" }).ok, false);
    assert.equal(evaluateVirtioFsRevoke({ rid: "ri.ontology.awaifs.virtiofs-grant.g1", activeGrant: true }).ok, true);
    assert.equal(evaluateVirtioFsRevoke({ rid: "bad" }).ok, false);
  });
  it("M4 transport probe reports passthrough honestly", () => {
    const old = evaluateTransportProbe({ kernelRelease: "6.8.0-31-generic", devFuse: true, fusermount3: true });
    assert.equal(old.kernelAtLeast69, false);
    assert.match(old.passthroughReason, /below 6\.9/);
    const newk = evaluateTransportProbe({ kernelRelease: "7.0.0-38-generic", devFuse: true, fusermount3: true, virtiofsd: false });
    assert.equal(newk.kernelAtLeast69, true);
    assert.equal(newk.passthroughVerdict, "rootless-cap gated");
    assert.match(newk.passthroughReason, /7\.0\.0-38-generic/);
    assert.equal(newk.virtiofsd, false);
    const none = evaluateTransportProbe({});
    assert.equal(none.passthroughVerdict, "NOT SHOWN");
  });
});

