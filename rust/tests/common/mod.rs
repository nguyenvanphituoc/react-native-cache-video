//! A scriptable origin, a player, and a throwaway cache folder.

#![allow(dead_code)]

use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rncv_core::cache_name;
use rncv_core::origin::Origin;
use rncv_core::server::{Cache, Server};

pub mod fake;
pub mod videos;

const PATIENCE: Duration = Duration::from_secs(10);

/// An origin that answers every request with what `handler` writes.
pub struct Upstream {
    pub port: u16,
    heads: Arc<Mutex<Vec<String>>>,
    stopped: Arc<AtomicBool>,
}

impl Upstream {
    pub fn new(handler: impl Fn(&str, &mut TcpStream) + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let heads = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&heads);
        let handler = Arc::new(handler);
        let stopped = Arc::new(AtomicBool::new(false));
        let stop = Arc::clone(&stopped);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                // Leaving drops the listener: connections are then refused.
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                let mut stream = stream.unwrap();
                let seen = Arc::clone(&seen);
                let handler = Arc::clone(&handler);
                std::thread::spawn(move || {
                    let head = read_head(&mut stream);
                    seen.lock().unwrap().push(head.clone());
                    handler(&head, &mut stream);
                });
            }
        });
        Self {
            port,
            heads,
            stopped,
        }
    }

    /// Takes the origin off the network.
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        let address = (Ipv4Addr::LOCALHOST, self.port);
        let _ = TcpStream::connect(address);
        eventually("the origin to stop", || {
            TcpStream::connect(address).is_err()
        });
    }

    /// Answers every request with one status and body.
    pub fn serving(status: u16, body: &'static [u8]) -> Self {
        Self::new(move |_, stream| respond(stream, status, "", body))
    }

    pub fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }

    pub fn requests(&self) -> usize {
        self.heads.lock().unwrap().len()
    }

    pub fn head(&self, index: usize) -> String {
        self.heads.lock().unwrap()[index].clone()
    }

    /// The path and query of every request, in order of arrival.
    pub fn paths(&self) -> Vec<String> {
        let heads = self.heads.lock().unwrap();
        heads
            .iter()
            .map(|head| head.split(' ').nth(1).unwrap_or("").to_string())
            .collect()
    }

    /// How many requests were for a path that starts with `prefix`.
    pub fn asked(&self, prefix: &str) -> usize {
        let paths = self.paths();
        paths.iter().filter(|path| path.starts_with(prefix)).count()
    }
}

/// Says the length of `body`, sends half of it and keeps the rest until `open`
/// is set. `false` when the other side gave up before that.
pub fn send_held(stream: &mut TcpStream, body: &[u8], open: &AtomicBool) -> bool {
    let head = format!(
        "HTTP/1.1 200 X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let half = body.len() / 2;
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(&body[..half]);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(20)));
    let started = Instant::now();
    while !open.load(Ordering::SeqCst) && started.elapsed() < PATIENCE {
        match stream.read(&mut [0u8]) {
            Ok(0) => return false,
            Err(error) if error.kind() == ErrorKind::ConnectionReset => return false,
            _ => {}
        }
    }
    stream.write_all(&body[half..]).is_ok()
}

/// A gate the origin waits at until the test opens it.
pub fn gate() -> (Sender<()>, Arc<Mutex<Receiver<()>>>) {
    let (open, wait) = channel();
    (open, Arc::new(Mutex::new(wait)))
}

pub fn wait_at(gate: &Arc<Mutex<Receiver<()>>>) {
    let _ = gate.lock().unwrap().recv_timeout(PATIENCE);
}

/// The request up to its empty line.
pub fn read_head(stream: &mut impl Read) -> String {
    let mut head = Vec::new();
    let mut byte = [0u8];
    while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).unwrap_or(0) == 1 {
        head.push(byte[0]);
    }
    String::from_utf8_lossy(&head).into_owned()
}

