//! A platform that makes no connection: each hop is answered by a script, on a
//! thread of its own, through the same calls a phone makes.

use std::collections::{HashMap, HashSet};
use std::io;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use rncv_core::origin::{is_public, Flow, Guard, HopRequest, Origin, OriginError};
use rncv_core::origin::{Platform, Relay};
use rncv_core::server::{Cache, Server};

use super::{denylist, Folder};

const PATIENCE: Duration = Duration::from_secs(10);

/// What the core asked the platform to do.
#[derive(Clone)]
pub struct Started {
    pub id: u64,
    pub method: String,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub allow_private: bool,
}

#[derive(Default)]
struct State {
    started: Vec<Started>,
    cancelled: HashSet<u64>,
    resumes: HashMap<u64, usize>,
}

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    changed: Condvar,
}

impl Shared {
    /// Waits until `met` holds; `false` after `PATIENCE`.
    fn until(&self, met: impl Fn(&State) -> bool) -> bool {
        let deadline = Instant::now() + PATIENCE;
        let mut state = self.state.lock().unwrap();
        while !met(&state) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            state = self.changed.wait_timeout(state, left).unwrap().0;
        }
        true
    }

    fn change(&self, change: impl FnOnce(&mut State)) {
        change(&mut self.state.lock().unwrap());
        self.changed.notify_all();
    }
}

/// The script's side of one hop.
pub struct Hand {
    pub relay: Relay,
    pub asked: Started,
    shared: Arc<Shared>,
}

impl Hand {
    /// `headers` are `name:value` lines.
    pub fn head(&self, status: u16, headers: &str, flags: u32) {
        let lines = headers.as_bytes();
        self.relay.respond(self.asked.id, status, lines, flags);
    }

    /// Passes bytes on as a phone does: when told to pause it waits for the
    /// resume. `false` when the hop is to stop.
    pub fn send(&self, bytes: &[u8]) -> bool {
        let id = self.asked.id;
        let resumes = |state: &State| state.resumes.get(&id).copied().unwrap_or(0);
        let before = resumes(&self.shared.state.lock().unwrap());
        match self.relay.data(id, bytes) {
            Flow::Go => true,
            Flow::Gone => false,
            Flow::Pause => {
                let woken =
                    |state: &State| resumes(state) > before || state.cancelled.contains(&id);
                self.shared.until(woken) && !self.cancelled()
            }
        }
    }

    pub fn end(&self, end: Result<(), OriginError>, flags: u32) {
        self.relay.finish(self.asked.id, end, flags);
    }

    /// A whole answer with its length.
    pub fn answer(&self, status: u16, headers: &str, body: &[u8]) {
        let headers = format!("content-length:{}\n{headers}", body.len());
        self.head(status, &headers, 0);
        if self.send(body) {
            self.end(Ok(()), 0);
        }
    }

    pub fn cancelled(&self) -> bool {
        let state = self.shared.state.lock().unwrap();
        state.cancelled.contains(&self.asked.id)
    }
}

type Script = dyn Fn(Hand) + Send + Sync;

struct Fake {
    relay: Relay,
    shared: Arc<Shared>,
    script: Arc<Script>,
}

impl Platform for Fake {
    fn start(&self, id: u64, request: &HopRequest) {
        let headers = request.headers.iter().map(|(name, value)| {
            let value = String::from_utf8_lossy(value.as_bytes()).into_owned();
            (name.as_str().to_string(), value)
        });
        let asked = Started {
            id,
            method: request.method.to_string(),
            url: request.url.to_string(),
            headers: headers.collect(),
            allow_private: request.allow_private,
        };
        self.shared
            .change(|state| state.started.push(asked.clone()));
        let hand = Hand {
            relay: self.relay.clone(),
            asked,
            shared: Arc::clone(&self.shared),
        };
        let script = Arc::clone(&self.script);
        std::thread::spawn(move || script(hand));
    }

    fn resume(&self, id: u64) {
        self.shared
            .change(|state| *state.resumes.entry(id).or_default() += 1);
    }

    fn cancel(&self, id: u64) {
        self.shared.change(|state| {
            state.cancelled.insert(id);
        });
    }
}

/// `.test` names: public, private, both, and one nobody here knows.
fn lookup(name: &str) -> io::Result<Vec<IpAddr>> {
    let public = IpAddr::from(Ipv4Addr::new(93, 184, 216, 34));
    let private = IpAddr::from(Ipv4Addr::new(10, 0, 0, 1));
    match name {
        "private.test" => Ok(vec![private]),
        "mixed.test" => Ok(vec![public, private]),
        "unknown.test" => Err(io::ErrorKind::NotFound.into()),
        _ => Ok(vec![public]),
    }
}

/// A relay with a scripted platform, and the guard of a shipped core.
pub struct Wire {
    pub relay: Relay,
    shared: Arc<Shared>,
}

impl Wire {
    pub fn new(silence: Duration, script: impl Fn(Hand) + Send + Sync + 'static) -> Self {
        let relay = Relay::new(silence);
        let shared = Arc::new(Shared::default());
        relay.attach(Arc::new(Fake {
            relay: relay.clone(),
            shared: Arc::clone(&shared),
            script: Arc::new(script),
        }));
        Self { relay, shared }
    }

    pub fn scripted(script: impl Fn(Hand) + Send + Sync + 'static) -> Self {
        Self::new(PATIENCE, script)
    }

    pub fn origin(&self) -> Origin {
        let guard = Guard {
            allows: is_public,
            lookup,
        };
        Origin::over(Arc::new(self.relay.clone()), guard)
    }

    pub fn server(&self, folder: &Folder) -> Server {
        let cache = Cache {
            folder: folder.0.clone(),
            denylist: denylist(),
        };
        Server::caching(0, self.origin(), cache).unwrap()
    }

    pub fn started(&self) -> Vec<Started> {
        self.shared.state.lock().unwrap().started.clone()
    }

    pub fn resumes(&self, id: u64) -> usize {
        let state = self.shared.state.lock().unwrap();
        state.resumes.get(&id).copied().unwrap_or(0)
    }

    /// Waits for the core to stop the hop.
    pub fn cancels(&self, id: u64) -> bool {
        self.shared.until(|state| state.cancelled.contains(&id))
    }

    pub fn was_cancelled(&self, id: u64) -> bool {
        self.shared.state.lock().unwrap().cancelled.contains(&id)
    }
}
