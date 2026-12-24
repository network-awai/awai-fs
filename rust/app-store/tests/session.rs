//! What an app sees when the storage appears, disappears, is emptied or keeps content of an earlier
//! installation.
mod common;
use awai_app_store::{Error, KeyBox, Link, Opened, Place, RecoveryKey, Session, Transport, Trust};
use common::*;
use std::cell::RefCell;
use std::rc::Rc;

/// The device: a storage host that can be missing or unreachable, and the key the app has kept.
#[derive(Clone)]
struct Device(Rc<RefCell<State>>);
struct State {
    dir: Temp,
    host: Option<Direct>,
    down: bool,
    key: Option<[u8; 32]>,
}
impl Device {
    fn new(installed: bool) -> Self {
        let dir = Temp::new();
        let host = installed.then(|| Direct::open(&dir.0));
        Device(Rc::new(RefCell::new(State { dir, host, down: false, key: None })))
    }
    fn app(&self) -> Session<Device, Device> {
        Session::new(MEMO, FILE, self.0.borrow().dir.seen(), self.clone(), self.clone())
    }
    fn uninstall_storage(&self) {
        let mut s = self.0.borrow_mut();
        s.host = None;
        let _ = std::fs::remove_dir_all(s.dir.0.join("host"));
    }
    fn install_storage(&self) {
        let mut s = self.0.borrow_mut();
        s.host = Some(Direct::open(&s.dir.0));
    }
    fn reinstall_app(&self) {
        let mut s = self.0.borrow_mut();
        s.key = None;
        let _ = std::fs::remove_file(s.dir.seen());
    }
}
impl Transport for Device {
    fn call(&mut self, request: &str, bytes: &[u8]) -> Result<(String, Vec<u8>), String> {
        let mut s = self.0.borrow_mut();
        if s.down { return Err("no answer".into()) }
        s.host.as_mut().ok_or("not installed")?.call(request, bytes)
    }
}
impl Link for Device {
    fn installed(&mut self) -> bool { self.0.borrow().host.is_some() }
}
impl KeyBox for Device {
    fn load(&mut self) -> awai_app_store::Result<Option<RecoveryKey>> { self.0.borrow().key.map(|k| RecoveryKey::from_bytes(&k)).transpose() }
    fn keep(&mut self, key: &RecoveryKey) -> awai_app_store::Result<()> { self.0.borrow_mut().key = Some(*key.as_bytes()); Ok(()) }
}
fn code<T: std::fmt::Debug>(r: Result<T, Error>) -> &'static str { r.unwrap_err().code }
fn any(_: &[u8]) -> bool { true }
const SAVED: Place = Place::Storage(Trust::FirstUse);

#[test]
fn without_a_storage_the_app_keeps_its_own_file() {
    let d = Device::new(false);
    let mut app = d.app();
    assert_eq!(app.open(true).unwrap(), Opened::Own);
    assert_eq!(app.save(true, b"a", 1, any).unwrap(), Place::Own);
    assert!(d.0.borrow().key.is_none(), "no key for a storage that does not exist");
    // It is installed later: the next save moves the file.
    d.install_storage();
    assert_eq!(app.save(true, b"ab", 2, any).unwrap(), SAVED);
    assert_eq!(d.app().open(true).unwrap(), Opened::Storage(b"ab".into(), Trust::Continues));
}

#[test]
fn after_the_move_the_old_file_is_never_used_again() {
    let d = Device::new(true);
    d.app().save(true, b"a", 1, any).unwrap();
    d.0.borrow_mut().down = true;
    assert_eq!(code(d.app().open(true)), "unavailable");
    assert_eq!(code(d.app().save(true, b"ab", 2, any)), "unavailable");
    d.0.borrow_mut().down = false;
    d.uninstall_storage();
    assert_eq!(code(d.app().open(true)), "storage-missing");
    assert_eq!(code(d.app().save(true, b"ab", 2, any)), "storage-missing");
    // Installed again, but empty: the app has seen more than that.
    d.install_storage();
    assert_eq!(code(d.app().open(true)), "rolled-back");
    assert_eq!(code(d.app().save(true, b"ab", 2, any)), "rolled-back");
}

#[test]
fn an_unreachable_storage_does_not_stop_an_app_that_never_used_it() {
    let d = Device::new(true);
    d.0.borrow_mut().down = true;
    let mut app = d.app();
    assert_eq!(app.open(true).unwrap(), Opened::Own);
    assert_eq!(app.save(true, b"a", 1, any).unwrap(), Place::Own);
    assert!(d.0.borrow().key.is_none());
    // With no file of its own the app cannot say that there is nothing.
    assert_eq!(code(d.app().open(false)), "unavailable");
}

