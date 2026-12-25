//! The limits of one approval, at each boundary (AWAI-4129).
use awai_volume_sync::{Bounds, Consent, Scope, MOST, ONE_SAVE};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

const T: u64 = 1_800_000_000;
const BASE: &str = "/awai-drive/v1/volumes/aa/";
struct Folder(PathBuf);
impl Drop for Folder { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
fn world() -> (Folder, Consent) {
    static N: AtomicU32 = AtomicU32::new(0);
    let dir = std::env::temp_dir().join(format!("awai-grant-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir_all(&dir).unwrap();
    let consent = Consent::at(dir.join("consent.log"));
    (Folder(dir), consent)
}
fn scope(method: &str, path: &str) -> Scope {
    Scope { endpoint: "https://yataverse.com".into(), operations: vec![(method.into(), path.into())], category: "sealed files".into(), client: "network.awai.hozon".into(), device: "phone".into() }
}
fn approved() -> Scope { Scope { operations: vec![("PUT".into(), BASE.into()), ("GET".into(), BASE.into())], ..scope("PUT", BASE) } }
fn put() -> Scope { scope("PUT", &format!("{BASE}objects/1")) }
fn code<T: std::fmt::Debug>(r: awai_volume_sync::Result<T>) -> &'static str { r.unwrap_err().code }
fn lines(f: &Folder) -> Vec<String> { std::fs::read_to_string(f.0.join("consent.log")).unwrap().lines().filter(|l| !l.is_empty()).map(str::to_owned).collect() }

#[test]
fn the_default_is_sixteen_requests_48_mib_and_five_minutes() {
    assert_eq!(ONE_SAVE, Bounds { requests: 16, bytes: 50_331_648, seconds: 300 });
    assert_eq!(MOST, Bounds { requests: 128, bytes: 1_073_741_824, seconds: 600 });
}

#[test]
fn the_last_request_is_sent_and_the_next_one_needs_a_new_approval() {
    let (f, c) = world();
    let id = c.grant(approved(), ONE_SAVE, T).unwrap();
    for i in 0..16 { c.reserve(&id, &put(), 0, T).unwrap_or_else(|e| panic!("{i}: {e}")); }
    assert_eq!(code(c.reserve(&id, &put(), 0, T)), "grant-used-up");
    assert_eq!(c.left(&id, T).unwrap(), Some((0, 50_331_648)));
    let next = c.grant(approved(), ONE_SAVE, T).unwrap();
    c.reserve(&next, &put(), 0, T).unwrap();
    assert_eq!(code(c.reserve(&id, &put(), 0, T)), "grant-used-up");
    // Every request stands in the record with the id of its grant, the refused ones too.
    assert_eq!(lines(&f).iter().filter(|l| l.contains(r#""t":"use""#) && l.contains(&id)).count(), 18);
}

#[test]
fn the_last_byte_is_sent_and_one_more_is_not() {
    let (_f, c) = world();
    let id = c.grant(approved(), ONE_SAVE, T).unwrap();
    assert_eq!(code(c.reserve(&id, &put(), ONE_SAVE.bytes + 1, T)), "grant-used-up");
    c.reserve(&id, &put(), ONE_SAVE.bytes - 1, T).unwrap();
    assert_eq!(code(c.reserve(&id, &put(), 2, T)), "grant-used-up");
    assert_eq!(code(c.reserve(&id, &put(), u64::MAX, T)), "grant-used-up");
    c.reserve(&id, &put(), 1, T).unwrap();
    assert_eq!(c.left(&id, T).unwrap(), Some((14, 0)));
}

#[test]
fn the_last_second_counts_and_a_clock_set_back_does_not_help() {
    let (_f, c) = world();
    let id = c.grant(approved(), ONE_SAVE, T).unwrap();
    c.reserve(&id, &put(), 1, T + 299).unwrap();
    assert_eq!(code(c.reserve(&id, &put(), 1, T + 300)), "grant-expired");
    assert_eq!(code(c.reserve(&id, &put(), 1, T - 1)), "grant-expired");
    assert_eq!(c.left(&id, T + 300).unwrap(), None);
}

#[test]
fn more_than_the_most_is_refused_as_a_whole() {
    let (f, c) = world();
    c.grant(approved(), MOST, T).unwrap();
    for b in [Bounds { requests: 129, ..MOST }, Bounds { bytes: MOST.bytes + 1, ..MOST }, Bounds { seconds: 601, ..MOST },
              Bounds { requests: 0, ..MOST }, Bounds { bytes: 0, ..MOST }, Bounds { seconds: 0, ..MOST }] {
        assert_eq!(code(c.grant(approved(), b, T)), "grant-too-large", "{b:?}");
    }
    for s in [Scope { operations: vec![], ..approved() }, scope("*", BASE), scope("PUT", "/"), scope("PUT", "/awai"), Scope { endpoint: "".into(), ..approved() }] {
        assert_eq!(code(c.grant(s.clone(), ONE_SAVE, T)), "not-in-grant", "{s:?}");
    }
    assert_eq!(lines(&f).len(), 1);
}

#[test]
fn only_what_was_named_is_covered() {
    let (_f, c) = world();
    let id = c.grant(approved(), ONE_SAVE, T).unwrap();
    let not: Vec<Scope> = vec![
        scope("POST", &format!("{BASE}commits")), scope("PUT", "/awai-drive/v1/volumes/bb/objects/1"), scope("PUT", &format!("{BASE}../bb/objects/1")),
        scope("PUT", &format!("{BASE}%2e%2e/bb")), scope("PUT", &format!("{BASE}objects/1?to=bb")), scope("PUT", &format!("{BASE}/evil")),
        Scope { endpoint: "https://example.com".into(), ..put() }, Scope { category: "contacts".into(), ..put() },
        Scope { client: "network.awai.other".into(), ..put() }, Scope { device: "tablet".into(), ..put() },
    ];
    for s in not { assert_eq!(code(c.reserve(&id, &s, 1, T)), "not-in-grant", "{s:?}"); }
    assert_eq!(code(c.reserve("unknown", &put(), 1, T)), "no-consent");
    // What was refused used nothing up.
    assert_eq!(c.left(&id, T).unwrap(), Some((16, ONE_SAVE.bytes)));
}

#[test]
fn a_withdrawal_from_another_process_ends_it_at_once() {
    let (f, c) = world();
    let id = c.grant(approved(), ONE_SAVE, T).unwrap();
    c.reserve(&id, &put(), 1, T).unwrap();
    Consent::at(f.0.join("consent.log")).revoke(&id, T).unwrap();
    assert_eq!(code(c.reserve(&id, &put(), 1, T)), "no-consent");
    assert_eq!(c.left(&id, T).unwrap(), None);
}

#[test]
fn a_line_cut_short_or_copied_ends_earlier_approvals_and_not_later_ones() {
    let (f, c) = world();
    let file = f.0.join("consent.log");
    let id = c.grant(approved(), ONE_SAVE, T).unwrap();
    let copy = std::fs::read(&file).unwrap();
    let append = |b: &[u8]| std::fs::OpenOptions::new().append(true).open(&file).unwrap().write_all(b).unwrap();
    append(br#"{"t":"revoke","id":"#);
    assert_eq!(code(c.reserve(&id, &put(), 1, T)), "no-consent");
    let next = c.grant(approved(), ONE_SAVE, T).unwrap();
    c.reserve(&next, &put(), 1, T).unwrap();
    append(&copy);
    assert_eq!(code(c.reserve(&id, &put(), 1, T)), "no-consent");
    c.reserve(&next, &put(), 1, T).unwrap();
}

#[test]
fn threads_that_race_for_the_last_requests_get_exactly_those() {
    let (_f, c) = world();
    let id = c.grant(approved(), Bounds { requests: 5, ..ONE_SAVE }, T).unwrap();
    let sent: usize = std::thread::scope(|s| {
        let all: Vec<_> = (0..12).map(|_| s.spawn(|| c.reserve(&id, &put(), 1, T).is_ok())).collect();
        all.into_iter().map(|t| usize::from(t.join().unwrap())).sum()
    });
    assert_eq!(sent, 5);
}

#[test]
fn a_record_that_cannot_be_written_means_nothing_is_sent() {
    let (f, _c) = world();
    let c = Consent::at(f.0.join("missing/consent.log"));
    assert_eq!(code(c.grant(approved(), ONE_SAVE, T)), "no-consent");
    assert_eq!(code(c.reserve("x", &put(), 1, T)), "no-consent");
}
