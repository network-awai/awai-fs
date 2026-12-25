/**
 * Another key takes over a namespace in place (AWAI-4126). The change is part of the first closure
 * under the new key, so the volume never holds one without the other. Both keys sign it: the old one
 * gives the namespace away, the new one shows that somebody holds it. `n` counts the changes of a
 * namespace and only grows, so a change that was used once is never accepted again, also not after
 * the namespace has gone back to its first key. The Rust host has the same rule
 * (`rust/disk-host/src/signer.rs`), and both read `signer-change.vectors.json`.
 */
import { canonical, verifyEd25519, type Cid, type ErrorCode } from "./canon.mts";

export interface SignerChange { readonly n: number; readonly from: string; readonly fromSignature: string; readonly toSignature: string }
export interface SignerChangeOf { readonly space: string; readonly n: number; readonly from: string; readonly to: string; readonly root: Cid; readonly epoch: number; readonly digest: string }
/** What both keys sign. It names the closure that comes with the change. */
export const signerChangeText = (c: SignerChangeOf): string =>
  canonical({ v: 1, kind: "awai-signer-change", space: c.space, n: c.n, from: c.from, to: c.to, root: c.root, epoch: c.epoch, digest: c.digest });

/** What the host knows of the namespace. `signer` is null where no key has saved anything yet. */
export interface SignerState { readonly signer: string | null; readonly n: number; readonly epoch: number }
export function refuseSignerChange(state: SignerState, c: SignerChangeOf, signed: Pick<SignerChange, "fromSignature" | "toSignature">): { code: ErrorCode; reason: string } | null {
  const bad = (reason: string) => ({ code: "closure-bad-signature" as const, reason });
  if (state.signer !== null && c.from !== state.signer) return bad("the change is not from this namespace's key");
  if (c.from === c.to) return bad("the change names one key twice");
  if (!Number.isSafeInteger(c.n) || c.n < 1) return bad("the change has no number");
  if (c.n <= state.n) return { code: "closure-stale", reason: `change ${state.n} of the signer is already in use` };
  if (c.epoch <= state.epoch) return { code: "closure-stale", reason: `the current epoch is ${state.epoch}` };
  const text = signerChangeText(c);
  if (!verifyEd25519(c.from, text, signed.fromSignature)) return bad("the old key has not signed the change");
  if (!verifyEd25519(c.to, text, signed.toSignature)) return bad("the new key has not signed the change");
  return null;
}
