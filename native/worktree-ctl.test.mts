import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { executeWorktreeCtl, parseWorktreeCtlArgs } from "./worktree-ctl.mts";

const rid = "ri.ontology.awaifs.worktree-mount.test-001";
const tier = "ri.ontology.awaifs.mount-tier-policy.default";

describe("AWAI-4595 M3 worktree-ctl", () => {
  it("parses fork arguments", () => {
    const o = parseWorktreeCtlArgs(["fork-worktree-mount", "--validate-only", "--rid", rid]);
    assert.equal(o.action, "fork-worktree-mount");
    assert.equal(o.validateOnly, true);
    assert.equal(o.execute, false);
  });
  it("VALIDATE_ONLY fork never executes format", () => {
    const o = parseWorktreeCtlArgs(["fork-worktree-mount", "--validate-only", "--rid", rid, "--tier-policy-id", tier, "--transport", "nfsv3", "--mount-path", "/tmp/mnt", "--key-ref", "keystore:test", "--key-fingerprint", "sha256:abc", "--free-apfs-gib", "80", "--delta-drive", "/nonexistent-awai4595/delta", "--awaifs-bin", "/nonexistent/awaifs", "--key-path", "/nonexistent/key"]);
    const r = executeWorktreeCtl(o);
    assert.equal(r.ok, true);
    assert.equal(r.executed, false);
    assert.equal(r.phase, "VALIDATE_ONLY");
  });
  it("reap fails closed for each nonzero counter", () => {
    for (const extra of [["--unpushed-commits", "1"], ["--dirty-count", "2"], ["--active-lease-count", "1"]]) {
      const o = parseWorktreeCtlArgs(["reap-worktree-mount", "--validate-only", "--rid", rid, "--mount-path", "/tmp/mnt", "--unpushed-commits", "0", "--dirty-count", "0", "--active-lease-count", "0", ...extra]);
      assert.equal(executeWorktreeCtl(o).ok, false);
    }
    const ok = parseWorktreeCtlArgs(["reap-worktree-mount", "--validate-only", "--rid", rid, "--mount-path", "/tmp/mnt", "--unpushed-commits", "0", "--dirty-count", "0", "--active-lease-count", "0"]);
    assert.equal(executeWorktreeCtl(ok).ok, true);
  });
  it("rejects raw secret fields through policy", () => {
    const o = parseWorktreeCtlArgs(["mount-worktree", "--validate-only", "--rid", rid, "--tier-policy-id", tier, "--transport", "nfsv3", "--mount-path", "/tmp/mnt", "--key-ref", "0123456789abcdef0123456789abcdef0123", "--key-fingerprint", "sha256:abc", "--free-apfs-gib", "80"]);
    assert.equal(executeWorktreeCtl(o).ok, false);
  });
});
