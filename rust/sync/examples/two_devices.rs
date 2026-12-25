//! Two devices of one account save the same volume at the same moment, over a live server (AWAI-4133).
//!
//!   cargo run --example two_devices -- key FILE                          makes the made-up account, prints its volume
//!   cargo run --example two_devices -- run FILE ORIGIN ROUNDS [HEADER]   HEADER picks a Worker version, "Name: value"
//!
//! Each device is the real sync with its own storage host. The two commits of a round are held back until both
//! are ready, and leave together. Everything else is paced, because the server takes ten requests in ten seconds.
use awai_app_store::{RecoveryKey, Remote as AppHost, Store, Transport};
use awai_disk_host::{handle, handle_sync, Caller, Options, Service};
use awai_volume_sync::{text, AccountKey, ItemState, Net, Report, Sync};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::rc::Rc;
use std::sync::{Arc, Barrier, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const APP: &str = "network.awai.memo";
const FILE: &str = "journal.json";
const QUOTA: u64 = 64 << 20;

fn millis() -> u128 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() }
fn pause(seconds: u64) { std::thread::sleep(Duration::from_secs(seconds)) }

/// What both devices share: the way to the server, and nothing of what they keep.
struct Shared { origin: String, header: Option<String>, pace: Mutex<Instant>, meet: Barrier, said: Mutex<Vec<(usize, Value)>> }
impl Shared {
    fn request(&self, method: &str, path: &str, auth: Option<&str>, body: &[u8]) -> Result<(u16, Vec<u8>), String> {
        let mut c = Command::new("curl");
        c.args(["-sS", "-m", "60", "-X", method, "-w", "\n%{http_code}"]);
        for h in self.header.iter().cloned().chain(auth.map(|a| format!("Awai-Volume-Auth: {a}"))) { c.args(["-H", &h]); }
        if method != "GET" { c.args(["-H", "Content-Type: application/octet-stream", "--data-binary", "@-"]); }
        let mut child = c.arg(format!("{}{path}", self.origin)).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
        child.stdin.take().unwrap().write_all(body).map_err(|e| e.to_string())?;
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned()) }
        let at = out.stdout.iter().rposition(|b| *b == b'\n').ok_or("no status")?;
        let status = String::from_utf8_lossy(&out.stdout[at + 1..]).parse().map_err(|_| "no status")?;
        Ok((status, out.stdout[..at].to_vec()))
    }
    fn turn(&self) {
        let mut next = self.pace.lock().unwrap();
        std::thread::sleep(next.saturating_duration_since(Instant::now()));
        *next = Instant::now() + Duration::from_millis(1100);
    }
}
#[derive(Clone)]
struct Wire { shared: Arc<Shared>, race: Rc<RefCell<bool>>, commits: Rc<RefCell<Vec<Value>>> }
impl Net for Wire {
    fn allowed(&mut self) -> bool { true }
    fn now(&mut self) -> u64 { (millis() / 1000) as u64 }
    fn wait(&mut self, seconds: u64) { pause(seconds) }
    fn send(&mut self, method: &str, path: &str, auth: Option<&str>, body: &[u8]) -> Result<(u16, Vec<u8>), String> {
        if method != "POST" {
            self.shared.turn();
            return self.shared.request(method, path, auth, body);
        }
        if self.race.replace(false) {
            // Quiet for longer than the server's window, then both at once.
            self.shared.meet.wait();
            pause(11);
            self.shared.meet.wait();
        } else {
            self.shared.turn();
        }
        let sent = millis();
        let answer = self.shared.request(method, path, auth, body);
        let (status, said) = match &answer { Ok((s, b)) => (*s, serde_json::from_slice::<Value>(b).unwrap_or_default()["error"].clone()), Err(e) => (0, json!(e)) };
        self.commits.borrow_mut().push(json!({ "sentAt": sent as u64, "milliseconds": (millis() - sent) as u64, "status": status, "error": said }));
        answer
    }
}
#[derive(Clone)]
struct Host { host: Rc<RefCell<Service>>, sync: bool }
impl Transport for Host {
    fn call(&mut self, request: &str, bytes: &[u8]) -> Result<(String, Vec<u8>), String> {
        let host = &mut self.host.borrow_mut();
        Ok(if self.sync { handle_sync(host, QUOTA, request, bytes) } else { handle(host, &Caller { app: APP, signer: "signer", quota: QUOTA }, request, bytes) })
    }
}
struct Device { dir: PathBuf, host: Rc<RefCell<Service>>, wire: Wire, key: AccountKey, recovery: [u8; 32] }
impl Device {
    fn new(dir: &Path, shared: &Arc<Shared>, key: AccountKey, recovery: [u8; 32]) -> Self {
        std::fs::create_dir_all(dir).unwrap();
        let mut o = Options::new(&dir.join("host"), 0);
        // The program checks the rules between two devices, not what a disk does after a power cut.
        o.fs_type = Some("ext4".into());
        let wire = Wire { shared: shared.clone(), race: Default::default(), commits: Default::default() };
        let d = Device { dir: dir.into(), host: Rc::new(RefCell::new(Service::open(o).unwrap())), wire, key, recovery };
        d.sync(false).sign_in(d.key.clone()).unwrap();
        d
    }
    fn sync(&self, signed_in: bool) -> Sync<Host, Wire> {
        Sync::new(&self.dir, signed_in.then(|| self.key.clone()), Host { host: self.host.clone(), sync: true }, self.wire.clone())
    }
    fn app(&self) -> AppHost<Host> { AppHost(Host { host: self.host.clone(), sync: false }) }
    /// The file as the app sees it. True: it is not what the app saved last, and it had to ask.
    fn open(&self) -> (Store, Option<Vec<u8>>, bool) {
        let seen = self.dir.join("seen");
        let key = || RecoveryKey::from_bytes(&self.recovery).unwrap();
        match Store::open(&mut self.app(), APP, FILE, key(), &seen) {
            Ok((store, data, _)) => (store, data, false),
            Err(e) if e.code == "history-split" => {
                let (store, data) = Store::open_replaced(&mut self.app(), APP, FILE, key(), &seen).unwrap();
                (store, Some(data), true)
            }
            Err(e) => panic!("{}", e.code),
        }
    }
    fn save(&self, data: &str) { self.open().0.save(&mut self.app(), data.as_bytes(), 1).unwrap(); }
    fn read(&self) -> String { String::from_utf8(self.open().1.unwrap_or_default()).unwrap() }
    /// A run as the app does it: when the server is busy with somebody else's commit, the same again after 5 seconds.
    fn run(&self, reasons: &mut Vec<String>) -> Report {
        for _ in 0..12 {
            match self.sync(true).run() {
                Ok(r) => return r,
                Err(e) if matches!(e.code, "busy" | "offline") => { reasons.push(e.code.into()); pause(5) }
                Err(e) => panic!("{} {}", e.code, e.detail),
            }
        }
        panic!("busy for a minute")
    }
}
fn device(me: usize, dir: &Path, shared: Arc<Shared>, key: AccountKey, recovery: [u8; 32], rounds: usize) {
    let d = Device::new(dir, &shared, key, recovery);
    let name = ["A", "B"][me];
    let meet = || { shared.meet.wait(); };
    if me == 0 { d.save("base"); d.run(&mut vec![]); }
    meet();
    if me == 1 { d.run(&mut vec![]); assert_eq!(d.read(), "base"); }
    meet();
    for round in 1..=rounds {
        let mine = format!("round {round}, written on {name}");
        d.save(&mine);
        d.wire.commits.borrow_mut().clear();
        d.wire.race.replace(true);
        let mut reasons = vec![];
        let r = d.run(&mut reasons);
        assert_eq!(r.items.len(), 1);
        let (id, state) = (r.items[0].id.clone(), r.items[0].state);
        assert_eq!(d.read(), mine, "nothing on the device was replaced");
        meet();
        let mut told = json!({ "device": name, "state": state, "commits": d.wire.commits.borrow().clone() });
        let words = |code: &str| json!({ "code": code, "en": text(code, false), "ja": text(code, true) });
        told["reasons"] = reasons.iter().map(|c| words(c)).collect();
        match state {
            ItemState::Synced => meet(),
            ItemState::Conflict => {
                assert!(d.sync(true).load(&id).unwrap().items.iter().all(|i| i.state == ItemState::Synced));
                let (_, data, asked) = d.open();
                let theirs = String::from_utf8(data.unwrap()).unwrap();
                assert_eq!(theirs, format!("round {round}, written on {}", ["B", "A"][me]), "the first one's text is on the server");
                let both = format!("{theirs}; then {mine}");
                d.save(&both);
                assert!(d.run(&mut vec![]).items.iter().all(|i| i.state == ItemState::Synced));
                told["loaded"] = json!(theirs);
                told["appAsked"] = json!(asked);
                told["savedAfterwards"] = json!(both);
                meet();
            }
            other => panic!("{other:?}"),
        }
        if state == ItemState::Synced {
            assert_eq!(d.run(&mut vec![]).items[0].state, ItemState::Newer);
            assert_eq!(d.read(), mine);
            d.sync(true).load(&id).unwrap();
            told["loaded"] = json!(d.read());
        }
        shared.said.lock().unwrap().push((round, told));
        meet();
    }
}
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let file = Path::new(&args[1]);
    if args[0] == "key" {
        let key = AccountKey::generate().unwrap();
        std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(file).unwrap().write_all(key.as_bytes()).unwrap();
        println!("{}", key.volume());
        return;
    }
    let bytes = std::fs::read(file).unwrap();
    let account = || AccountKey::from_bytes(&bytes).unwrap();
    let recovery = *AccountKey::generate().unwrap().as_bytes();
    let rounds: usize = args[3].parse().unwrap();
    let shared = Arc::new(Shared { origin: args[2].clone(), header: args.get(4).cloned(), pace: Mutex::new(Instant::now()), meet: Barrier::new(2), said: Mutex::default() });
    let root = file.with_extension("devices");
    let threads: Vec<_> = (0..2).map(|me| {
        let (dir, shared, key) = (root.join(["a", "b"][me]), shared.clone(), account());
        // A device that fails would leave the other one waiting for ever.
        std::thread::spawn(move || if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| device(me, &dir, shared, key, recovery, rounds))).is_err() { std::process::exit(1) })
    }).collect();
    for t in threads { t.join().unwrap(); }

    // The server's own record, read by nobody's sync: one unbroken chain.
    let volume = account().volume();
    let (mut chain, mut last) = (vec![], Value::Null);
    loop {
        shared.turn();
        let (status, body) = shared.request("GET", &format!("/awai-drive/v1/volumes/{volume}/commits/{}", chain.len() + 1), None, &[]).unwrap();
        if status != 200 { break }
        let c: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(c["commit"]["base"], last, "commit {} continues the one before", chain.len() + 1);
        last = c["digest"].clone();
        chain.push(last.clone());
    }
    let said = shared.said.lock().unwrap();
    let list: Vec<Value> = (1..=rounds).map(|n| {
        let two: Vec<&Value> = said.iter().filter(|s| s.0 == n).map(|s| &s.1).collect();
        let first: Vec<&Value> = two.iter().filter(|t| t["state"] == "synced").map(|t| &t["device"]).collect();
        assert_eq!((two.len(), first.len()), (2, 1), "exactly one is first in round {n}");
        let at = |i: usize| two[i]["commits"][0]["sentAt"].as_u64().unwrap();
        json!({ "round": n, "first": first[0], "millisecondsApart": at(0).abs_diff(at(1)), "devices": two })
    }).collect();
    assert_eq!(chain.len(), 1 + 2 * rounds, "one commit at the start, two in each round");
    println!("{}", serde_json::to_string_pretty(&json!({ "volume": volume, "rounds": list, "commits": chain.len(), "chain": "unbroken" })).unwrap());
}
