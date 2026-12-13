//! An origin of videos for the prefetch tests.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::{respond, Upstream};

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
