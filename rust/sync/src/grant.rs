//! One approval for a bounded batch of requests (AWAI-4129, `scalable-sync-design.md` §4.9 plan B).
//!
//! The person approves a grant: one server, named operations, one kind of data, one app on one device,
//! at most so many requests and bytes, until a time. Everything is a line in one file that only grows.
//! A request writes its line first and is sent only if reading the file back in order accepts that
//! line, so two processes, a withdrawal that comes in between and a crash need no lock: the order of
//! the lines decides. A failed request, a repeated one and a read each count, because the line is
//! written before anything is sent.
use crate::remote::Net;
use crate::{err, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::PathBuf;

/// How much one approval covers. The two values below are the only place these numbers are written
/// (docs/decisions/awai-4129-batch-consent.md).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bounds {
    pub requests: u64,
    /// Bytes sent. What a read brings back is limited by the number of requests.
    pub bytes: u64,
    pub seconds: u64,
}
/// What the screen offers: one ordinary save.
pub const ONE_SAVE: Bounds = Bounds { requests: 16, bytes: 48 << 20, seconds: 5 * 60 };
/// Above this a grant is refused as a whole. The screen names it only when the person asks for more.
pub const MOST: Bounds = Bounds { requests: 128, bytes: 1 << 30, seconds: 10 * 60 };

/// What the person is asked to approve.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scope {
    /// The origin of the one server, such as `https://yataverse.com`.
    pub endpoint: String,
    /// Method and beginning of the path, such as `("PUT", "/awai-drive/v1/volumes/<volume>/")`.
    pub operations: Vec<(String, String)>,
    /// The kind of data, in the word the screen shows.
    pub category: String,
    /// The app and the device the approval was given on.
    pub client: String,
    pub device: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase", deny_unknown_fields)]
enum Line {
    Grant { id: String, at: u64, scope: Scope, bounds: Bounds },
    Use { id: String, n: String, at: u64, scope: Scope, bytes: u64 },
    Revoke { id: String, at: u64 },
}
struct Held {
    at: u64,
    scope: Scope,
    bounds: Bounds,
    requests: u64,
    bytes: u64,
    over: bool,
}
impl Held {
    /// Why this request is not covered, or `None`.
    fn refuses(&self, at: u64, scope: &Scope, bytes: u64) -> Option<&'static str> {
        let covers = |(method, path): &(String, String)| {
            // A path is compared as it is sent, so one that could mean another place is not covered.
            let plain = !path.contains("..") && !path.contains(['%', '\\', '?', '#']) && !path.contains("//");
            plain && self.scope.operations.iter().any(|(m, begin)| m == method && path.starts_with(begin.as_str()))
        };
        let same = |a: &Scope| (&a.endpoint, &a.category, &a.client, &a.device) == (&scope.endpoint, &scope.category, &scope.client, &scope.device);
        if self.over {
            Some("no-consent")
        } else if at < self.at || at - self.at >= self.bounds.seconds {
            Some("grant-expired")
        } else if !same(&self.scope) || !scope.operations.iter().all(covers) {
            Some("not-in-grant")
        } else if self.requests >= self.bounds.requests || bytes > self.bounds.bytes - self.bytes {
            Some("grant-used-up")
        } else {
            None
        }
    }
}

