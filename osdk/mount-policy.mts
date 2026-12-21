export const MOUNT_RID_PATTERN = /^ri\.ontology\.awaifs\.[a-z][a-z0-9-]*\.[a-zA-Z0-9._-]+$/;
export const MOUNT_RID_MAX_LENGTH = 128;
export const MIN_FREE_APFS_GIB = 50;
export const SYMLINK_TARGET_MAX_BYTES = 1024;

export type MountActionApiName = "mount-worktree" | "fork-worktree-mount" | "snapshot-worktree-mount" | "unmount-worktree" | "reap-worktree-mount";

export interface MountPolicyInput {
  rid?: unknown; mountRid?: unknown; tierPolicyId?: unknown; transport?: unknown; mountPath?: unknown;
  keyRef?: unknown; keyFingerprint?: unknown; rawKeyBytes?: unknown; secretHex?: unknown; secretBase64?: unknown;
  freeApfsGib?: unknown; tierASyncReceipt?: unknown; cid?: unknown;
  unpushedCommits?: unknown; dirtyCount?: unknown; activeLeaseCount?: unknown; egressPermitted?: unknown;
}
export interface MountPolicyResult { ok: boolean; action: MountActionApiName; reasons: string[]; }

const SECRET_VALUE_PATTERNS = [/^[0-9a-fA-F]{32,}$/, /^[A-Za-z0-9+/=_-]{32,}$/, /-----BEGIN.*PRIVATE KEY-----/];
function isRecord(v: unknown): v is Record<string, unknown> { return typeof v === "object" && v !== null; }
export function validateMountRid(rid: unknown): boolean {
  if (typeof rid !== "string") return false;
  if (rid.length > MOUNT_RID_MAX_LENGTH) return false;
  if (rid.startsWith("bafy")) return false;
  return MOUNT_RID_PATTERN.test(rid);
}
export function validateSymlinkTarget(target: unknown): boolean {
  if (typeof target !== "string") return false;
  if (target.length === 0) return false;
  if (target.includes("\0")) return false;
  return Buffer.byteLength(target, "utf8") <= SYMLINK_TARGET_MAX_BYTES;
}
function hasRawSecret(input: MountPolicyInput): boolean {
  for (const field of ["rawKeyBytes", "secretHex", "secretBase64"] as const) {
    const value = input[field];
    if (value === undefined || value === null || value === "") continue;
    return true;
  }
  const keyRef = input.keyRef;
  if (typeof keyRef === "string" && SECRET_VALUE_PATTERNS.some((p) => p.test(keyRef))) return true;
  return false;
}
function baseReasons(action: MountActionApiName, input: MountPolicyInput): string[] {
  const reasons: string[] = [];
  if (input.egressPermitted === true) reasons.push("egress-permitted");
  if (!validateMountRid(input.rid)) reasons.push("invalid-rid");
  if (hasRawSecret(input)) reasons.push("raw-secret-forbidden");
  if (action === "snapshot-worktree-mount") {
    if (!validateMountRid(input.mountRid)) reasons.push("invalid-mount-rid");
    if (typeof input.cid !== "string" || !input.cid.startsWith("bafy")) reasons.push("invalid-cid");
  }
  return reasons;
}
export function evaluateMountAction(action: MountActionApiName, input: MountPolicyInput): MountPolicyResult {
  if (!isRecord(input)) return { ok: false, action, reasons: ["invalid-input"] };
  const reasons = baseReasons(action, input);
  if (action === "mount-worktree" || action === "fork-worktree-mount") {
    if (!validateMountRid(input.tierPolicyId)) reasons.push("invalid-tier-policy-rid");
    if (!["nfsv3", "fuse3", "virtio-fs"].includes(String(input.transport))) reasons.push("invalid-transport");
    if (typeof input.mountPath !== "string" || input.mountPath.length === 0) reasons.push("invalid-mount-path");
    if (typeof input.keyRef !== "string" || input.keyRef.length === 0) reasons.push("missing-key-ref");
    if (typeof input.keyFingerprint !== "string" || input.keyFingerprint.length === 0) reasons.push("missing-key-fingerprint");
    if (typeof input.freeApfsGib !== "number" || input.freeApfsGib < MIN_FREE_APFS_GIB) reasons.push("insufficient-free-space");
  }
  if (action === "snapshot-worktree-mount" && (typeof input.tierASyncReceipt !== "string" || input.tierASyncReceipt.length === 0)) reasons.push("missing-tier-a-sync-receipt");
  if (action === "unmount-worktree") {
    if (typeof input.mountPath !== "string" || input.mountPath.length === 0) reasons.push("invalid-mount-path");
    if (input.dirtyCount !== 0 || input.activeLeaseCount !== 0) reasons.push("mount-busy");
  }
  if (action === "reap-worktree-mount") {
    if (typeof input.mountPath !== "string" || input.mountPath.length === 0) reasons.push("invalid-mount-path");
    if (input.unpushedCommits !== 0) reasons.push("unpushed-commits");
    if (input.dirtyCount !== 0) reasons.push("dirty-count");
    if (input.activeLeaseCount !== 0) reasons.push("active-leases");
  }
  return { ok: reasons.length === 0, action, reasons };
}
export const MOUNT_V2_DESIGN_DECISION = {
  decisionId: "awai-fs.mount-v2.architecture", criteriaSetId: "design-default@2026-12-18.2",
  chosenOptionId: "opt:layered-cow-dual-transport-nfsv3-fuse3-virtiofs", scoreTotal: 148, scoreMax: 160,
  requiresOwner: false, requiresOwnerForAppleSigningFskitRealDisk: true, proposalOnly: true, grantsAuthority: false,
  options: [
    { id: "opt:layered-cow-dual-transport-nfsv3-fuse3-virtiofs", scoreTotal: 148 },
    { id: "opt:single-drive-nfsv3-patch-only", scoreTotal: 119 },
    { id: "opt:macos-fskit-or-fileprovider-first", scoreTotal: 87 },
    { id: "opt:macfuse-kext-universal-fuse", scoreTotal: 73 },
  ],
} as const;
