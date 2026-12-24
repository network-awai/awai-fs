//! A storage host in this process, reached the way an app reaches it, plus ways to misbehave.
#![allow(dead_code)]
use awai_app_store::{Closure, Head, Host, HostError, RecoveryKey, Remote, Store, Transport};
use awai_disk_host::{handle, Caller, Options, Service};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

pub const MEMO: &str = "network.awai.memo";
pub const FILE: &str = "memo/journal.json";

pub struct Temp(pub PathBuf);
impl Temp {
    pub fn new() -> Self {
        static N: AtomicU32 = AtomicU32::new(0);
        let base = std::env::var_os("AWAI_HOST_TEST_DIR").map_or_else(std::env::temp_dir, PathBuf::from);
        let dir = base.join(format!("awai-store-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }
    pub fn seen(&self) -> PathBuf {
        self.0.join("seen.json")
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub struct Direct {
    pub service: Service,
    pub client: String,
    pub app: String,
    quota: u64,
    /// Answers that get lost after the host has done the work.
    pub lose: u32,
}
/// The filesystem of a CI container is tmpfs, so logic tests state a type. `processes.rs` uses the real one.
pub fn options(root: &Path) -> Options {
    let mut o = Options::new(&root.join("host"), 0);
    o.fs_type = Some("ext4".into());
    o
}
impl Direct {
    pub fn open(root: &Path) -> Self {
        Self::with(options(root), MEMO, 64 << 20)
    }
    pub fn with(o: Options, app: &str, quota: u64) -> Self {
        let service = Service::open(o).unwrap();
        let client = service.register(app, &format!("{app}\nsigner"), quota).unwrap().id;
        Direct { service, client, app: app.into(), quota, lose: 0 }
    }
}
impl Transport for Direct {
    fn call(&mut self, request: &str, bytes: &[u8]) -> Result<(String, Vec<u8>), String> {
        let answer = handle(&mut self.service, &Caller { app: &self.app, signer: "signer", quota: self.quota }, request, bytes);
        if self.lose > 0 {
            self.lose -= 1;
            return Err("the answer was lost".into());
        }
        Ok(answer)
    }
}
impl Host for Direct {
    fn head(&mut self) -> Result<Option<Head>, HostError> { Remote(self).head() }
    fn members(&mut self) -> Result<BTreeSet<String>, HostError> { Remote(self).members() }
    fn get(&mut self, cid: &str) -> Result<Vec<u8>, HostError> { Remote(self).get(cid) }
    fn put(&mut self, request: &str, cid: &str, bytes: &[u8]) -> Result<(), HostError> { Remote(self).put(request, cid, bytes) }
    fn set_closure(&mut self, request: &str, c: &Closure) -> Result<(), HostError> { Remote(self).set_closure(request, c) }
    fn forget(&mut self, request: &str, cids: &BTreeSet<String>) -> Result<(), HostError> { Remote(self).forget(request, cids) }
}
pub fn key(n: u8) -> RecoveryKey {
    RecoveryKey::from_bytes(&[n; 32]).unwrap()
}
pub fn open(host: &mut dyn Host, t: &Temp) -> awai_app_store::Result<(Store, Option<Vec<u8>>, awai_app_store::Trust)> {
    Store::open(host, MEMO, FILE, key(1), &t.seen())
}
pub fn copy_dir(from: &Path, to: &Path) {
    let _ = std::fs::remove_dir_all(to);
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        if e.file_type().unwrap().is_dir() { copy_dir(&e.path(), &to.join(e.file_name())) } else { std::fs::copy(e.path(), to.join(e.file_name())).map(|_| ()).unwrap() }
    }
}
pub fn files(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir).unwrap().flat_map(|e| { let p = e.unwrap().path(); if p.is_dir() { files(&p) } else { vec![p] } }).collect()
}
