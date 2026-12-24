mod common;
use awai_app_store::{Store, Trust};
use common::*;
use std::fs;

fn text(n: usize) -> Vec<u8> {
    (0..n).map(|i| (i * 31 % 251) as u8).collect()
}

#[test]
fn a_saved_note_is_there_after_a_restart() {
    let t = Temp::new();
    for (round, size) in [0, 12, 512, 513, 262_104, 262_105, 2_500_000].into_iter().enumerate() {
        let mut host = Direct::open(&t.0);
        let (mut store, before, trust) = open(&mut host, &t).unwrap();
        assert_eq!(before.is_some(), round > 0);
        assert_eq!(trust, if round > 0 { Trust::Continues } else { Trust::FirstUse });
        store.save(&mut host, &text(size), 1).unwrap();
        drop(host); // no orderly end
        let mut host = Direct::open(&t.0);
        let (store, back, _) = open(&mut host, &t).unwrap();
        assert_eq!(back.unwrap(), text(size));
        assert_eq!(store.epoch(), round as u64 + 1);
        host.service.close().unwrap();
    }
}

#[test]
fn the_host_sees_only_ciphertext() {
    let t = Temp::new();
    let mut host = Direct::open(&t.0);
    let (mut store, ..) = open(&mut host, &t).unwrap();
    let secret = b"a private sentence that nobody else reads".repeat(40);
    store.save(&mut host, &secret, 1).unwrap();
    for f in files(&t.0) {
        let bytes = fs::read(&f).unwrap();
        for needle in [&secret[..24], b"journal.json", &[1u8; 32]] {
            assert!(!bytes.windows(needle.len()).any(|w| w == needle), "{}", f.display());
        }
    }
}

#[test]
fn another_app_cannot_read_change_or_take_over_the_notes() {
    let t = Temp::new();
    let mut memo = Direct::open(&t.0);
    let (mut store, ..) = open(&mut memo, &t).unwrap();
    store.save(&mut memo, &text(1000), 1).unwrap();
    let head = memo.service.head(&memo.client).unwrap().unwrap();
    let content = memo.service.members(&memo.client).unwrap();
    let other = memo.service.register("network.awai.other", "network.awai.other\nsigner", 1 << 20).unwrap().id;
    assert_eq!(memo.service.head(&other).unwrap(), None);
    assert!(memo.service.members(&other).unwrap().is_empty());
    for cid in head.cids.iter().chain(&content) {
        assert_eq!(memo.service.get(&other, cid).unwrap_err().code, "unauthorized");
    }
    let r = memo.service.forget(&other, &"ab".repeat(32), &content.iter().cloned().collect()).unwrap();
    assert!(matches!(r, awai_disk_host::Outcome::Failed { ref code, .. } if code == "closure-unknown"), "{r:?}");
    assert_eq!(memo.service.get("not-registered", &head.root).unwrap_err().code, "unauthorized");
    // Even with every block and the right key, the other app's store finds nothing of Memo's.
    memo.app = "network.awai.other".into();
    assert!(!Store::has_content(&mut memo).unwrap());
    let (mut thief, ..) = Store::open(&mut memo, MEMO, FILE, key(1), &t.0.join("x")).unwrap();
    assert_eq!(thief.save(&mut memo, b"x", 1).unwrap_err().code, "wrong-key", "a closure signed for Memo is worth nothing elsewhere");
    memo.app = MEMO.into();
    assert_eq!(open(&mut memo, &t).unwrap().1.unwrap(), text(1000));
}

#[test]
fn a_lost_answer_saves_once() {
    let t = Temp::new();
    let mut host = Direct::open(&t.0);
    let (mut store, ..) = open(&mut host, &t).unwrap();
    host.lose = 2; // members: twice
    store.save(&mut host, &text(600), 1).unwrap();
    for lost in 1..=2 {
        // Every call of this save loses its answer `lost` times.
        struct Lossy<'a>(&'a mut Direct, u32);
        impl awai_app_store::Host for Lossy<'_> {
            fn head(&mut self) -> Result<Option<awai_app_store::Head>, awai_app_store::HostError> { self.0.head() }
            fn members(&mut self) -> Result<std::collections::BTreeSet<String>, awai_app_store::HostError> { self.0.members() }
            fn get(&mut self, c: &str) -> Result<Vec<u8>, awai_app_store::HostError> { self.0.get(c) }
            fn put(&mut self, r: &str, c: &str, b: &[u8]) -> Result<(), awai_app_store::HostError> {
                for _ in 0..self.1 { self.0.put(r, c, b)?; }
                self.0.put(r, c, b)
            }
            fn set_closure(&mut self, r: &str, c: &awai_app_store::Closure) -> Result<(), awai_app_store::HostError> {
                for _ in 0..self.1 { self.0.set_closure(r, c)?; }
                self.0.set_closure(r, c)
            }
            fn forget(&mut self, r: &str, c: &std::collections::BTreeSet<String>) -> Result<(), awai_app_store::HostError> { self.0.forget(r, c) }
        }
        store.save(&mut Lossy(&mut host, lost), &text(700 + lost as usize), 1).unwrap();
    }
    assert_eq!(store.epoch(), 3);
    assert_eq!(open(&mut host, &t).unwrap().1.unwrap(), text(702));
    host.lose = 99;
    assert_eq!(store.save(&mut host, &text(9), 1).unwrap_err().code, "unavailable");
}

