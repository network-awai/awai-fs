import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MOUNT_V2_DESIGN_DECISION, classifyMountPathTier, decodeStableInode, encodeStableInode, evaluateMountAction, validateMountRid, validateMountTierPolicy, validateSymlinkTarget } from "./mount-policy.mts";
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
});

