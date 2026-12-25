//! Another key takes over a namespace in place (AWAI-4126). `host/signer-change.mts` states the rule;
//! both hosts read `host/signer-change.vectors.json`.
use crate::canon::*;
use serde_json::json;

/// The part of a closure that changes the signer. `ClosureBody::signer` is the new key.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SignerChange {
    pub n: u64,
    pub from: String,
    pub from_signature: String,
    pub to_signature: String,
}
/// What both keys sign. It names the closure that comes with the change.
pub fn signer_change_text(space: &str, n: u64, from: &str, to: &str, root: &str, epoch: u64, digest: &str) -> String {
    canonical(&json!({ "v": 1, "kind": "awai-signer-change", "space": space, "n": n, "from": from, "to": to, "root": root, "epoch": epoch, "digest": digest }))
}
/// `signer` is the key this namespace has, `known` the number of its last change.
#[allow(clippy::too_many_arguments)]
pub fn check_signer_change(signer: Option<&str>, known: u64, current: u64, space: &str, c: &SignerChange, to: &str, root: &str, epoch: u64, digest: &str) -> Result<()> {
    let bad = |reason: &str| err("closure-bad-signature", reason);
    if signer.is_some_and(|k| k != c.from) {
        return bad("the change is not from this namespace's key");
    }
    if c.from == to {
        return bad("the change names one key twice");
    }
    if c.n < 1 || c.n > (1 << 53) - 1 {
        return bad("the change has no number");
    }
    if c.n <= known {
        return err("closure-stale", format!("change {known} of the signer is already in use"));
    }
    if epoch <= current {
        return err("closure-stale", format!("the current epoch is {current}"));
    }
    let text = signer_change_text(space, c.n, &c.from, to, root, epoch, digest);
    if !verify_ed25519(&c.from, &text, &c.from_signature) {
        return bad("the old key has not signed the change");
    }
    if !verify_ed25519(to, &text, &c.to_signature) {
        return bad("the new key has not signed the change");
    }
    Ok(())
}