#[test]
fn a_change_on_an_old_base_is_refused() {
    let t = Temp::new();
    let mut host = Direct::open(&t.0);
    let (mut first, ..) = open(&mut host, &t).unwrap();
    first.save(&mut host, b"one", 1).unwrap();
    let (mut second, ..) = open(&mut host, &t).unwrap();
    first.save(&mut host, b"two", 2).unwrap();
    let refused = second.save(&mut host, b"other", 3).unwrap_err();
    assert_eq!(refused.code, "base-epoch-stale");
    assert!(refused.text(true).contains("新しい内容"));
    assert_eq!(open(&mut host, &t).unwrap().1.unwrap(), b"two");
}

#[test]
fn an_older_copy_of_the_storage_is_refused() {
    let t = Temp::new();
    let (host_dir, old) = (t.0.join("host"), t.0.join("old"));
    let mut host = Direct::open(&t.0);
    let (mut store, ..) = open(&mut host, &t).unwrap();
    store.save(&mut host, b"one", 1).unwrap();
    drop(host);
    copy_dir(&host_dir, &old);
    let mut host = Direct::open(&t.0);
    store.save(&mut host, b"two", 2).unwrap();
    drop(host);

    // Only the volume is put back: the host itself notices.
    let now = t.0.join("now");
    copy_dir(&host_dir, &now);
    copy_dir(&old.join("meta"), &host_dir.join("meta"));
    copy_dir(&old.join("pack"), &host_dir.join("pack"));
    let mut host = Direct::open(&t.0);
    assert!(host.service.status().unwrap().1.starts_with("rollback"));
    assert_eq!(store.save(&mut host, b"three", 3).unwrap_err().code, "storage-stopped");
    // It does not answer "nothing is saved here", which a reinstalled app would believe.
    assert_eq!(open(&mut host, &t).err().unwrap().code, "storage-stopped");
    assert_eq!(Store::has_content(&mut host).unwrap_err().code, "storage-stopped");
    drop(host);

    // The whole host is put back, its own record too: the app notices.
    copy_dir(&old, &host_dir);
    let mut host = Direct::open(&t.0);
    let refused = open(&mut host, &t).err().unwrap();
    assert_eq!(refused.code, "rolled-back");
    assert!(refused.text(true).contains("古く"));
    // The host is gone altogether, for example because its data was cleared.
    drop(host);
    fs::remove_dir_all(&host_dir).unwrap();
    assert_eq!(open(&mut Direct::open(&t.0), &t).err().unwrap().code, "rolled-back");
    // A damaged record of what was seen is not a missing one.
    fs::write(t.seen(), b"{").unwrap();
    assert_eq!(open(&mut Direct::open(&t.0), &t).err().unwrap().code, "seen-unreadable");
}