/// The file with every approval, request and withdrawal.
#[derive(Debug, Clone)]
pub struct Consent(PathBuf);
impl Consent {
    pub fn at(file: impl Into<PathBuf>) -> Self {
        Consent(file.into())
    }
    /// Writes down what the person approved, and returns the id of the grant.
    pub fn grant(&self, scope: Scope, bounds: Bounds, now: u64) -> Result<String> {
        let fits = |n: u64, most: u64| (1..=most).contains(&n);
        if !(fits(bounds.requests, MOST.requests) && fits(bounds.bytes, MOST.bytes) && fits(bounds.seconds, MOST.seconds)) {
            return err("grant-too-large", format!("{bounds:?}"));
        }
        let named = |t: &str| !t.is_empty() && !t.contains(['\n', '*']);
        let whole = |(m, p): &(String, String)| named(m) && p.starts_with('/') && p.len() > 1 && p.ends_with('/') && named(p);
        if scope.operations.is_empty() || !scope.operations.iter().all(whole) || ![&scope.endpoint, &scope.category, &scope.client, &scope.device].iter().all(|t| named(t)) {
            return err("not-in-grant", "a grant names its server, operations, data, app and device");
        }
        let id = random()?;
        self.write(&Line::Grant { id: id.clone(), at: now, scope, bounds })?;
        Ok(id)
    }
    /// From here on nothing is sent under this grant. An app that cannot write this down must stop by itself.
    pub fn revoke(&self, id: &str, now: u64) -> Result<()> {
        self.write(&Line::Revoke { id: id.into(), at: now })
    }
    /// Counts one request. The request may be sent only after `Ok`.
    pub fn reserve(&self, id: &str, scope: &Scope, bytes: u64, now: u64) -> Result<()> {
        let n = random()?;
        self.write(&Line::Use { id: id.into(), n: n.clone(), at: now, scope: scope.clone(), bytes })?;
        match self.replay(Some(&n))?.1 {
            Some(None) => Ok(()),
            Some(Some(code)) => err(code, id),
            None => err("no-consent", "the request is not in the record"),
        }
    }
    /// What is left of a grant: requests and bytes. `None` when it is unknown, withdrawn or over.
    pub fn left(&self, id: &str, now: u64) -> Result<Option<(u64, u64)>> {
        let held = self.replay(None)?.0;
        Ok(held.get(id).filter(|h| !h.over && now >= h.at && now - h.at < h.bounds.seconds).map(|h| (h.bounds.requests - h.requests, h.bounds.bytes - h.bytes)))
    }
    /// Reads the file from the start. The second value is the answer to the request `n`.
    #[allow(clippy::type_complexity)]
    fn replay(&self, n: Option<&str>) -> Result<(BTreeMap<String, Held>, Option<Option<&'static str>>)> {
        let mut text = Vec::new();
        match std::fs::File::open(&self.0) {
            Ok(mut f) => f.read_to_end(&mut text).map(drop).or_else(|e| err("no-consent", e.to_string()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return err("no-consent", e.to_string()),
        }
        let (mut held, mut answer) = (BTreeMap::<String, Held>::new(), None);
        for line in text.split(|b| *b == b'\n').filter(|l| !l.is_empty()) {
            match serde_json::from_slice::<Line>(line) {
                Ok(Line::Grant { id, at, scope, bounds }) => {
                    // An id that comes twice is not an approval: the second one ends the first.
                    let over = held.contains_key(&id);
                    held.insert(id, Held { at, scope, bounds, requests: 0, bytes: 0, over });
                }
                Ok(Line::Revoke { id, .. }) => drop(held.get_mut(&id).map(|h| h.over = true)),
                Ok(Line::Use { id, n: own, at, scope, bytes }) => {
                    let refused = match held.get_mut(&id) {
                        None => Some("no-consent"),
                        Some(h) => h.refuses(at, &scope, bytes).or_else(|| {
                            (h.requests, h.bytes) = (h.requests + 1, h.bytes + bytes);
                            None
                        }),
                    };
                    if n == Some(own.as_str()) {
                        answer = Some(refused);
                    }
                }
                // A line that a crash cut short may have been a withdrawal: every earlier approval ends.
                Err(_) => held.values_mut().for_each(|h| h.over = true),
            }
        }
        Ok((held, answer))
    }
    /// One line in one write, on the disk before this returns. The line end in front closes a line that was cut short.
    fn write(&self, line: &Line) -> Result<()> {
        let done = (|| {
            let new = !self.0.exists();
            let mut f = std::fs::OpenOptions::new().append(true).create(true).open(&self.0)?;
            f.write_all(&[b"\n", &serde_json::to_vec(line)?[..], b"\n"].concat())?;
            f.sync_all()?;
            match self.0.parent() {
                Some(folder) if new => std::fs::File::open(folder)?.sync_all(),
                _ => Ok(()),
            }
        })();
        done.or_else(|e: std::io::Error| err("no-consent", format!("the record cannot be written: {e}")))
    }
}
fn random() -> Result<String> {
    let mut b = [0u8; 16];
    getrandom::getrandom(&mut b).or_else(|e| err("no-consent", e.to_string()))?;
    Ok(b.iter().map(|b| format!("{b:02x}")).collect())
}

/// A connection that sends only what one grant covers.
pub struct Granted<N> {
    pub net: N,
    pub consent: Consent,
    pub id: String,
    /// Where this connection goes, for which data, from which app and device. Its operations are not used.
    pub scope: Scope,
}
impl<N: Net> Net for Granted<N> {
    fn allowed(&mut self) -> bool {
        self.net.allowed()
    }
    fn permit(&mut self, method: &str, path: &str, bytes: u64) -> Result<()> {
        self.net.permit(method, path, bytes)?;
        let now = self.net.now();
        let scope = Scope { operations: vec![(method.into(), path.into())], ..self.scope.clone() };
        self.consent.reserve(&self.id, &scope, bytes, now)
    }
    fn send(&mut self, method: &str, path: &str, auth: Option<&str>, body: &[u8]) -> std::result::Result<(u16, Vec<u8>), String> {
        self.net.send(method, path, auth, body)
    }
    fn now(&mut self) -> u64 {
        self.net.now()
    }
    fn wait(&mut self, seconds: u64) {
        self.net.wait(seconds)
    }
}
