export const MOUNT_RID_PATTERN = /^ri\.ontology\.awaifs\.[a-z][a-z0-9-]*\.[a-zA-Z0-9._-]+$/;
export const MOUNT_RID_MAX_LENGTH = 128;
export const MIN_FREE_APFS_GIB = 50;
export const SYMLINK_TARGET_MAX_BYTES = 1024;

export type MountActionApiName = "mount-worktree" | "fork-worktree-mount" | "snapshot-worktree-mount" | "unmount-worktree" | "reap-worktree-mount" | "attach-worktree" | "detach-worktree" | "stats";
export type DeltaFormat = "folder" | "disk";
export const DEFAULT_DELTA_FORMAT: DeltaFormat = "folder";

export interface MountPolicyInput {
  rid?: unknown; mountRid?: unknown; tierPolicyId?: unknown; transport?: unknown; mountPath?: unknown;
  keyRef?: unknown; keyFingerprint?: unknown; rawKeyBytes?: unknown; secretHex?: unknown; secretBase64?: unknown;
  freeApfsGib?: unknown; tierASyncReceipt?: unknown; cid?: unknown;
  unpushedCommits?: unknown; dirtyCount?: unknown; activeLeaseCount?: unknown; egressPermitted?: unknown; deltaFormat?: unknown;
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
  if (input.deltaFormat !== undefined && input.deltaFormat !== "folder" && input.deltaFormat !== "disk") reasons.push("invalid-delta-format");
  if (action === "attach-worktree") { if (!validateMountRid(input.tierPolicyId)) reasons.push("invalid-tier-policy-rid"); if (!["nfsv3", "fuse3", "virtio-fs"].includes(String(input.transport))) reasons.push("invalid-transport"); if (typeof input.mountPath !== "string" || input.mountPath.length === 0) reasons.push("invalid-mount-path"); }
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
export type MountTier = "tier-a" | "tier-b";
export interface MountTierPolicyInput {
  ephemeralGlobs?: unknown;
  durableGlobs?: unknown;
  allTierA?: unknown;
}
// Fail-closed defaults: only regenerable paths below are Tier B. Every source file,
// tracked symlink path, .git/refs/**, .git/objects/**, .git/HEAD and .git/config stay Tier A.
export const DEFAULT_TIER_B_GLOBS: readonly string[] = [
  ".git/index", ".git/index.lock", ".git/*.lock", "target/**", "dist/**", ".next/**",
  ".turbo/**", ".cache/**", "node_modules/.cache/**", "node_modules/.vite/**",
];
export const PROTECTED_TIER_A_PREFIXES: readonly string[] = [".git/refs/", ".git/objects/"];
export const PROTECTED_TIER_A_PATHS: readonly string[] = [".git/HEAD", ".git/config"];
function normalizeMountRelPath(relPath: unknown): string | null {
  if (typeof relPath !== "string") return null;
  if (relPath.includes(String.fromCharCode(0))) return null;
  let p = relPath.trim();
  while (p.startsWith("./")) p = p.slice(2);
  if (p.startsWith("/")) p = p.replace(/^\/+/, "");
  if (p.length === 0 || p.includes("\\")) return null;
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") return null;
    parts.push(seg);
  }
  if (parts.length === 0) return null;
  return parts.join("/");
}
function globMatches(path: string, glob: string): boolean {
  if (glob.endsWith("/**")) {
    const base = glob.slice(0, -3);
    return path === base || path.startsWith(base + "/");
  }
  if (glob.includes("*")) {
    const re = new RegExp("^" + glob.split("*").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*") + "$");
    return re.test(path);
  }
  return path === glob;
}
function isProtectedTierAPath(path: string): boolean {
  if (PROTECTED_TIER_A_PATHS.includes(path)) return true;
  if (path === ".git/config.lock" || path === ".git/HEAD.lock") return true;
  if (path.startsWith(".git/refs/") || path.startsWith(".git/objects/")) return true;
  return false;
}
function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string" && x.length > 0);
}
export function validateMountTierPolicy(policy?: MountTierPolicyInput | null): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const ephemeral = policy ? asStringArray(policy.ephemeralGlobs) : [];
  for (const g of ephemeral) {
    const norm = normalizeMountRelPath(g.replace(/\/\*\*$/, "")) ?? g;
    if (isProtectedTierAPath(norm) || globMatches(norm, ".git/objects/**") || globMatches(norm, ".git/refs/**")) reasons.push("protected-tier-a-as-tier-b");
    if (g === ".git/HEAD" || g === ".git/config" || g === ".git/objects/**" || g === ".git/refs/**" || g === "**" || g === "*" || g === "src/**") reasons.push("protected-tier-a-as-tier-b");
  }
  return { ok: reasons.length === 0, reasons };
}
export function classifyMountPathTier(relPath: unknown, policy?: MountTierPolicyInput | null): MountTier {
  if (policy?.allTierA === true) return "tier-a";
  const path = normalizeMountRelPath(relPath);
  if (path === null) return "tier-a";
  if (isProtectedTierAPath(path)) return "tier-a";
  if (path === ".git/index" || path === ".git/index.lock") return "tier-b";
  const ephemeral = policy ? asStringArray(policy.ephemeralGlobs) : [];
  const globs = ephemeral.length > 0 ? ephemeral : [...DEFAULT_TIER_B_GLOBS];
  // A custom policy that tries to demote protected paths is ignored for those paths (fail closed above).
  if (globs.some((g) => globMatches(path, g))) return "tier-b";
  return "tier-a";
}
export function encodeStableInode(layerId: number, seq: number): bigint {
  if (!Number.isInteger(layerId) || layerId < 0 || layerId > 4) throw new Error("invalid layerId");
  if (!Number.isInteger(seq) || seq < 1 || seq >= 2 ** 56) throw new Error("invalid inode sequence");
  return (BigInt(layerId) << 56n) | BigInt(seq);
}
export function decodeStableInode(ino: bigint): { layerId: number; seq: bigint } | null {
  if (ino === 0n || ino < 0n || ino >= (1n << 64n)) return null;
  if (ino === 1n) return { layerId: 0, seq: 1n };
  return { layerId: Number(ino >> 56n), seq: ino & ((1n << 56n) - 1n) };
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
export const MOUNT_V2_M35_DESIGN_DECISION = {
  decisionId: "awai-fs.mount-v2.m35-shared-hub", criteriaSetId: "design-default@2026-12-18.2",
  chosenOptionId: "opt:folder-delta-shared-hub-shared-slab", scoreTotal: 151, scoreMax: 160,
  requiresOwner: false, proposalOnly: true, grantsAuthority: false,
  options: [
    { id: "opt:folder-delta-shared-hub-shared-slab", scoreTotal: 151 },
    { id: "opt:separate-processes-shared-l1-only", scoreTotal: 122 },
    { id: "opt:folder-delta-only-no-shared-daemon", scoreTotal: 113 },
  ],
} as const;
