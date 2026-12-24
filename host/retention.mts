// Stage 2 eviction evidence (scalable-sync-design.md §4.8, AWAI-4128). The host only checks what the
// verifier signed; it never decides by itself that a remote copy exists.
import { canonical, HostError, verifyEd25519, type Cid, type Json } from "./canon.mts";

const MAX_FUTURE_SKEW = 5 * 60_000;

export interface RetainedCopy {
  readonly role: "operator-archive" | "provider-node";
  readonly storeClass: 1 | 2 | 3;
  readonly failureDomain: string;
  readonly lock: { readonly versionId: string; readonly mode: string; readonly until: number } | null;
}
/** What the verifier signs: `policy-satisfied` for a set of blocks under one lease. */
export interface PolicyRecord {
  readonly kind: "policy-satisfied";
  readonly observedAt: number;
  readonly validUntil: number;
  readonly retentionUntil: number;
  readonly inventory: readonly Cid[];
  readonly copies: readonly RetainedCopy[];
}
export interface SignedPolicy { readonly record: PolicyRecord; readonly signature: string }

/** R2: an operator archive and a provider node. R3: three independent provider domains. Store class 3 never counts. */
export function retentionGrade(copies: readonly RetainedCopy[]): "R0" | "R2" | "R3" {
  const counted = copies.filter((c) => c.storeClass !== 3);
  const providers = new Set(counted.filter((c) => c.role === "provider-node").map((c) => c.failureDomain));
  if (providers.size >= 3) return "R3";
  return providers.size >= 1 && counted.some((c) => c.role === "operator-archive" && !providers.has(c.failureDomain)) ? "R2" : "R0";
}

/** Throws `eviction-refused` unless every Stage 2 condition holds for `cid` now. */
export function assertPolicySatisfied(cid: Cid, signed: SignedPolicy | undefined, verifierKey: string | undefined, now: number): void {
  const refuse = (why: string): never => { throw new HostError("eviction-refused", why); };
  if (!verifierKey) refuse("no verifier is pinned, so the retention state is unknown");
  if (!signed) refuse("no verifier record, so the retention state is unknown");
  const { record, signature } = signed!;
  if (!verifyEd25519(verifierKey!, canonical(record as unknown as Json), signature)) refuse("the verifier signature does not verify");
  if (record.kind !== "policy-satisfied") refuse("not a policy-satisfied record");
  if (record.observedAt > now + MAX_FUTURE_SKEW) refuse("the record was observed in the future");
  if (record.validUntil <= now) refuse("the record has expired, so the retention state is unknown");
  if (record.retentionUntil === 0) refuse("a receipt without an end date is not a promise to keep the data");
  if (record.retentionUntil <= now) refuse("the retention lease has ended");
  if (!record.inventory.includes(cid)) refuse("the block is not in the lease inventory");
  const held = record.copies.filter((c) => c.lock !== null && c.lock.versionId !== "" && c.lock.mode === "COMPLIANCE" && c.lock.until >= record.retentionUntil);
  if (retentionGrade(held) === "R0") refuse("fewer independent copies than R2 are locked by version until the lease ends");
}