/// Written by a newer program: the digests are right, only the name of the format is unknown.
#[test]
fn a_storage_of_an_unknown_format_is_not_touched() {
    use sha2::{Digest, Sha256};
    let t = Temp::new();
    let mut host = Direct::open(&t.0);
    let (mut store, ..) = open(&mut host, &t).unwrap();
    store.save(&mut host, b"one", 1).unwrap();
    drop(host);
    let read = |f: &std::path::Path| -> serde_json::Value {
        let slot: serde_json::Value = serde_json::from_slice(&fs::read(f).unwrap()).unwrap();
        serde_json::from_str(slot["body"].as_str().unwrap()).unwrap()
    };
    let mut slots: Vec<_> = (0..2).map(|n| t.0.join(format!("host/meta/root-{n}"))).filter(|f| f.exists()).collect();
    slots.sort_by_key(|f| read(f)["generation"].as_u64());
    let mut prev: Option<String> = None;
    for f in &slots {
        let mut root = read(f);
        root["format"] = "awai.disk.otehon-host.v9".into();
        if let Some(p) = &prev {
            root["prev"] = p.as_str().into();
        }
        let body = root.to_string();
        let digest: String = Sha256::digest(body.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
        fs::write(f, serde_json::json!({ "body": body, "digest": digest }).to_string()).unwrap();
        prev = Some(digest);
    }
    let mut host = Direct::open(&t.0);
    let reason = host.service.status().unwrap().1;
    assert!(reason.contains("format this program does not know"), "{reason}");
    assert_eq!(store.save(&mut host, b"two", 2).unwrap_err().code, "storage-stopped");
}

#[test]
fn another_history_with_the_same_number_is_refused() {
    let (a, b) = (Temp::new(), Temp::new());
    let (mut one, mut two) = (Direct::open(&a.0), Direct::open(&b.0));
    open(&mut one, &a).unwrap().0.save(&mut one, b"one", 1).unwrap();
    open(&mut two, &b).unwrap().0.save(&mut two, b"two", 1).unwrap();
    // The device that saw "one" is shown "two" under the same number.
    assert_eq!(open(&mut two, &a).err().unwrap().code, "history-split");
}

#[test]
fn a_wrong_key_and_a_changed_block_are_refused() {
    let t = Temp::new();
    let mut host = Direct::open(&t.0);
    let (mut store, ..) = open(&mut host, &t).unwrap();
    store.save(&mut host, &text(3000), 1).unwrap();
    assert_eq!(Store::open(&mut host, MEMO, FILE, key(2), &t.seen()).err().unwrap().code, "wrong-key");
    // A store with another key cannot replace the closure either.
    let (mut thief, ..) = Store::open(&mut Direct::open(&t.0.join("x")), MEMO, FILE, key(2), &t.0.join("other-seen")).unwrap();
    thief.save(&mut Direct::open(&t.0.join("x")), b"1", 1).unwrap();
    thief.save(&mut Direct::open(&t.0.join("x")), b"2", 1).unwrap();
    assert_eq!(thief.save(&mut host, b"3", 1).unwrap_err().code, "wrong-key");
    drop(host);
    let mut hit = 0;
    for f in files(&t.0.join("host/meta/closure")).into_iter().chain(files(&t.0.join("host/pack/open"))) {
        let good = fs::read(&f).unwrap();
        let mut bad = good.clone();
        *bad.last_mut().unwrap() ^= 1;
        fs::write(&f, &bad).unwrap();
        let mut host = Direct::open(&t.0);
        let code = open(&mut host, &t).err().unwrap().code;
        assert!(matches!(code, "content-changed" | "storage-stopped"), "{code}");
        drop(host);
        fs::write(&f, &good).unwrap();
        hit += 1;
    }
    assert!(hit >= 4, "{hit}");
    assert_eq!(open(&mut Direct::open(&t.0), &t).unwrap().1.unwrap(), text(3000));
}

#[test]
fn a_backup_restores_on_an_empty_device() {
    let (a, b) = (Temp::new(), Temp::new());
    let mut host = Direct::open(&a.0);
    let (mut store, ..) = open(&mut host, &a).unwrap();
    assert_eq!(store.backup(&mut host).unwrap_err().code, "nothing-saved");
    store.save(&mut host, b"first", 1).unwrap();
    let older = store.backup(&mut host).unwrap();
    store.save(&mut host, &text(600_000), 2).unwrap();
    let file = store.backup(&mut host).unwrap();
    // The recovery key as the person writes it down is enough.
    let written = store.key().to_text().to_string();

    let mut other = Direct::open(&b.0);
    let restore = |host: &mut Direct, k: &awai_app_store::RecoveryKey, app: &str, file: &[u8]| Store::restore(host, app, FILE, k.clone(), &b.seen(), file, false).map(|r| r.1).map_err(|e| e.code);
    let right = awai_app_store::RecoveryKey::parse(&written).unwrap();
    assert_eq!(restore(&mut other, &key(2), MEMO, &file), Err("wrong-key"));
    assert_eq!(restore(&mut other, &right, "network.awai.yotei", &file), Err("backup-other-app"));
    assert_eq!(restore(&mut other, &right, MEMO, &file[..file.len() - 1]), Err("backup-changed"));
    assert_eq!(restore(&mut other, &right, MEMO, b""), Err("backup-changed"));
    for at in (0..file.len()).step_by(file.len() / 97) {
        let mut bad = file.clone();
        bad[at] ^= 4;
        let refused = restore(&mut other, &right, MEMO, &bad);
        assert!(refused.is_err(), "byte {at}: {refused:?}");
    }
    assert!(!Store::has_content(&mut other).unwrap() && other.service.members(&other.client).unwrap().is_empty(), "a refusal writes nothing");

    assert_eq!(restore(&mut other, &right, MEMO, &file).unwrap(), text(600_000));
    drop(other);
    let mut other = Direct::open(&b.0);
    let (mut restored, back, trust) = open(&mut other, &b).unwrap();
    assert_eq!((back.unwrap(), trust), (text(600_000), Trust::Continues));
    assert_eq!(restore(&mut other, &right, MEMO, &older), Err("not-empty"));
    assert_eq!(restore(&mut other, &right, MEMO, &file), Err("not-empty"));
    restored.save(&mut other, b"goes on", 3).unwrap();
    assert_eq!(restored.epoch(), 3);
    // The storage is gone. This device has seen version 3, so an older backup needs the person's answer.
    drop(other);
    fs::remove_dir_all(b.0.join("host")).unwrap();
    let mut other = Direct::open(&b.0);
    assert_eq!(restore(&mut other, &right, MEMO, &file), Err("backup-older"));
    assert!(!Store::has_content(&mut other).unwrap());
    assert_eq!(Store::restore(&mut other, MEMO, FILE, right.clone(), &b.seen(), &older, true).unwrap().1, b"first");
    assert_eq!(open(&mut other, &b).unwrap().1.unwrap(), b"first");
}

#[test]
fn full_storage_is_refused_before_anything_is_written() {
    let t = Temp::new();
    let mut host = Direct::with(options(&t.0), MEMO, 300_000);
    let (mut store, ..) = open(&mut host, &t).unwrap();
    store.save(&mut host, b"kept", 1).unwrap();
    assert_eq!(store.save(&mut host, &text(900_000), 2).unwrap_err().code, "quota-exceeded");
    drop(host);
    let mut o = options(&t.0);
    o.floor = 1000;
    o.free = Some(|| 1000);
    let mut host = Direct::with(o, MEMO, 1 << 30);
    let before = files(&t.0.join("host/pack"));
    assert_eq!(store.save(&mut host, &text(700_000), 2).unwrap_err().code, "no-space");
    assert_eq!(files(&t.0.join("host/pack")), before);
    assert_eq!(open(&mut host, &t).unwrap().1.unwrap(), b"kept");
}

#[test]
fn old_versions_do_not_pile_up() {
    let t = Temp::new();
    let mut host = Direct::open(&t.0);
    let (mut store, ..) = open(&mut host, &t).unwrap();
    for i in 0..18 {
        store.save(&mut host, &text(20_000 + i), 1).unwrap();
    }
    let size: u64 = files(&t.0.join("host/pack")).iter().map(|f| fs::metadata(f).unwrap().len()).sum();
    assert!(size < 8 * 21_000, "{size} bytes for one 20 KB file");
    drop(host);
    assert_eq!(open(&mut Direct::open(&t.0), &t).unwrap().1.unwrap(), text(20_017));
}

#[test]
fn malformed_requests_are_answered_not_obeyed() {
    use awai_app_store::Transport;
    let t = Temp::new();
    let mut host = Direct::open(&t.0);
    for (request, code) in [
        ("", "unauthorized"), ("[]", "version-unsupported"), (r#"{"v":2,"op":"head"}"#, "version-unsupported"), (r#"{"v":1,"op":"format"}"#, "version-unsupported"),
        (r#"{"v":1,"op":"get"}"#, "unauthorized"), (r#"{"v":1,"op":"get","cid":"../../control/control.db"}"#, "unauthorized"),
        (r#"{"v":1,"op":"put","requestId":"00","cid":"x"}"#, "cid-mismatch"), (r#"{"v":1,"op":"set-closure","requestId":"00","body":{}}"#, "unauthorized"),
        (r#"{"v":1,"op":"forget","requestId":"zz","cids":[]}"#, "unauthorized"), (r#"{"v":1,"op":"forget","requestId":"zz","cids":[1]}"#, "unauthorized"),
    ] {
        let (answer, bytes) = host.call(request, b"").unwrap();
        assert!(answer.contains(&format!("\"code\":\"{code}\"")) && bytes.is_empty(), "{request}: {answer}");
    }
}