/// One whole answer with a `Content-Length`; `extra` is more header lines.
pub fn respond(stream: &mut TcpStream, status: u16, extra: &str, body: &[u8]) {
    let head = format!(
        "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n{extra}\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
}

/// A cache folder that is removed with the value.
pub struct Folder(pub PathBuf);

impl Folder {
    pub fn new() -> Self {
        static MADE: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "rncv-{}-{}",
            std::process::id(),
            MADE.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    /// The file that caches `address` with the default denylist of the tests.
    pub fn file(&self, address: &str) -> PathBuf {
        let name = cache_name::file_name(address, &denylist()).unwrap();
        cache_name::file_in(&self.0, &name)
    }

    /// Writes a file of `len` bytes called `name` in the folder.
    pub fn write(&self, name: &str, len: usize) {
        std::fs::write(self.0.join(name), vec![b'x'; len]).unwrap();
    }

    pub fn exists(&self, name: &str) -> bool {
        self.0.join(name).exists()
    }

    /// The names of everything in the folder.
    pub fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(&self.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
        // The names noted beside the folder go with it.
        let mut notes = self.0.clone().into_os_string();
        notes.push(".rncv-names");
        let _ = std::fs::remove_file(notes);
    }
}

pub fn denylist() -> Vec<String> {
    vec!["token".to_string()]
}

pub fn caching(folder: PathBuf) -> Server {
    let cache = Cache {
        folder,
        denylist: denylist(),
    };
    Server::caching(0, Origin::platform().unwrap(), cache).unwrap()
}

/// The request target that names `address`, as the proxy address does.
pub fn proxied(address: &str) -> String {
    let encoded: String = address.bytes().map(|byte| format!("%{byte:02X}")).collect();
    format!("/media?__hls_origin_url={encoded}")
}

/// Asks for an address of a served playlist, as the player would.
pub fn follow(port: u16, address: &str) -> Player {
    let target = address
        .strip_prefix(&format!("http://127.0.0.1:{port}"))
        .unwrap();
    Player::ask(port, "GET", target, "")
}

/// Every address of a served playlist: its lines and its `URI` attributes.
pub fn addresses(port: u16, address: &str) -> Vec<String> {
    let (status, body) = Player::get(port, address).whole();
    assert_eq!(status, 200, "{address}");
    served_addresses(&body)
}

pub fn served_addresses(body: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(body)
        .lines()
        .filter_map(|line| match line.split_once("URI=\"") {
            Some((_, rest)) => rest.split('"').next(),
            None => Some(line).filter(|line| line.starts_with("http")),
        })
        .map(String::from)
        .collect()
}

/// A player in the middle of reading one answer.
pub struct Player {
    stream: TcpStream,
    pub head: String,
    pub body: Vec<u8>,
    chunked: bool,
}

impl Player {
    pub fn ask(port: u16, method: &str, target: &str, headers: &str) -> Self {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        stream.set_read_timeout(Some(PATIENCE)).unwrap();
        write!(
            stream,
            "{method} {target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n{headers}\r\n"
        )
        .unwrap();
        Self {
            stream,
            head: String::new(),
            body: Vec::new(),
            chunked: false,
        }
    }

    pub fn get(port: u16, address: &str) -> Self {
        Self::ask(port, "GET", &proxied(address), "")
    }

    fn read_head(&mut self) {
        if self.head.is_empty() {
            self.head = read_head(&mut self.stream);
            self.chunked = self.header("transfer-encoding") == Some("chunked");
        }
    }

    pub fn status(&mut self) -> u16 {
        self.read_head();
        self.head.split(' ').nth(1).unwrap().parse().unwrap()
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.head.lines().find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.eq_ignore_ascii_case(name).then(|| value.trim())
        })
    }

    /// Waits until `count` bytes of the answer body, as sent, have arrived.
    pub fn read_at_least(&mut self, count: usize) {
        self.read_head();
        let mut buffer = [0u8; 4096];
        while self.body.len() < count {
            let read = self.stream.read(&mut buffer).unwrap();
            assert!(read > 0, "the answer ended after {} bytes", self.body.len());
            self.body.extend_from_slice(&buffer[..read]);
        }
    }

    /// The whole body, and whether the transfer was complete.
    pub fn finish(mut self) -> (Vec<u8>, bool) {
        self.read_head();
        let mut rest = Vec::new();
        let closed = self.stream.read_to_end(&mut rest).is_ok();
        self.body.extend(rest);
        if self.chunked {
            let (body, complete) = unchunk(&self.body);
            return (body, complete);
        }
        let complete = match self.header("content-length") {
            Some(length) => length.parse() == Ok(self.body.len()),
            None => closed,
        };
        (self.body, complete)
    }

    /// Status and body of an answer that must arrive whole.
    pub fn whole(mut self) -> (u16, Vec<u8>) {
        let status = self.status();
        let (body, complete) = self.finish();
        assert!(complete, "short transfer");
        (status, body)
    }
}

fn unchunk(mut data: &[u8]) -> (Vec<u8>, bool) {
    let mut body = Vec::new();
    loop {
        let Some(end) = data.windows(2).position(|w| w == b"\r\n") else {
            return (body, false);
        };
        let size = std::str::from_utf8(&data[..end]).unwrap();
        let size = usize::from_str_radix(size, 16).unwrap();
        if size == 0 {
            return (body, true);
        }
        let start = end + 2;
        if data.len() < start + size + 2 {
            body.extend_from_slice(&data[start..data.len().min(start + size)]);
            return (body, false);
        }
        body.extend_from_slice(&data[start..start + size]);
        data = &data[start + size + 2..];
    }
}

/// Waits for what a download does after its last byte left.
pub fn eventually(what: &str, check: impl Fn() -> bool) {
    let start = Instant::now();
    while !check() {
        assert!(start.elapsed() < PATIENCE, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Gives the server time to do something it must not do.
pub fn settle() {
    std::thread::sleep(Duration::from_millis(300));
}
