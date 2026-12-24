//! Real processes on the real filesystem: the host dies at a chosen point, or two hosts want one volume.
mod common;
use common::*;
use std::process::Command;

fn child(name: &str, t: &Temp, point: &str) -> std::process::Output {
    Command::new(std::env::current_exe().unwrap()).args(["--exact", name, "--nocapture", "--ignored"]).env("AWAI_CHILD", &t.0).env("AWAI_POINT", point).output().unwrap()
}
/// tmpfs keeps nothing over a power cut, and the host refuses to write there.
fn durable(t: &Temp) -> bool {
    let mut host = Direct::with(awai_disk_host::Options::new(&t.0.join("probe"), 0), MEMO, 1 << 20);
    let ok = host.service.grade() == 'A';
    if !ok {
        assert_eq!(host.service.status().unwrap().0.name(), "read-only");
        assert_ne!(std::env::var("AWAI_REQUIRE_DURABLE").as_deref(), Ok("1"), "set AWAI_HOST_TEST_DIR to a directory on a journaled filesystem");
        eprintln!("skipped: no journaled filesystem at {}", t.0.display());
    }
    ok
}

#[test]
#[ignore = "started by the tests below"]
fn host_that_dies() {
    let Some(dir) = std::env::var_os("AWAI_CHILD") else { return };
    let t = std::mem::ManuallyDrop::new(Temp(dir.into()));
    let point = std::env::var("AWAI_POINT").unwrap();
    let mut o = awai_disk_host::Options::new(&t.0.join("host"), 0);
    let counter = std::sync::atomic::AtomicI32::new(7); // inside the second save
    let at = point.clone();
    o.fault = Some(Box::new(move |p| {
        if p == at && counter.fetch_sub(1, std::sync::atomic::Ordering::SeqCst) == 0 {
            die();
        }
        Ok(())
    }));
    let mut host = Direct::with(o, MEMO, 1 << 24);
    let (mut store, ..) = open(&mut host, &t).unwrap();
    for i in 1..100u32 {
        store.save(&mut host, format!("note {i} {}", "x".repeat(600)).as_bytes(), 1).unwrap();
        println!("SAVED {i}");
        if point == "after-save" && i == 3 {
            die();
        }
    }
}
fn die() {
    extern "C" {
        fn getpid() -> i32;
        fn kill(pid: i32, signal: i32) -> i32;
    }
    // SAFETY: SIGKILL ends this process at once, as the system does.
    unsafe { kill(getpid(), 9) };
}

#[test]
fn a_confirmed_save_survives_sigkill() {
    if !durable(&Temp::new()) {
        return;
    }
    for point in ["after-save", "segment", "wal-before-sync", "wal-after-sync"] {
        let t = Temp::new();
        let out = child("host_that_dies", &t, point);
        assert!(!out.status.success(), "{point}: the process must die");
        let said = String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| l.split("SAVED ").nth(1)?.trim().parse::<u64>().ok()).max().unwrap_or(0);
        assert!(said >= if point == "after-save" { 3 } else { 1 }, "{point}: died too early to prove anything");
        let mut host = Direct::with(awai_disk_host::Options::new(&t.0.join("host"), 0), MEMO, 1 << 24);
        let (mut store, data, _) = open(&mut host, &t).unwrap();
        // The version in progress may be there or not, but never an older one than what was confirmed.
        assert!(store.epoch() == said || store.epoch() == said + 1, "{point}: said {said}, found {}", store.epoch());
        assert!(data.unwrap().starts_with(format!("note {} ", store.epoch()).as_bytes()), "{point}");
        store.save(&mut host, b"goes on", 1).unwrap();
        host.service.close().unwrap();
    }
}

#[test]
fn one_host_per_volume() {
    let t = Temp::new();
    if !durable(&t) {
        return;
    }
    let o = || awai_disk_host::Options::new(&t.0.join("host"), 0);
    let first = Direct::with(o(), MEMO, 1 << 20);
    assert_eq!(awai_disk_host::Service::open(o()).err().unwrap().code, "busy");
    drop(first);
    assert!(awai_disk_host::Service::open(o()).is_ok());
}
