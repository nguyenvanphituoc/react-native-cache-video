//! The loopback server. A request names its origin address in the
//! `__hls_origin_url` parameter, the same form the JavaScript proxy uses.
//! Playlists go to `playlist`, everything else to `download`.
//!
//! A guarded server also makes a secret at each start and refuses a request
//! whose `__rncv_secret` parameter is not it, so that another app on the device
//! cannot use the server. The secret is never logged.

use std::convert::Infallible;
use std::error::Error;
use std::future::{poll_fn, Future};
use std::io;
use std::net::{Ipv4Addr, TcpListener};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::pin::{pin, Pin};
use std::sync::mpsc as std_mpsc;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::{BodyExt, Full};
use hyper::body::{Body as HttpBody, Bytes, Frame, Incoming};
use hyper::header::{
    HeaderName, HeaderValue, ACCEPT_ENCODING, ALLOW, CONNECTION, CONTENT_LENGTH, EXPECT, HOST,
    IF_MATCH, IF_MODIFIED_SINCE, IF_NONE_MATCH, IF_RANGE, IF_UNMODIFIED_SINCE, PROXY_AUTHENTICATE,
    PROXY_AUTHORIZATION, TE, TRAILER, TRANSFER_ENCODING, UPGRADE,
};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{HeaderMap, Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use reqwest::Url;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio::runtime::Runtime;
use tokio::sync::{mpsc, watch, Semaphore};
use tokio::task::JoinHandle;

use crate::cache_name;
use crate::download::{self, Flights};
use crate::log;
use crate::origin::{self, Origin, OriginError};
use crate::playlist;
use crate::prefetch::Prefetch;
use crate::registry::Journal;

pub(crate) const ORIGIN_PARAMETER: &str = "__hls_origin_url";
pub(crate) const SECRET_PARAMETER: &str = "__rncv_secret";
pub(crate) const ORIGIN_ERROR: &str = "rncv-core: origin answered with an error";
const MAX_CONNECTIONS: usize = 64;
const HEAD_TIMEOUT: Duration = Duration::from_secs(15);
/// A longer request head closes the connection.
const MAX_HEAD: usize = 32 * 1024;
/// How long a stopping server lets answers be written before it cuts them.
const STOP_GRACE: Duration = Duration::from_millis(250);

pub(crate) type BoxError = Box<dyn Error + Send + Sync>;
pub(crate) type Body = UnsyncBoxBody<Bytes, BoxError>;
pub(crate) type Chunk = Result<Bytes, BoxError>;

/// Where and how files are kept.
pub struct Cache {
    pub folder: PathBuf,
    /// Query parameters that are not part of a cache key.
    pub denylist: Vec<String>,
}

/// What every request of one server shares.
pub(crate) struct Core {
    pub origin: Origin,
    /// Without it nothing is read from or written to disk.
    pub cache: Option<Cache>,
    pub port: u16,
    /// What every request must carry, when the server is guarded.
    pub secret: Option<String>,
    pub flights: Flights,
    pub names: playlist::Names,
    pub journal: Arc<Journal>,
    pub prefetch: Prefetch,
}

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
        let core = Core {
            origin,
            cache,
            port,
            secret: secret.clone(),
            flights: Flights::default(),
            names: playlist::Names::default(),
            journal: Arc::clone(&journal),
            prefetch: Prefetch::new(runtime.handle().clone()),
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
    pub(crate) fn denylist(&self) -> &[String] {
        self.core
            .cache
            .as_ref()
            .map_or(&[][..], |cache| &cache.denylist)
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

/// What `work` gives, or `None` once the server is told to stop.
async fn until_stopped<T>(
    stop: &mut watch::Receiver<bool>,
    work: impl Future<Output = T>,
) -> Option<T> {
    let mut stopped = pin!(stop.wait_for(|stop| *stop));
    let mut work = pin!(work);
    poll_fn(|context| match stopped.as_mut().poll(context) {
        Poll::Ready(_) => Poll::Ready(None),
        Poll::Pending => work.as_mut().poll(context).map(Some),
    })
    .await
}

/// What `work` gives, or `None` when it panics.
async fn caught<T>(work: impl Future<Output = T>) -> Option<T> {
    let mut work = pin!(work);
    poll_fn(|context| {
        catch_unwind(AssertUnwindSafe(|| work.as_mut().poll(context)))
            .map_or(Poll::Ready(None), |poll| poll.map(Some))
    })
    .await
}

async fn accept(
    listener: tokio::net::TcpListener,
    core: Arc<Core>,
    mut stop: watch::Receiver<bool>,
    done: std_mpsc::Sender<()>,
) {
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    loop {
        let next = async {
            // The semaphore is never closed.
            let slot = Arc::clone(&slots).acquire_owned().await;
            (slot, listener.accept().await)
        };
        let Some((slot, accepted)) = until_stopped(&mut stop, next).await else {
            break;
        };
        let Ok((stream, _)) = accepted else {
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        let core = Arc::clone(&core);
        let mut stop = stop.clone();
        tokio::spawn(async move {
            let stopping = stop.clone();
            let service =
                service_fn(move |request| respond(Arc::clone(&core), stopping.clone(), request));
            let stream = HeadLimit {
                stream,
                head: 0,
                matched: 0,
            };
            let mut connection = pin!(http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(HEAD_TIMEOUT)
                .serve_connection(TokioIo::new(stream), service));
            // An error here is a player that went away.
            if until_stopped(&mut stop, connection.as_mut())
                .await
                .is_none()
            {
                connection.as_mut().graceful_shutdown();
                let _ = connection.await;
            }
            drop(slot);
        });
    }
    drop(listener);
    let _ = slots.acquire_many(MAX_CONNECTIONS as u32).await;
    drop(done);
}

/// One request: always an answer, also when the server stops or the work for it
/// panics.
async fn respond(
    core: Arc<Core>,
    mut stop: watch::Receiver<bool>,
    request: Request<Incoming>,
) -> Result<Response<Body>, Infallible> {
    let id = log::next_request();
    let started = std::time::Instant::now();
    let resource = origin_address(request.uri()).map_or_else(String::new, |a| log::resource(&a));
    let seen = std::sync::Mutex::new(None);
    let response = match until_stopped(&mut stop, caught(answer(core, request, id, &seen))).await {
        Some(Some(response)) => response,
        Some(None) => text(
            StatusCode::INTERNAL_SERVER_ERROR,
            "rncv-core: request failed",
        ),
        None => text(StatusCode::SERVICE_UNAVAILABLE, "rncv-core: server stopped"),
    };
    let status = response.status();
    let failed = status.is_client_error() || status.is_server_error();
    let bytes = response
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|length| length.to_str().ok())
        .and_then(|length| length.parse::<u64>().ok())
        .unwrap_or(0);
    let looked = seen
        .lock()
        .ok()
        .and_then(|seen| seen.clone())
        .map_or_else(String::new, |(key, hit): (String, bool)| {
            format!(",\"key\":\"{key}\",\"hit\":{hit}")
        });
    log::write(
        if failed { "error" } else { "info" },
        "request",
        &format!(
            ",\"requestId\":{id},\"status\":{},\"resource\":\"{resource}\"{looked},\"bytes\":{bytes},\"ms\":{}",
            status.as_u16(),
            started.elapsed().as_millis()
        ),
    );
    Ok(response)
}

/// What a request looked up: the cache key and whether its file was on disk.
type Seen = std::sync::Mutex<Option<(String, bool)>>;

async fn answer(
    core: Arc<Core>,
    request: Request<Incoming>,
    id: u64,
    seen: &Seen,
) -> Response<Body> {
    // Before anything else: a stranger learns and causes nothing.
    if let Some(secret) = &core.secret {
        if !carries(request.uri(), secret) {
            return text(StatusCode::FORBIDDEN, "rncv-core: secret refused");
        }
    }
    let method = request.method().clone();
    if method != Method::GET && method != Method::HEAD {
        let mut response = text(StatusCode::METHOD_NOT_ALLOWED, "");
        set(&mut response, ALLOW, "GET, HEAD");
        return response;
    }
    let address = origin_address(request.uri()).filter(|a| origin::is_web_address(a));
    let Some(address) = address else {
        return refused(OriginError::BadAddress);
    };
    // No cache key: nothing is fetched and nothing written.
    let denylist = core.cache.as_ref().map_or(&[][..], |c| &c.denylist);
    let name = core
        .names
        .get(&address)
        .or_else(|| cache_name::file_name(&address, denylist));
    let (Some(name), Some(url)) = (name, cache_name::parse(&address)) else {
        return refused(OriginError::BadAddress);
    };
    let hit = core.cache.as_ref().is_some_and(|cache| {
        cache_name::file_in(&cache.folder, &name)
            .metadata()
            .is_ok_and(|about| about.is_file() && about.len() > 0)
    });
    if let Ok(mut seen) = seen.lock() {
        *seen = Some((name.clone(), hit));
    }
    let headers = forwarded(request.headers());
    if cache_name::extension(&url.path).eq_ignore_ascii_case("m3u8") {
        playlist::answer(&core, &address, &url, &name, headers).await
    } else {
        let file = core
            .cache
            .as_ref()
            .map(|cache| cache_name::file_in(&cache.folder, &name));
        download::answer(Arc::clone(&core), method, address, file, headers, id).await
    }
}

/// The origin parameter, percent-decoded once.
fn origin_address(target: &hyper::Uri) -> Option<String> {
    parameter(target, ORIGIN_PARAMETER).into_iter().next()
}

/// Every value of the query parameter `name`, percent-decoded once.
fn parameter(target: &hyper::Uri, name: &str) -> Vec<String> {
    let url = target
        .path_and_query()
        .and_then(|target| Url::parse(&format!("http://127.0.0.1{}", target.as_str())).ok());
    url.map_or_else(Vec::new, |url| {
        url.query_pairs()
            .filter(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
            .collect()
    })
}

/// `true` when the request names `secret` once and nothing else as the secret.
/// The comparison takes the same time wherever the first difference is.
fn carries(target: &hyper::Uri, secret: &str) -> bool {
    let [given] = &parameter(target, SECRET_PARAMETER)[..] else {
        return false;
    };
    given.len() == secret.len()
        && given
            .bytes()
            .zip(secret.bytes())
            .fold(0, |differences, (a, b)| differences | (a ^ b))
            == 0
}

/// The player's headers for the origin: none that belongs to the connection
/// with the player, none that would make the answer less than the file.
fn forwarded(player: &HeaderMap) -> HeaderMap {
    let mut headers = player.clone();
    let named: Vec<HeaderName> = player
        .get_all(CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|name| name.trim().parse().ok())
        .collect();
    let own = [
        HOST,
        CONNECTION,
        CONTENT_LENGTH,
        EXPECT,
        PROXY_AUTHENTICATE,
        PROXY_AUTHORIZATION,
        TE,
        TRAILER,
        TRANSFER_ENCODING,
        UPGRADE,
        IF_MATCH,
        IF_MODIFIED_SINCE,
        IF_NONE_MATCH,
        IF_RANGE,
        IF_UNMODIFIED_SINCE,
        HeaderName::from_static("keep-alive"),
        HeaderName::from_static("proxy-connection"),
    ];
    for name in own.into_iter().chain(named) {
        headers.remove(name);
    }
    headers.insert(ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    headers
}

pub(crate) fn status_of(error: &OriginError) -> StatusCode {
    match error {
        OriginError::BadAddress => StatusCode::BAD_REQUEST,
        OriginError::PrivateAddress => StatusCode::FORBIDDEN,
        _ => StatusCode::BAD_GATEWAY,
    }
}

pub(crate) fn refused(error: OriginError) -> Response<Body> {
    text(status_of(&error), &error.to_string())
}

/// The origin's own error status, without its page.
pub(crate) fn origin_error(status: StatusCode) -> Response<Body> {
    text(status, ORIGIN_ERROR)
}

pub(crate) fn text(status: StatusCode, message: &str) -> Response<Body> {
    let mut response = full(Bytes::copy_from_slice(message.as_bytes()));
    *response.status_mut() = status;
    response
}

pub(crate) fn full(body: Bytes) -> Response<Body> {
    Response::new(
        Full::new(body)
            .map_err(|never| match never {})
            .boxed_unsync(),
    )
}

pub(crate) fn set(response: &mut Response<Body>, name: HeaderName, value: &'static str) {
    response
        .headers_mut()
        .insert(name, HeaderValue::from_static(value));
}

/// A body fed through a channel; an error sent into it cuts the transfer.
pub(crate) fn channel_body() -> (mpsc::Sender<Chunk>, Body) {
    let (sender, receiver) = mpsc::channel(1);
    (sender, Channel(receiver).boxed_unsync())
}

struct Channel(mpsc::Receiver<Chunk>);

impl HttpBody for Channel {
    type Data = Bytes;
    type Error = BoxError;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, BoxError>>> {
        self.0
            .poll_recv(context)
            .map(|next| next.map(|chunk| chunk.map(Frame::data)))
    }
}

/// A player's connection that fails once a request head grows too long.
struct HeadLimit {
    stream: TcpStream,
    /// Bytes read since the last end of a head.
    head: usize,
    /// How much of `\r\n\r\n` was just read.
    matched: usize,
}

impl AsyncRead for HeadLimit {
    fn poll_read(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let before = buffer.filled().len();
        let result = Pin::new(&mut self.stream).poll_read(context, buffer);
        for byte in &buffer.filled()[before..] {
            const END: &[u8; 4] = b"\r\n\r\n";
            self.head += 1;
            self.matched = match *byte {
                b if b == END[self.matched] => self.matched + 1,
                b'\r' => 1,
                _ => 0,
            };
            if self.matched == END.len() {
                (self.head, self.matched) = (0, 0);
            }
            if self.head > MAX_HEAD {
                return Poll::Ready(Err(io::ErrorKind::InvalidData.into()));
            }
        }
        result
    }
}

impl AsyncWrite for HeadLimit {
    fn poll_write(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        data: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write(context, data)
    }

    fn poll_flush(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(context)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(context)
    }
}
