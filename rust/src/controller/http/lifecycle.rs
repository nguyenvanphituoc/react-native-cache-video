//! A running server: its start, its accessors and its stop.

use std::io;
use std::net::{Ipv4Addr, TcpListener};
use std::sync::mpsc as std_mpsc;
use std::sync::Arc;
use tokio::runtime::Runtime;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use super::accept::accept;
use super::STOP_GRACE;
use crate::controller::bridge::warm;
use crate::model::download::{self, Flights};
use crate::model::log_ring as log;
use crate::model::origin::Origin;
use crate::model::playlist;
use crate::model::prefetch::{Players, Prefetch};
use crate::model::registry::Journal;
use crate::model::{Cache, Core};

/// A running server. Dropping it stops the server.
pub struct Server {
    port: u16,
    caching: bool,
    secret: Option<String>,
    journal: Arc<Journal>,
    core: Arc<Core>,
    accepting: JoinHandle<()>,
    stop: watch::Sender<bool>,
    /// Closes when the listener and every connection are gone.
    finished: std_mpsc::Receiver<()>,
    runtime: Option<Runtime>,
}

impl Server {
    /// Listens on `127.0.0.1` and keeps nothing. Port 0 takes any free port.
    pub fn start(port: u16, origin: Origin) -> io::Result<Self> {
        Self::listen(port, origin, None, Arc::default(), None)
    }

    /// As `start`, answering only requests that carry the new `secret`.
    #[cfg(not(target_os = "android"))]
    pub(crate) fn start_guarded(port: u16, origin: Origin) -> io::Result<Self> {
        Self::listen(port, origin, None, Arc::default(), Some(new_secret()?))
    }

    /// As `start`, with a cache folder.
    pub fn caching(port: u16, origin: Origin, cache: Cache) -> io::Result<Self> {
        Self::journaled(port, origin, cache, Arc::default(), false)
    }

    /// As `caching`, answering only requests that carry the new `secret`. Fails
    /// when no secret can be made.
    pub fn guarded(port: u16, origin: Origin, cache: Cache) -> io::Result<Self> {
        Self::journaled(port, origin, cache, Arc::default(), true)
    }

    /// As `caching` or `guarded`, writing its reports to `journal`, which may be
    /// older than the server.
    pub(crate) fn journaled(
        port: u16,
        origin: Origin,
        cache: Cache,
        journal: Arc<Journal>,
        guarded: bool,
    ) -> io::Result<Self> {
        let secret = guarded.then(new_secret).transpose()?;
        download::prepare(&cache.folder);
        Self::listen(port, origin, Some(cache), journal, secret)
    }

    fn listen(
        port: u16,
        origin: Origin,
        cache: Option<Cache>,
        journal: Arc<Journal>,
        secret: Option<String>,
    ) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("rncv-core")
            .enable_all()
            .build()?;
        let listener = {
            let _inside = runtime.enter();
            tokio::net::TcpListener::from_std(listener)?
        };
        let caching = cache.is_some();
        let names = playlist::Names::open(cache.as_ref().map(|cache| cache.folder.as_path()));
        let core = Core {
            origin,
            cache,
            port,
            secret: secret.clone(),
            flights: Flights::default(),
            names,
            journal: Arc::clone(&journal),
            prefetch: Prefetch::new(runtime.handle().clone(), warm),
            players: Players::default(),
        };
        let core = Arc::new(core);
        core.prefetch.bind(Arc::downgrade(&core));
        let (stop, stopping) = watch::channel(false);
        let (done, finished) = std_mpsc::channel();
        let accepting = runtime.spawn(accept(listener, Arc::clone(&core), stopping, done));
        log::write("info", "server_started", &format!(",\"port\":{port}"));
        Ok(Self {
            port,
            caching,
            secret,
            journal,
            core,
            accepting,
            stop,
            finished,
            runtime: Some(runtime),
        })
    }

    /// The reports of what this server writes.
    pub fn journal(&self) -> &Journal {
        &self.journal
    }

    /// The query parameters that are not part of a key; none without a cache.
    pub(crate) fn denylist(&self) -> Arc<[String]> {
        let cache = self.core.cache.as_ref();
        cache.map(Cache::denylist).unwrap_or_default()
    }

    /// What every request of this server shares, for the app's calls.
    pub(crate) fn core(&self) -> &Arc<Core> {
        &self.core
    }

    /// The prefetch scheduler of this server.
    pub fn prefetch(&self) -> &Prefetch {
        &self.core.prefetch
    }

    /// `false` once the server takes no more connections.
    pub fn is_alive(&self) -> bool {
        !self.accepting.is_finished()
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn is_caching(&self) -> bool {
        self.caching
    }

    /// What the proxy address must carry; `None` for a server that is not
    /// guarded.
    pub fn secret(&self) -> Option<&str> {
        self.secret.as_deref()
    }
}

/// 128 bits of the system's secure random source, as hex.
fn new_secret() -> io::Result<String> {
    let mut bytes = [0u8; 16];
    // As in `origin`: the other provider is far larger.
    #[allow(deprecated)]
    let provider = rustls::crypto::ring::default_provider();
    provider
        .secure_random
        .fill(&mut bytes)
        .map_err(|_| io::Error::other("no secure random bytes"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

impl Drop for Server {
    /// Frees the port and answers every request still waiting.
    fn drop(&mut self) {
        let _ = self.stop.send(true);
        let _ = self.finished.recv_timeout(STOP_GRACE);
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_background();
        }
        log::write(
            "info",
            "server_stopped",
            &format!(",\"port\":{}", self.port),
        );
    }
}
