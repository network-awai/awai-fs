//! Another key takes over a namespace: the vectors of the reference host, and a real volume.
use awai_disk_host::*;
use ed25519_dalek::{Signer, SigningKey};
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::PathBuf;

const APP: &str = "network.awai.memo";
fn hex(b: &[u8]) -> String { b.iter().map(|b| format!("{b:02x}")).collect() }
fn key(n: u8) -> SigningKey { SigningKey::from_bytes(&[n; 32]) }
fn public(k: &SigningKey) -> String { hex(k.verifying_key().as_bytes()) }

#[test]
fn the_vectors_of_the_reference_host() {
    let v: Value = serde_json::from_str(include_str!("../../../host/signer-change.vectors.json")).unwrap();
    let cases = v["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 20);
    for (i, v0) in cases.iter().enumerate() {
        let (s, c, g) = (&v0["state"], &v0["change"], &v0["signed"]);
        let t = |v: &Value| v.as_str().unwrap().to_owned();
        let n = |v: &Value| v.as_u64().unwrap();
        let change = SignerChange { n: n(&c["n"]), from: t(&c["from"]), from_signature: t(&g["fromSignature"]), to_signature: t(&g["toSignature"]) };
        if i == 0 {
            assert_eq!(signer_change_text(&t(&c["space"]), change.n, &change.from, &t(&c["to"]), &t(&c["root"]), n(&c["epoch"]), &t(&c["digest"])), t(&v["text"]));
        }
        let r = check_signer_change(s["signer"].as_str(), n(&s["n"]), n(&s["epoch"]), &t(&c["space"]), &change, &t(&c["to"]), &t(&c["root"]), n(&c["epoch"]), &t(&c["digest"]));
        assert_eq!(r.err().map(|e| e.code), v0["code"].as_str(), "{}", v0["name"]);
    }
}

struct Folder(PathBuf);
impl Drop for Folder { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
fn folder(name: &str) -> Folder {
    let d = Folder(std::env::temp_dir().join(format!("awai-signer-{name}-{}", std::process::id())));
    std::fs::create_dir_all(&d.0).unwrap();
    d
}
fn open(f: &Folder) -> (Service, String) {
    let mut o = Options::new(&f.0.join("host"), 0);
    o.fs_type = Some("ext4".into());
    let s = Service::open(o).unwrap();
    let c = s.register(APP, &format!("{APP}\nsigner"), 1 << 20).unwrap().id;
    (s, c)
}
fn request() -> String {
    use std::sync::atomic::{AtomicU32, Ordering};
    static N: AtomicU32 = AtomicU32::new(1);
    format!("{:032x}", N.fetch_add(1, Ordering::Relaxed))
}
/// A closure of one node, signed by `by`; `change` is its number and the old key.
fn closure(s: &mut Service, client: &str, epoch: u64, by: &SigningKey, change: Option<(u64, &SigningKey)>) -> (ClosureBody, BTreeSet<String>) {
    let node = format!("node {epoch} {}", request());
    let root = cid_of(node.as_bytes());
    assert!(matches!(s.put(client, &request(), &root, node.as_bytes()).unwrap(), Outcome::Committed(_)));
    let cids = BTreeSet::from([root.clone()]);
    let (digest, content, signer) = (cid_set_digest(&cids), cid_set_digest(&BTreeSet::new()), public(by));
    let change = change.map(|(n, from)| {
        let text = signer_change_text(APP, n, &public(from), &signer, &root, epoch, &digest);
        let sign = |k: &SigningKey| hex(&k.sign(text.as_bytes()).to_bytes());
        SignerChange { n, from: public(from), from_signature: sign(from), to_signature: sign(by) }
    });
    let signature = hex(&by.sign(closure_signing_text(APP, &root, epoch, &digest, &content).as_bytes()).to_bytes());
    (ClosureBody { root, epoch, digest, content, signer, signature, change }, cids)
}
fn save(s: &mut Service, client: &str, epoch: u64, by: &SigningKey, change: Option<(u64, &SigningKey)>) -> String {
    let (body, cids) = closure(s, client, epoch, by, change);
    match s.set_closure(client, &request(), APP, &body, &cids, &BTreeSet::new()).unwrap() {
        Outcome::Committed(_) => "saved".into(),
        Outcome::Failed { code, .. } => code,
        Outcome::Unknown => "unknown".into(),
    }
}

#[test]
fn the_new_key_takes_over_and_the_old_one_never_comes_back_by_itself() {
    let f = folder("over");
    let (a, b) = (key(1), key(2));
    let (mut s, c) = open(&f);
    assert_eq!(save(&mut s, &c, 1, &a, None), "saved");
    assert_eq!(save(&mut s, &c, 2, &b, None), "closure-bad-signature");
    for leave in [0, 1] {
        let (mut body, cids) = closure(&mut s, &c, 2, &b, Some((1, &a)));
        let change = body.change.as_mut().unwrap();
        *(if leave == 0 { &mut change.from_signature } else { &mut change.to_signature }) = String::new();
        let r = s.set_closure(&c, &request(), APP, &body, &cids, &BTreeSet::new()).unwrap();
        assert!(matches!(r, Outcome::Failed { ref code, .. } if code == "closure-bad-signature"), "{r:?}");
    }
    assert_eq!(save(&mut s, &c, 1, &b, Some((1, &a))), "closure-stale");
    assert_eq!(s.head(&c).unwrap().unwrap().epoch, 1);
    assert_eq!(save(&mut s, &c, 2, &b, Some((1, &a))), "saved");
    assert_eq!(save(&mut s, &c, 3, &a, None), "closure-bad-signature");
    assert_eq!(save(&mut s, &c, 3, &a, Some((1, &b))), "closure-stale");
    assert_eq!(save(&mut s, &c, 3, &a, Some((2, &b))), "saved");
    s.close().unwrap();
    let (mut s, c) = open(&f);
    assert_eq!(save(&mut s, &c, 4, &b, Some((2, &a))), "closure-stale");
    assert_eq!(save(&mut s, &c, 4, &a, None), "saved");
}

/// The volume has the closure, the record does not have the new key yet: the next open settles both.
#[test]
fn a_crash_between_the_volume_and_the_record_leaves_one_signer() {
    let f = folder("crash");
    let (a, b) = (key(1), key(2));
    let (mut s, c) = open(&f);
    assert_eq!(save(&mut s, &c, 1, &a, None), "saved");
    let db = rusqlite::Connection::open(f.0.join("host/control/control.db")).unwrap();
    db.execute_batch("CREATE TRIGGER crash BEFORE INSERT ON signer_change BEGIN SELECT RAISE(ABORT, 'crash'); END;").unwrap();
    let (body, cids) = closure(&mut s, &c, 2, &b, Some((1, &a)));
    let id = request();
    assert!(s.set_closure(&c, &id, APP, &body, &cids, &BTreeSet::new()).is_err());
    drop(s);
    db.execute_batch("DROP TRIGGER crash;").unwrap();
    drop(db);
    let (mut s, c) = open(&f);
    assert_eq!(s.head(&c).unwrap().unwrap().epoch, 2);
    assert!(matches!(s.commit_status(&c, &id).unwrap(), Outcome::Committed(_)));
    assert_eq!(save(&mut s, &c, 3, &a, None), "closure-bad-signature");
    assert_eq!(save(&mut s, &c, 3, &b, None), "saved");
}

/// Another device that has not seen the change takes the new content only with it.
#[test]
fn a_device_that_knows_the_old_key_adopts_the_change_and_not_a_bare_closure() {
    let (f, g) = (folder("one"), folder("two"));
    let (a, b) = (key(1), key(2));
    let ((mut one, c), (mut two, d)) = (open(&f), open(&g));
    assert_eq!(c, d);
    assert_eq!((save(&mut one, &c, 1, &a, None), save(&mut two, &c, 1, &a, None)), ("saved".into(), "saved".into()));
    let adopt = |s: &mut Service, change: Option<(u64, &SigningKey)>, epoch: u64| {
        let (body, cids) = closure(s, &c, epoch, &b, change);
        match s.adopt(&c, APP, &request(), &Signed { body, cids, content: BTreeSet::new() }, true).unwrap() { Outcome::Failed { code, .. } => code, _ => "taken".into() }
    };
    assert_eq!(adopt(&mut two, None, 2), "closure-bad-signature");
    assert_eq!(adopt(&mut two, Some((1, &a)), 2), "taken");
    // The person may go back to an older epoch, but an old change stays used.
    assert_eq!(adopt(&mut two, Some((1, &a)), 3), "closure-bad-signature");
    assert_eq!(adopt(&mut two, None, 1), "taken");
}
