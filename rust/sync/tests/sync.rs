//! Two devices, one account, and a server that behaves like network-awai/app-itonami-yataverse
//! `worker/src/volume-commits.mts`, or misbehaves.
use awai_app_store::{RecoveryKey, Remote as AppHost, Store, Transport, Trust};
use awai_disk_host::{handle, handle_sync, Caller, Options, Service};
use awai_volume_sync::{AccountKey, Bounds, Consent, Granted, ItemState, Net, Report, Scope, Sync, ONE_SAVE};
use ed25519_dalek::{Signature, VerifyingKey};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicU32, Ordering};

const MEMO: &str = "network.awai.memo";
const YOTEI: &str = "network.awai.yotei";
const FILE: &str = "journal.json";
const QUOTA: u64 = 64 << 20;

fn hex(b: &[u8]) -> String { b.iter().map(|b| format!("{b:02x}")).collect() }
fn unhex(t: &str) -> Vec<u8> { (0..t.len()).step_by(2).map(|i| u8::from_str_radix(&t[i..i + 2], 16).unwrap()).collect() }
fn sha(b: &[u8]) -> String { hex(&Sha256::digest(b)) }

#[derive(Default)]
struct Server {
    limit: u64,
    commits: Vec<Value>,
    objects: BTreeMap<String, Vec<u8>>,
    /// Every request: method, path, signature header, body.
    log: Vec<(String, String, String, Vec<u8>)>,
    /// The connection breaks at this many more requests: before the server sees it, or after.
    cut: Option<(u32, bool)>,
    /// So many more requests until it answers 429. A wait starts the count again.
    rate: Option<(u32, u32)>,
    waits: u32,
    /// Runs once before the next commit is looked at: somebody else is faster.
    before_commit: Option<Box<dyn FnOnce(&mut Server)>>,
    used: u64,
}
fn text(c: &Value) -> String {
    let n = |k: &str| c[k].as_u64().unwrap().to_string();
    let s = |k: &str| c[k].as_str().unwrap_or("-").to_owned();
    ["awai-volume-commit/v1".into(), s("volume"), n("epoch"), n("baseEpoch"), s("base"), s("root"), s("key")].join("\n")
}
fn verify(key: &str, message: &str, sig: &str) -> bool {
    let key = VerifyingKey::from_bytes(&unhex(key).try_into().unwrap()).unwrap();
    key.verify_strict(message.as_bytes(), &Signature::from_slice(&unhex(sig)).unwrap()).is_ok()
}
fn manifest_id(root: &str) -> String {
    let bits: String = root[1..].bytes().map(|c| format!("{:05b}", b"abcdefghijklmnopqrstuvwxyz234567".iter().position(|b| *b == c).unwrap())).collect();
    let bytes: Vec<u8> = (0..bits.len() / 8).map(|i| u8::from_str_radix(&bits[i * 8..i * 8 + 8], 2).unwrap()).collect();
    assert_eq!(bytes[..4], [1, 0x55, 0x12, 0x20]);
    hex(&bytes[4..])
}
impl Server {
    fn answer(&mut self, method: &str, path: &str, auth: Option<&str>, body: &[u8]) -> (u16, Vec<u8>) {
        let (volume, what) = path.strip_prefix("/awai-drive/v1/volumes/").unwrap().split_once('/').unwrap();
        let no = |status: u16, v: Value| (status, v.to_string().into_bytes());
        let error = |status: u16, e: &str| no(status, json!({ "error": e }));
        if let Some(rest) = what.strip_prefix("objects/").or((what == "usage").then_some("usage")) {
            let parts: Vec<&str> = auth.expect("a signed request").split('.').collect();
            assert_eq!(sha(&unhex(parts[0])), volume);
            assert!(verify(parts[0], &["awai-volume-request/v1", method, volume, rest, parts[1]].join("\n"), parts[2]));
            return match method {
                _ if what == "usage" => no(200, json!({ "epoch": self.commits.len(), "used": self.used, "limit": self.limit, "plan": "base", "until": null })),
                "GET" => self.objects.get(rest).map_or_else(|| error(404, "object-not-found"), |b| (200, b.clone())),
                _ => {
                    assert_eq!(sha(body), rest);
                    self.objects.insert(rest.into(), body.into());
                    no(200, json!({}))
                }
            };
        }
        if method == "GET" {
            let which = what.strip_prefix("commits/").unwrap();
            let at = which.parse().unwrap_or(self.commits.len());
            return match at.checked_sub(1).and_then(|i| self.commits.get(i)) {
                Some(c) => no(200, json!({ "commit": c, "digest": sha(text(c).as_bytes()) })),
                None => error(404, "commit-not-found"),
            };
        }
        if let Some(first) = self.before_commit.take() {
            first(self);
        }
        let c: Value = serde_json::from_slice(body).unwrap();
        assert!(verify(c["key"].as_str().unwrap(), &text(&c), c["sig"].as_str().unwrap()));
        let (epoch, newest) = (c["epoch"].as_u64().unwrap() as usize, self.commits.len());
        if epoch <= newest && text(&self.commits[epoch - 1]) == text(&c) {
            return no(200, json!({ "repeated": true }));
        }
        if epoch <= newest { return error(409, "base-epoch-stale") }
        if epoch > newest + 1 { return error(409, "base-epoch-unknown") }
        if c["base"].as_str().map(str::to_owned) != self.commits.last().map(|b| sha(text(b).as_bytes())) { return error(409, "base-mismatch") }
        let Some(m) = self.objects.get(&manifest_id(c["root"].as_str().unwrap())) else { return error(409, "manifest-missing") };
        let packs: Vec<(String, u64)> = serde_json::from_value(serde_json::from_slice::<Value>(m).unwrap()["packs"].clone()).unwrap();
        if packs.iter().any(|(id, n)| self.objects.get(id).map(|b| b.len() as u64) != Some(*n)) { return error(409, "objects-missing") }
        let used = m.len() as u64 + packs.iter().map(|p| p.1).sum::<u64>();
        if used > self.limit && used > self.used { return error(409, "limit-reached") }
        (self.used, _) = (used, self.commits.push(c));
        no(201, json!({}))
    }
}
type Shared<T> = Rc<RefCell<T>>;
#[derive(Clone)]
struct Wire { server: Shared<Server>, consent: Shared<bool> }
impl Net for Wire {
    fn allowed(&mut self) -> bool { *self.consent.borrow() }
    fn now(&mut self) -> u64 { 1_800_000_000 }
    fn wait(&mut self, _: u64) {
        let mut s = self.server.borrow_mut();
        s.waits += 1;
        s.rate = s.rate.map(|(_, most)| (most, most));
    }
    fn send(&mut self, method: &str, path: &str, auth: Option<&str>, body: &[u8]) -> Result<(u16, Vec<u8>), String> {
        let mut s = self.server.borrow_mut();
        match &mut s.rate { Some((0, _)) => return Ok((429, b"error code: 1015".to_vec())), Some((n, _)) => *n -= 1, None => {} }
        let cut = match s.cut { Some((0, seen)) => { s.cut = None; Some(seen) } Some((n, seen)) => { s.cut = Some((n - 1, seen)); None } None => None };
        if cut == Some(false) { return Err("no route".into()) }
        s.log.push((method.into(), path.into(), auth.unwrap_or_default().into(), body.into()));
        let answer = s.answer(method, path, auth, body);
        if cut == Some(true) { Err("the answer was lost".into()) } else { Ok(answer) }
    }
}
#[derive(Clone)]
struct AsApp { host: Shared<Service>, app: &'static str }
impl Transport for AsApp {
    fn call(&mut self, request: &str, bytes: &[u8]) -> Result<(String, Vec<u8>), String> {
        Ok(handle(&mut self.host.borrow_mut(), &Caller { app: self.app, signer: "signer", quota: QUOTA }, request, bytes))
    }
}
#[derive(Clone)]
struct AsSync(Shared<Service>);
impl Transport for AsSync {
    fn call(&mut self, request: &str, bytes: &[u8]) -> Result<(String, Vec<u8>), String> { Ok(handle_sync(&mut self.0.borrow_mut(), QUOTA, request, bytes)) }
}
struct Device { dir: PathBuf, host: Shared<Service>, consent: Shared<bool>, server: Shared<Server> }
impl Drop for Device { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.dir); } }
fn account() -> AccountKey { AccountKey::from_bytes(&[5; 32]).unwrap() }
fn key(n: u8) -> RecoveryKey { RecoveryKey::from_bytes(&[n; 32]).unwrap() }
impl Device {
    fn new(server: &Shared<Server>) -> Self {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("awai-sync-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        let mut o = Options::new(&dir.join("host"), 0);
        o.fs_type = Some("ext4".into());
        let d = Device { host: Rc::new(RefCell::new(Service::open(o).unwrap())), dir, consent: Rc::new(RefCell::new(true)), server: server.clone() };
        d.sync_as(None).sign_in(account()).unwrap();
        d
    }
    fn sync_as(&self, key: Option<AccountKey>) -> Sync<AsSync, Wire> {
        Sync::new(&self.dir, key, AsSync(self.host.clone()), Wire { server: self.server.clone(), consent: self.consent.clone() })
    }
    fn sync(&self) -> Sync<AsSync, Wire> { self.sync_as(Some(account())) }
    fn run(&self) -> Report { self.sync().run().unwrap() }
    fn open(&self, app: &'static str, k: u8) -> awai_app_store::Result<(Store, Option<Vec<u8>>, Trust)> {
        Store::open(&mut AppHost(AsApp { host: self.host.clone(), app }), app, FILE, key(k), &self.dir.join(format!("{app}.seen")))
    }
    fn save(&self, app: &'static str, data: &[u8]) {
        let (mut store, ..) = self.open(app, 1).unwrap();
        store.save(&mut AppHost(AsApp { host: self.host.clone(), app }), data, 1).unwrap();
    }
    fn read(&self, app: &'static str) -> Vec<u8> { self.open(app, 1).unwrap().1.unwrap() }
}
fn world() -> (Shared<Server>, Device) {
    let server = Rc::new(RefCell::new(Server { limit: 100 << 20, ..Server::default() }));
    let a = Device::new(&server);
    (server, a)
}
fn states(r: &Report) -> Vec<ItemState> { r.items.iter().map(|i| i.state).collect() }
fn failed(r: awai_volume_sync::Result<Report>) -> &'static str { r.unwrap_err().code }
use ItemState::*;

#[test]
fn a_lost_device_comes_back_with_the_account_and_the_recovery_key() {
    let (server, a) = world();
    a.save(MEMO, b"buy milk");
    a.save(YOTEI, b"tuesday");
    assert_eq!(states(&a.sync().status().unwrap()), [Waiting, Waiting]);
    assert_eq!(states(&a.run()), [Synced, Synced]);
    a.save(MEMO, b"buy milk and bread");
    assert!(states(&a.sync().status().unwrap()).contains(&Waiting));
    a.run();
    assert_eq!(server.borrow().commits.len(), 2);
    drop(a);
    let b = Device::new(&server);
    assert_eq!(states(&b.run()), [Synced, Synced]);
    assert_eq!(b.open(MEMO, 2).map(drop).unwrap_err().code, "wrong-key", "another recovery key opens nothing");
    assert_eq!(b.read(MEMO), b"buy milk and bread");
    assert_eq!(b.read(YOTEI), b"tuesday");
    // The new device goes on from there.
    b.save(MEMO, b"bread");
    assert_eq!(states(&b.run()), [Synced, Synced]);
    assert_eq!(server.borrow().commits.len(), 3);
    let quiet = server.borrow().log.len();
    b.run();
    assert!(server.borrow().log[quiet..].iter().all(|r| r.0 == "GET"));
}

#[test]
fn nothing_readable_leaves_the_device() {
    let (server, a) = world();
    a.save(MEMO, b"a very private sentence");
    a.save(YOTEI, b"another one");
    a.run();
    let s = server.borrow();
    let recovery = hex(key(1).as_bytes());
    for (method, path, auth, body) in &s.log {
        let all = [method.as_bytes(), path.as_bytes(), auth.as_bytes(), body].concat();
        for word in [&b"private"[..], b"another one", b"memo", b"yotei", b"journal", b"network.awai", &key(1).as_bytes()[..], recovery.as_bytes(), account().as_bytes()] {
            assert!(!all.windows(word.len()).any(|w| w == word), "{} in {method} {path}", String::from_utf8_lossy(word));
        }
    }
    // The open part of a manifest is the packs and their sizes. The recovery key never went to the sync.
    let m: Value = serde_json::from_slice(&s.objects[&manifest_id(s.commits[0]["root"].as_str().unwrap())]).unwrap();
    assert_eq!(m.as_object().unwrap().keys().collect::<Vec<_>>(), ["packs", "sealed", "v"]);
}

#[test]
fn without_consent_there_is_no_request_and_a_withdrawal_stops_a_run() {
    let (server, a) = world();
    a.save(MEMO, b"one");
    *a.consent.borrow_mut() = false;
    assert_eq!(failed(a.sync().run()), "no-consent");
    assert!(server.borrow().log.is_empty());
    *a.consent.borrow_mut() = true;
    let consent = a.consent.clone();
    server.borrow_mut().before_commit = Some(Box::new(move |_| *consent.borrow_mut() = false));
    a.save(YOTEI, b"two");
    let _ = a.sync().run();
    let sent = server.borrow().log.len();
    assert_eq!(failed(a.sync().run()), "no-consent");
    assert_eq!(server.borrow().log.len(), sent);
    assert_eq!(a.read(MEMO), b"one");
}

/// One run of `d` under a new approval, and how many requests reached the server.
fn run_granted(d: &Device, bounds: Bounds) -> (Result<Report, &'static str>, usize) {
    let base = format!("/awai-drive/v1/volumes/{}/", account().volume());
    let scope = Scope { endpoint: "https://yataverse.com".into(), operations: ["GET", "PUT", "POST"].map(|m| (m.into(), base.clone())).into(),
        category: "sealed files".into(), client: "network.awai.hozon".into(), device: "this".into() };
    let consent = Consent::at(d.dir.join("consent.log"));
    let id = consent.grant(scope.clone(), bounds, 1_800_000_000).unwrap();
    let before = d.server.borrow().log.len();
    let net = Granted { net: Wire { server: d.server.clone(), consent: d.consent.clone() }, consent, id, scope };
    let r = Sync::new(&d.dir, Some(account()), AsSync(d.host.clone()), net).run().map_err(|e| e.code);
    let sent = d.server.borrow().log.len() - before;
    (r, sent)
}
#[test]
fn one_default_approval_covers_the_largest_save_and_a_smaller_one_stops_before_the_next_request() {
    let (server, a) = world();
    // Bytes that do not compress, so that 32 MiB of them travel.
    let mut n = 1u64;
    let data: Vec<u8> = (0..32 << 17).flat_map(|_| { n ^= n << 13; n ^= n >> 7; n ^= n << 17; n.to_le_bytes() }).collect();
    a.save(MEMO, &data);
    let (r, sent) = run_granted(&a, ONE_SAVE);
    assert_eq!(states(&r.unwrap()), [ItemState::Synced]);
    let bytes: usize = server.borrow().log.iter().map(|l| l.3.len()).sum();
    println!("32 MiB save: {sent} requests, {bytes} bytes");
    assert!(sent > 8 && sent <= 12 && bytes > 32 << 20 && (bytes as u64) < ONE_SAVE.bytes, "{sent} {bytes}");
    let commits = server.borrow().commits.len();
    a.save(MEMO, b"next");
    let (r, sent) = run_granted(&a, Bounds { requests: 2, ..ONE_SAVE });
    assert_eq!((r.unwrap_err(), sent), ("grant-used-up", 2));
    assert_eq!(server.borrow().commits.len(), commits);
    *a.consent.borrow_mut() = false;
    assert_eq!(run_granted(&a, ONE_SAVE), (Err("no-consent"), 0));
    *a.consent.borrow_mut() = true;
    assert_eq!(states(&run_granted(&a, ONE_SAVE).0.unwrap()), [ItemState::Synced]);
}

#[test]
fn two_writers_the_later_one_sends_nothing_and_may_load() {
    let (server, a) = world();
    a.save(MEMO, b"base");
    a.run();
    let b = Device::new(&server);
    b.run();
    assert_eq!(b.read(MEMO), b"base");
    a.save(MEMO, b"from a");
    a.run();
    // b has not changed anything: newer, not loaded by itself.
    assert_eq!(states(&b.run()), [Newer]);
    assert_eq!(b.read(MEMO), b"base");
    b.save(MEMO, b"from b");
    assert_eq!(states(&b.sync().status().unwrap()), [Conflict]);
    // Something else of b still goes out.
    b.save(YOTEI, b"plans");
    let mut r = b.run();
    r.items.sort_by(|x, y| x.app.cmp(&y.app));
    assert_eq!(states(&r), [Conflict, Synced]);
    assert_eq!(b.read(MEMO), b"from b");
    assert_eq!(states(&a.run()).len(), 2);
    assert_eq!((a.read(MEMO), a.read(YOTEI)), (b"from a".to_vec(), b"plans".to_vec()));
    let id = r.items[0].id.clone();
    assert!(b.sync().load(&id).unwrap().items.iter().all(|i| i.state == Synced));
    // The app notices that this is not what it saved, and asks the person.
    assert_eq!(b.open(MEMO, 1).map(drop).unwrap_err().code, "history-split");
    let (mut store, data) = Store::open_replaced(&mut AppHost(AsApp { host: b.host.clone(), app: MEMO }), MEMO, FILE, key(1), &b.dir.join(format!("{MEMO}.seen"))).unwrap();
    assert_eq!(data, b"from a");
    store.save(&mut AppHost(AsApp { host: b.host.clone(), app: MEMO }), b"from a and b", 2).unwrap();
    assert!(b.run().items.iter().all(|i| i.state == Synced));
}

#[test]
fn losing_the_race_for_the_commit_is_noticed_and_not_repaired_silently() {
    let (server, a) = world();
    a.save(MEMO, b"base");
    a.run();
    let b = Rc::new(Device::new(&server));
    b.run();
    b.save(MEMO, b"from b");
    a.save(MEMO, b"from a");
    // b commits between a's last look and a's commit.
    let (first, other) = (b.clone(), Rc::new(RefCell::new(Server::default())));
    server.borrow_mut().before_commit = Some(Box::new(move |s| {
        std::mem::swap(s, &mut other.borrow_mut());
        let b = first.sync_as(Some(account()));
        let mut b = Sync::new(&first.dir, Some(account()), b.local.clone(), Wire { server: other.clone(), consent: first.consent.clone() });
        b.run().unwrap();
        std::mem::swap(s, &mut other.borrow_mut());
    }));
    assert_eq!(states(&a.run()), [Conflict]);
    assert_eq!(server.borrow().commits.len(), 2);
    assert_eq!((a.read(MEMO), b.read(MEMO)), (b"from a".to_vec(), b"from b".to_vec()));
}

/// Runs `work` with the connection broken at every request in turn, until a run needs no more.
fn every_break(work: impl Fn(&Shared<Server>, &dyn Fn(&Device))) {
    for seen in [false, true] {
        for at in 0.. {
            let server = Rc::new(RefCell::new(Server { limit: 100 << 20, ..Server::default() }));
            let whole = RefCell::new(false);
            work(&server, &|d| {
                server.borrow_mut().cut = Some((at, seen));
                if let Err(e) = d.sync().run() { assert_eq!(e.code, "offline") }
                *whole.borrow_mut() = server.borrow_mut().cut.take().is_some();
            });
            if whole.into_inner() { break }
            assert!(at < 30);
        }
    }
}
#[test]
fn a_break_at_any_request_loses_nothing_and_commits_once() {
    every_break(|server, broken| {
        let a = Device::new(server);
        a.save(MEMO, b"newer");
        broken(&a);
        assert_eq!(states(&a.run()), [Synced]);
        assert_eq!(server.borrow().commits.len(), 1);
        assert_eq!(a.read(MEMO), b"newer");
    });
}
#[test]
fn a_break_while_restoring_leaves_all_or_nothing() {
    let made = Rc::new(RefCell::new(Server { limit: 100 << 20, ..Server::default() }));
    let a = Device::new(&made);
    a.save(MEMO, b"newer");
    a.run();
    every_break(|server, broken| {
        (server.borrow_mut().commits, server.borrow_mut().objects) = (made.borrow().commits.clone(), made.borrow().objects.clone());
        let b = Device::new(server);
        broken(&b);
        b.run();
        assert_eq!(b.read(MEMO), b"newer");
    });
}

#[test]
fn a_missing_or_changed_object_brings_nothing_back_and_is_not_overwritten() {
    let (server, a) = world();
    a.save(MEMO, b"base");
    a.run();
    let objects = server.borrow().objects.clone();
    let manifest = manifest_id(server.borrow().commits[0]["root"].as_str().unwrap());
    for id in objects.keys() {
        let mut changed = objects[id].clone();
        let n = changed.len() / 2;
        changed[n] ^= 1;
        for (damage, code) in [(None, "content-missing"), (Some(changed), "content-changed")] {
            match damage { Some(d) => server.borrow_mut().objects.insert(id.clone(), d), None => server.borrow_mut().objects.remove(id) };
            let b = Device::new(&server);
            if *id == manifest {
                assert_eq!(failed(b.sync().run()), code);
            } else {
                let r = b.run();
                assert_eq!((states(&r), r.items[0].problem.as_deref()), (vec![Failed], Some(code)));
            }
            assert!(!Store::has_content(&mut AppHost(AsApp { host: b.host.clone(), app: MEMO })).unwrap());
            assert_eq!(server.borrow().commits.len(), 1);
            server.borrow_mut().objects = objects.clone();
            b.run();
            assert_eq!(b.read(MEMO), b"base");
        }
    }
}

#[test]
fn a_server_that_goes_back_or_shows_another_history_stops_the_sync() {
    let (server, a) = world();
    for text in [b"one", b"two"] { a.save(MEMO, text); a.run(); }
    let kept = server.borrow().commits.clone();
    server.borrow_mut().commits.pop();
    a.save(MEMO, b"six");
    assert_eq!(failed(a.sync().run()), "rolled-back");
    server.borrow_mut().commits.clear();
    assert_eq!(failed(a.sync().run()), "rolled-back");
    // The same account, another second commit.
    server.borrow_mut().commits = kept[..1].to_vec();
    let c = Device::new(&server);
    c.run();
    c.save(MEMO, b"another two");
    c.run();
    c.save(MEMO, b"another three");
    c.run();
    let before = server.borrow().commits.len();
    assert_eq!(failed(a.sync().run()), "history-split");
    assert_eq!(server.borrow().commits.len(), before);
    assert_eq!(a.sync().status().unwrap().problem.as_deref(), Some("history-split"));
    // A commit that this account never signed.
    server.borrow_mut().commits[2]["sig"] = json!("0".repeat(128));
    assert_eq!(failed(c.sync().run()), "content-changed");
}

#[test]
fn above_the_limit_nothing_is_uploaded_and_everything_can_be_read() {
    let (server, a) = world();
    a.save(MEMO, b"small");
    a.run();
    let used = server.borrow().used;
    server.borrow_mut().limit = used + 1000;
    a.save(YOTEI, &[7; 5000]);
    let objects = server.borrow().objects.len();
    assert_eq!(failed(a.sync().run()), "limit-reached");
    assert_eq!(server.borrow().objects.len(), objects);
    assert_eq!(a.read(YOTEI), [7; 5000]);
    let b = Device::new(&server);
    b.run();
    assert_eq!(b.read(MEMO), b"small");
    server.borrow_mut().limit = 100 << 20;
    assert_eq!(states(&a.run()), [Synced, Synced]);
}

#[test]
fn only_new_blocks_travel_and_old_packs_are_left_behind() {
    let (server, a) = world();
    let mut data: Vec<u8> = (0..700_000u32).map(|i| (i.wrapping_mul(2_654_435_761) >> 13) as u8).collect();
    a.save(MEMO, &data);
    a.run();
    let first = server.borrow().used;
    assert!(first > 700_000);
    // Enough changes for the packs of the first ones to be written again and dropped.
    for i in 0..6 {
        *data.last_mut().unwrap() = i;
        a.save(MEMO, &data);
        a.run();
    }
    let sent: usize = server.borrow().log.iter().filter(|r| r.0 == "PUT").map(|r| r.3.len()).sum();
    assert!(sent < 4 * first as usize, "{sent} bytes for 6 small changes of {first}");
    assert!(server.borrow().used < 3 * first);
    let b = Device::new(&server);
    b.run();
    assert_eq!(b.read(MEMO), data);
}

#[test]
fn a_server_that_takes_few_requests_at_a_time_is_waited_for() {
    let (server, a) = world();
    server.borrow_mut().rate = Some((2, 2));
    a.save(MEMO, b"one");
    a.save(YOTEI, b"two");
    assert_eq!(states(&a.run()), [Synced, Synced]);
    let b = Device::new(&server);
    let before = server.borrow().waits;
    assert_eq!(states(&b.run()), [Synced, Synced]);
    assert!(server.borrow().waits > before);
    assert_eq!((b.read(MEMO), b.read(YOTEI)), (b"one".to_vec(), b"two".to_vec()));
    // One that never takes a request again is given up for now. Nothing is lost.
    server.borrow_mut().rate = Some((0, 0));
    b.save(MEMO, b"three");
    assert_eq!(failed(b.sync().run()), "busy");
    server.borrow_mut().rate = None;
    assert_eq!(states(&b.run()), [Synced, Synced]);
}

#[test]
fn another_account_is_refused_and_a_damaged_record_stops() {
    let (_server, a) = world();
    assert_eq!(a.sync().sign_in(AccountKey::from_bytes(&[6; 32]).unwrap()).unwrap_err().code, "other-account");
    assert_eq!(failed(a.sync_as(Some(AccountKey::from_bytes(&[6; 32]).unwrap())).run()), "other-account");
    assert_eq!(failed(a.sync_as(None).run()), "not-signed-in");
    std::fs::write(a.dir.join("sync-state.v1.json"), b"{").unwrap();
    assert_eq!(failed(a.sync().run()), "state-unreadable");
}

#[test]
fn an_app_cannot_use_the_requests_of_the_sync() {
    let (_server, a) = world();
    a.save(MEMO, b"mine");
    let ask = |v: Value| { let (r, _) = AsSync(a.host.clone()).call(&v.to_string(), &[]).unwrap(); serde_json::from_str::<Value>(&r).unwrap() };
    let space = ask(json!({ "v": 1, "op": "spaces" }))["spaces"][0].clone();
    let mut yotei = AsApp { host: a.host.clone(), app: YOTEI };
    for op in ["spaces", "adopt", "adopt-block"] {
        let request = json!({ "v": 1, "op": op, "space": space["id"], "app": MEMO, "signed": space["signed"], "replace": true, "requestId": "ab".repeat(16) });
        let answer: Value = serde_json::from_str(&yotei.call(&request.to_string(), &[]).unwrap().0).unwrap();
        assert_eq!(answer["code"], "version-unsupported");
    }
    // The signature names the app, so the sync cannot put one app's content into another one's place.
    let b = Device::new(&a.server);
    let cid = space["signed"]["cids"][0].clone();
    let get = json!({ "v": 1, "op": "get", "space": space["id"], "cid": cid });
    assert!(!AsSync(a.host.clone()).call(&get.to_string(), &[]).unwrap().1.is_empty());
    let mut forged = space["signed"].clone();
    forged["body"]["epoch"] = json!(9);
    for (app, signed) in [(YOTEI, space["signed"].clone()), (MEMO, forged)] {
        for c in ["cids", "content"].iter().flat_map(|k| signed[k].as_array().unwrap().clone()) {
            let bytes = AsSync(a.host.clone()).call(&json!({ "v": 1, "op": "get", "space": space["id"], "cid": c }).to_string(), &[]).unwrap().1;
            AsSync(b.host.clone()).call(&json!({ "v": 1, "op": "adopt-block", "space": "0123456789abcdef0123456789abcdef", "app": app, "requestId": sha(c.as_str().unwrap().as_bytes()), "cid": c }).to_string(), &bytes).unwrap();
        }
        let request = json!({ "v": 1, "op": "adopt", "space": "0123456789abcdef0123456789abcdef", "app": app, "requestId": sha(app.as_bytes()), "signed": signed, "replace": false });
        let answer: Value = serde_json::from_str(&AsSync(b.host.clone()).call(&request.to_string(), &[]).unwrap().0).unwrap();
        assert_eq!(answer["code"], "closure-bad-signature");
    }
}
