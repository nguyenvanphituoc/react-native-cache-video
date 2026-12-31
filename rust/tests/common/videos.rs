//! Origins of videos for the prefetch tests, and of patterned bodies, whose
//! every byte tells where it belongs, for the download tests.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::{eventually, gate, respond, wait_at, Player, Upstream};

pub const SEGMENTS: usize = 2;

/// What an origin of videos `/v<n>/index.m3u8` with two segments each did.
pub struct Videos {
    pub origin: Upstream,
    now: Arc<AtomicUsize>,
    /// The most videos with a request open at once.
    most: Arc<AtomicUsize>,
    /// The most requests open at once, of any videos.
    widest: Arc<AtomicUsize>,
}

/// The video a path belongs to: `/v3/seg0.ts` is `/v3`.
fn video_of(path: &str) -> String {
    path.split('/').nth(1).unwrap_or("").to_string()
}

impl Videos {
    /// `rule` answers a request first: `Some(status)` ends it with that status.
    pub fn new(rule: impl Fn(&str) -> Option<u16> + Send + Sync + 'static) -> Self {
        Self::sized(SEGMENTS, rule)
    }

    /// The same with `segments` files in each playlist.
    pub fn sized(
        segments: usize,
        rule: impl Fn(&str) -> Option<u16> + Send + Sync + 'static,
    ) -> Self {
        let (now, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let widest = Arc::new(AtomicUsize::new(0));
        let (inside, peak, wide) = (Arc::clone(&now), Arc::clone(&most), Arc::clone(&widest));
        let open = Arc::new(Mutex::new(HashMap::<String, usize>::new()));
        let origin = Upstream::new(move |head, stream| {
            let path = head.split(' ').nth(1).unwrap_or("").to_string();
            let video = video_of(&path);
            {
                let mut open = open.lock().unwrap();
                *open.entry(video.clone()).or_default() += 1;
                peak.fetch_max(open.values().filter(|n| **n > 0).count(), Ordering::SeqCst);
            }
            wide.fetch_max(inside.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
            match rule(&path) {
                Some(status) => respond(stream, status, "", b"no"),
                None if path.ends_with(".m3u8") => {
                    let list: String = (0..segments)
                        .map(|n| format!("#EXTINF:1,\nseg{n}.ts\n"))
                        .collect();
                    let text = format!("#EXTM3U\n#EXT-X-TARGETDURATION:1\n{list}#EXT-X-ENDLIST\n");
                    respond(
                        stream,
                        200,
                        "Content-Type: application/vnd.apple.mpegurl\r\n",
                        text.as_bytes(),
                    );
                }
                None => {
                    // Long enough for two videos to be seen at the same time.
                    std::thread::sleep(Duration::from_millis(80));
                    respond(stream, 200, "", &vec![7u8; 2000]);
                }
            }
            inside.fetch_sub(1, Ordering::SeqCst);
            if let Some(n) = open.lock().unwrap().get_mut(&video) {
                *n -= 1;
            }
        });
        Self {
            origin,
            now,
            most,
            widest,
        }
    }

    pub fn plain() -> Self {
        Self::new(|_| None)
    }

    pub fn video(&self, n: usize) -> String {
        self.origin.url(&format!("/v{n}/index.m3u8"))
    }

    pub fn videos(&self, count: usize) -> Vec<String> {
        (0..count).map(|n| self.video(n)).collect()
    }

    pub fn segment(&self, video: usize, n: usize) -> String {
        self.origin.url(&format!("/v{video}/seg{n}.ts"))
    }

    pub fn at_most(&self) -> usize {
        self.most.load(Ordering::SeqCst)
    }

    pub fn widest(&self) -> usize {
        self.widest.load(Ordering::SeqCst)
    }

    pub fn in_flight(&self) -> usize {
        self.now.load(Ordering::SeqCst)
    }
}

pub fn byte(at: usize) -> u8 {
    (at % 251) as u8
}

pub fn pattern(from: usize, to: usize) -> Vec<u8> {
    (from..to).map(byte).collect()
}

/// The bytes `from..to`, written a piece at a time.
pub fn send(stream: &mut TcpStream, from: usize, to: usize) {
    let mut at = from;
    while at < to {
        let end = to.min(at + 64 * 1024);
        if stream.write_all(&pattern(at, end)).is_err() {
            return;
        }
        at = end;
    }
}

pub fn head(stream: &mut TcpStream, length: usize) {
    let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n");
    let _ = stream.write_all(head.as_bytes());
}

/// An origin of `length` pattern bytes, with a `Content-Length`.
pub fn patterned(length: usize) -> Upstream {
    Upstream::new(move |_, stream| {
        head(stream, length);
        send(stream, 0, length);
    })
}

/// The same in chunks, with no length said.
pub fn unsaid(length: usize) -> Upstream {
    Upstream::new(move |_, stream| {
        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n");
        for at in (0..length).step_by(64 * 1024) {
            let piece = pattern(at, length.min(at + 64 * 1024));
            let _ = write!(stream, "{:x}\r\n", piece.len());
            let _ = stream.write_all(&piece);
            let _ = stream.write_all(b"\r\n");
        }
        let _ = stream.write_all(b"0\r\n\r\n");
    })
}

/// An origin that sends the first half, waits, then sends the rest.
pub fn halved(length: usize) -> (Upstream, std::sync::mpsc::Sender<()>) {
    let (open, closed) = gate();
    let origin = Upstream::new(move |_, stream| {
        head(stream, length);
        send(stream, 0, length / 2);
        wait_at(&closed);
        send(stream, length / 2, length);
    });
    (origin, open)
}

/// Reads the whole body, checking it a piece at a time and holding none of it.
/// `pause` waits this many milliseconds after every mebibyte.
pub fn read_checked(mut player: Player, status: u16, length: usize, pause: u64) {
    assert_eq!(player.status(), status);
    let mut at = 0;
    let mut mebibytes = 0;
    while at < length {
        player.read_at_least(1);
        assert!(
            player.body == pattern(at, at + player.body.len()),
            "at {at}"
        );
        at += player.body.len();
        player.body.clear();
        if at / (1 << 20) > mebibytes {
            mebibytes = at / (1 << 20);
            std::thread::sleep(std::time::Duration::from_millis(pause));
        }
    }
    assert_eq!(at, length);
}

/// Whether the file holds exactly the `length` pattern bytes, read in pieces.
pub fn holds(file: &Path, length: usize) -> bool {
    let Ok(mut file) = std::fs::File::open(file) else {
        return false;
    };
    let mut buffer = vec![0; 64 * 1024];
    let mut at = 0;
    loop {
        match file.read(&mut buffer).unwrap() {
            0 => return at == length,
            read => {
                if buffer[..read] != pattern(at, at + read) {
                    return false;
                }
                at += read;
            }
        }
    }
}

pub fn kept(file: &Path, length: usize) {
    eventually("the whole file to be kept", || {
        std::fs::metadata(file).is_ok_and(|about| about.len() == length as u64)
    });
}