#[test]
fn a_first_save_that_failed_leaves_the_own_file_in_charge() {
    let d = Device::new(true);
    struct NoSpace(Device);
    impl KeyBox for NoSpace {
        fn load(&mut self) -> awai_app_store::Result<Option<RecoveryKey>> { self.0.load() }
        fn keep(&mut self, key: &RecoveryKey) -> awai_app_store::Result<()> { self.0.keep(key)?; self.0 .0.borrow_mut().down = true; Ok(()) }
    }
    let mut app = Session::new(MEMO, FILE, d.0.borrow().dir.seen(), d.clone(), NoSpace(d.clone()));
    assert_eq!(code(app.save(true, b"a", 1, any)), "unavailable");
    d.0.borrow_mut().down = false;
    assert_eq!(d.app().open(true).unwrap(), Opened::Own, "the key exists, the content does not");
    assert_eq!(d.app().save(true, b"ab", 2, any).unwrap(), SAVED);
}

#[test]
fn a_reinstalled_app_opens_its_content_with_the_recovery_key() {
    let d = Device::new(true);
    d.app().save(false, b"a", 1, any).unwrap();
    let written = d.app().key_text().unwrap().unwrap().to_string();
    d.reinstall_app();
    let mut app = d.app();
    assert_eq!(code(app.open(false)), "needs-key");
    assert_eq!(code(app.save(false, b"b", 2, any)), "needs-key");
    assert_eq!(code(app.unlock(key(2))), "wrong-key");
    assert!(d.0.borrow().key.is_none(), "a wrong key is not kept");
    // Someone who has lost the key can go on with a file of the app's own.
    assert_eq!(app.open(true).unwrap(), Opened::Own);
    assert_eq!(app.save(true, b"b", 2, any).unwrap(), Place::Own);
    assert_eq!(app.unlock(RecoveryKey::parse(&written).unwrap()).unwrap(), b"a");
    assert_eq!(d.app().open(false).unwrap(), Opened::Storage(b"a".into(), Trust::Continues));
}

#[test]
fn a_change_that_would_lose_something_is_refused() {
    let d = Device::new(true);
    let mut app = d.app();
    app.save(false, b"ab", 1, any).unwrap();
    let longer = |new: &'static [u8]| move |old: &[u8]| new.starts_with(old);
    assert_eq!(code(app.save(false, b"ac", 2, longer(b"ac"))), "history-split");
    app.save(false, b"abc", 2, longer(b"abc")).unwrap();
    // A second window saves in between.
    d.app().save(false, b"abcd", 3, any).unwrap();
    assert_eq!(code(app.save(false, b"abcx", 4, longer(b"abcx"))), "base-epoch-stale");
    assert_eq!(code(app.save(false, b"abcx", 4, longer(b"abcx"))), "history-split");
    assert_eq!(d.app().open(false).unwrap(), Opened::Storage(b"abcd".into(), Trust::Continues));
}

#[test]
fn a_backup_opens_on_another_device_with_the_key() {
    let (a, b) = (Device::new(true), Device::new(true));
    let mut app = a.app();
    assert_eq!(code(app.backup()), "nothing-saved");
    app.save(false, b"from a", 1, any).unwrap();
    assert!(app.usage().unwrap().0 > 0);
    let (file, written) = (app.backup().unwrap(), app.key_text().unwrap().unwrap().to_string());
    let right = RecoveryKey::parse(&written).unwrap();
    let mut other = b.app();
    assert_eq!(code(other.restore(key(9), &file, false)), "wrong-key");
    assert!(b.0.borrow().key.is_none() && !other.storage_has_content().unwrap());
    assert_eq!(other.restore(right, &file, false).unwrap(), b"from a");
    assert_eq!(b.app().open(false).unwrap(), Opened::Storage(b"from a".into(), Trust::Continues));
    assert_eq!(code(b.app().restore(RecoveryKey::parse(&written).unwrap(), &file, false)), "not-empty");
}

#[test]
fn another_devices_version_opens_only_after_a_person_accepts_it() {
    for (saves, refused) in [(1, "history-split"), (2, "rolled-back")] {
        // Two devices of one person, and the storage of the first one now holds what the second has saved.
        let (a, b) = (Device::new(true), Device::new(true));
        a.app().save(false, b"a1", 1, any).unwrap();
        if saves == 2 { a.app().save(false, b"a2", 2, any).unwrap(); }
        b.0.borrow_mut().key = a.0.borrow().key;
        b.app().save(false, b"b1", 3, any).unwrap();
        a.0.borrow_mut().host = b.0.borrow_mut().host.take();
        let mut app = a.app();
        assert_eq!(code(app.open(false)), refused);
        assert_eq!(code(app.save(false, b"a3", 4, any)), refused, "no save before the choice");
        // With another key nothing opens, and what this device has seen stays as it was.
        let right = a.0.borrow().key;
        a.0.borrow_mut().key = Some([9; 32]);
        assert_eq!(code(a.app().accept_stored()), "wrong-key");
        a.0.borrow_mut().key = right;
        assert_eq!(code(a.app().open(false)), refused);
        assert_eq!(app.accept_stored().unwrap(), b"b1");
        app.save(false, b"b2", 5, any).unwrap();
        assert_eq!(a.app().open(false).unwrap(), Opened::Storage(b"b2".into(), Trust::Continues));
    }
}
