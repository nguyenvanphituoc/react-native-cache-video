//! The core's log, one line per event in the platform log. An origin address is
//! never in it: at most its host and file name.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use reqwest::Url;

static SINK: OnceLock<fn(&str)> = OnceLock::new();
/// The platform log. Reaching it is a foreign call, so `ffi` hands it over.
static PLATFORM: OnceLock<fn(&str)> = OnceLock::new();

/// Sends the lines to `sink` instead of the platform log. The first call counts.
pub fn send_to(sink: fn(&str)) {
    let _ = SINK.set(sink);
}

/// Where the lines go when `send_to` names no other place. Until it is given
/// they go to the error output.
#[cfg(any(target_os = "android", target_vendor = "apple"))]
pub(crate) fn platform_is(sink: fn(&str)) {
    let _ = PLATFORM.set(sink);
}

/// A panic message can quote an address, so only where it happened is logged.
pub fn quiet_panics() {
    std::panic::set_hook(Box::new(|panic| {
        let at = panic.location().map_or_else(String::new, |at| {
            format!(",\"at\":\"{}:{}\"", at.file(), at.line())
        });
        write("error", "panic", &at);
    }));
}

/// The identifier of one request, in every line about it.
pub(crate) fn next_request() -> u64 {
    static REQUESTS: AtomicU64 = AtomicU64::new(1);
    REQUESTS.fetch_add(1, Ordering::Relaxed)
}

/// What a line may say about `address`: `host/file name`.
pub(crate) fn resource(address: &str) -> String {
    // The parser percent-encodes quotes and control characters of a path.
    let Ok(url) = Url::parse(address) else {
        return String::new();
    };
    let host = url.host_str().unwrap_or("");
    let file = url.path().rsplit('/').next().unwrap_or("");
    format!("{host}/{file}")
}

/// `fields` are more JSON members, each with its comma before it. A line never
/// carries the value of a signed query parameter.
pub(crate) fn write(level: &str, event: &str, fields: &str) {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis());
    let object = hide_signed(&format!(
        "{{\"ts\":{ts},\"level\":\"{level}\",\"event\":\"{event}\",\
         \"module\":\"rncv-core\"{fields}}}"
    ));
    global()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .record(level, &object);
    let line = format!("APPLOG {object}");
    match SINK.get().or_else(|| PLATFORM.get()) {
        Some(sink) => sink(&line),
        None => eprintln!("{line}"),
    }
}

/// How much is recorded in the ring: an event is kept when its level is at or
/// above the one set (`error` is the most important, `debug` the least).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Level {
    Off,
    Error,
    Warn,
    Info,
    Debug,
}

impl Level {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "off" => Some(Self::Off),
            "error" => Some(Self::Error),
            "warn" => Some(Self::Warn),
            "info" => Some(Self::Info),
            "debug" => Some(Self::Debug),
            _ => None,
        }
    }
}

/// The most events the ring may hold.
pub const MAX_RING: f64 = 10_000.0;
/// What the ring holds until it is configured.
const DEFAULT_RING: usize = 256;

/// A setting the log refused, with the name of the field the developer wrote.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConfigError {
    pub field: &'static str,
}

/// The events not yet taken, newest last, and how many were pushed out.
pub struct Recorder {
    level: Level,
    size: usize,
    events: VecDeque<String>,
    lost: u64,
}

impl Recorder {
    /// A recorder of `size` events (a whole number from 1 to `MAX_RING`) that
    /// keeps what `level` lets in.
    pub fn new(level: &str, size: f64) -> Result<Self, ConfigError> {
        let mut recorder = Self::default();
        recorder.configure(level, size)?;
        Ok(recorder)
    }

    /// Both values are checked before either is used.
    pub fn configure(&mut self, level: &str, size: f64) -> Result<(), ConfigError> {
        let level = Level::parse(level).ok_or(ConfigError { field: "logLevel" })?;
        if !(size.is_finite() && size >= 1.0 && size <= MAX_RING && size.fract() == 0.0) {
            return Err(ConfigError {
                field: "logRingSize",
            });
        }
        self.level = level;
        self.size = size as usize;
        self.shrink();
        Ok(())
    }

    fn shrink(&mut self) {
        while self.events.len() > self.size {
            self.events.pop_front();
            self.lost += 1;
        }
    }

    /// Keeps `event` (a JSON object) when `level` is let in.
    pub fn record(&mut self, level: &str, event: &str) {
        let rank = Level::parse(level).unwrap_or(Level::Info);
        if self.level == Level::Off || rank > self.level {
            return;
        }
        self.events.push_back(hide_signed(event));
        self.shrink();
    }

    /// The events kept, oldest first, and the running count of those lost.
    pub fn take(&mut self) -> (Vec<String>, u64) {
        (self.events.drain(..).collect(), self.lost)
    }

    pub fn lost(&self) -> u64 {
        self.lost
    }
}

impl Default for Recorder {
    fn default() -> Self {
        Self {
            level: Level::Off,
            size: DEFAULT_RING,
            events: VecDeque::new(),
            lost: 0,
        }
    }
}

fn global() -> &'static Mutex<Recorder> {
    static RECORDER: OnceLock<Mutex<Recorder>> = OnceLock::new();
    RECORDER.get_or_init(Mutex::default)
}

/// Sets the level and the size of the core's own ring (off, 256 events, until
/// called). A refused value changes neither.
pub fn configure(level: &str, size: f64) -> Result<(), ConfigError> {
    global()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .configure(level, size)
}

/// What the core's ring holds, and the events lost so far.
pub fn take_events() -> (Vec<String>, u64) {
    global()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
}

/// `text` with the value of each signed query parameter (`sig`, `token`,
/// `Expires`, `Signature`, `key`, `policy`, ...) replaced by `***`.
pub fn hide_signed(text: &str) -> String {
    const SECRET_WORDS: [&str; 9] = [
        "sig",
        "token",
        "expire",
        "secret",
        "auth",
        "key",
        "policy",
        "credential",
        "password",
    ];
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(['?', '&']) {
        out.push_str(&rest[..=at]);
        rest = &rest[at + 1..];
        let Some(name_end) = rest.find(['=', '&', '"', '\\', ' ', '#', '?']) else {
            break;
        };
        if !rest[name_end..].starts_with('=') {
            continue;
        }
        let name = rest[..name_end].to_ascii_lowercase();
        if !SECRET_WORDS.iter().any(|word| name.contains(word)) {
            continue;
        }
        let value = &rest[name_end + 1..];
        let value_end = value
            .find(['&', '"', '\\', ' ', '#'])
            .unwrap_or(value.len());
        out.push_str(&rest[..=name_end]);
        out.push_str("***");
        rest = &value[value_end..];
    }
    out.push_str(rest);
    out
}
