//! The prefetch scheduler: the window, the videos downloading at once, the
//! background, a failing video, and downloads that need no poll. Nothing here
//! reads the poll: the downloads end by themselves.

mod common;

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{eventually, respond, settle, Folder, Upstream};
use rncv_core::log;
use rncv_core::origin::Origin;
use rncv_core::prefetch::Status;
use rncv_core::server::Server;

const SEGMENTS: usize = 2;

/// What an origin of videos `/v<n>/index.m3u8` with two segments each did.
struct Videos {
    origin: Upstream,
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
    fn new(rule: impl Fn(&str) -> Option<u16> + Send + Sync + 'static) -> Self {
        Self::sized(SEGMENTS, rule)
    }

    /// The same with `segments` files in each playlist.
    fn sized(segments: usize, rule: impl Fn(&str) -> Option<u16> + Send + Sync + 'static) -> Self {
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

    fn plain() -> Self {
        Self::new(|_| None)
    }

    fn video(&self, n: usize) -> String {
        self.origin.url(&format!("/v{n}/index.m3u8"))
    }

    fn videos(&self, count: usize) -> Vec<String> {
        (0..count).map(|n| self.video(n)).collect()
    }

    fn segment(&self, video: usize, n: usize) -> String {
        self.origin.url(&format!("/v{video}/seg{n}.ts"))
    }

    fn at_most(&self) -> usize {
        self.most.load(Ordering::SeqCst)
    }

    fn widest(&self) -> usize {
        self.widest.load(Ordering::SeqCst)
    }

    fn in_flight(&self) -> usize {
        self.now.load(Ordering::SeqCst)
    }
}

fn serving(folder: &Folder) -> Server {
    common::caching(folder.0.clone())
}

fn finished(server: &Server, done: u64) {
    eventually("the prefetch to finish", || {
        let status = server.prefetch().status();
        status.idle() && status.done + status.failed >= done
    });
}

fn is_cached(folder: &Folder, address: &str) -> bool {
    folder
        .file(address)
        .metadata()
        .is_ok_and(|about| about.len() > 0)
}

#[test]
fn downloads_a_window_of_three_with_two_at_a_time_and_needs_no_poll() {
    let videos = Videos::plain();
    let folder = Folder::new();
    let server = serving(&folder);
    server.prefetch().configure(3.0, 2.0, true).unwrap();
    let accepted = server.prefetch().start(&videos.videos(3)).unwrap();
    assert_eq!(accepted, 3);
    // No poll, no request of a player: the core goes on alone.
    finished(&server, 3);
    let status = server.prefetch().status();
    assert_eq!((status.done, status.failed), (3, 0));
    for video in 0..3 {
        assert!(is_cached(&folder, &videos.video(video)), "playlist {video}");
        for segment in 0..SEGMENTS {
            assert!(
                is_cached(&folder, &videos.segment(video, segment)),
                "segment {segment} of {video}"
            );
        }
    }
    assert_eq!(videos.at_most(), 2, "two at once, never three");
}

#[test]
fn takes_only_the_window_of_a_longer_list_and_all_of_a_shorter_one() {
    let videos = Videos::plain();
    let folder = Folder::new();
    let server = serving(&folder);
    server.prefetch().configure(2.0, 1.0, true).unwrap();
    assert_eq!(server.prefetch().start(&videos.videos(5)).unwrap(), 2);
    finished(&server, 2);
    assert!(is_cached(&folder, &videos.video(1)));
    assert!(!is_cached(&folder, &videos.video(2)));

    // A window larger than the list: the whole list, and then it stops.
    let more = Videos::plain();
    server.prefetch().configure(10.0, 1.0, true).unwrap();
    assert_eq!(server.prefetch().start(&more.videos(2)).unwrap(), 2);
    finished(&server, 4);
    assert!(is_cached(&folder, &more.video(1)));
    settle();
    assert_eq!(server.prefetch().status().done, 4);
    assert_eq!(more.origin.requests(), 2 * (1 + SEGMENTS));
}

#[test]
fn a_window_of_zero_downloads_nothing_and_one_at_a_time_is_serial() {
    let videos = Videos::plain();
    let folder = Folder::new();
    let server = serving(&folder);
    server.prefetch().configure(0.0, 1.0, true).unwrap();
    assert_eq!(server.prefetch().start(&videos.videos(3)).unwrap(), 0);
    settle();
    assert_eq!(videos.origin.requests(), 0);
    assert!(server.prefetch().status().idle());

    server.prefetch().configure(3.0, 1.0, true).unwrap();
    server.prefetch().start(&videos.videos(3)).unwrap();
    finished(&server, 3);
    assert_eq!(videos.at_most(), 1);
}

#[test]
fn refuses_a_bad_window_and_a_bad_concurrency_and_downloads_nothing() {
    let videos = Videos::plain();
    let folder = Folder::new();
    let server = serving(&folder);
    let prefetch = server.prefetch();
    for (window, concurrency, field) in [
        (-1.0, 2.0, "prefetchWindow"),
        (1.5, 2.0, "prefetchWindow"),
        (f64::NAN, 2.0, "prefetchWindow"),
        (1001.0, 2.0, "prefetchWindow"),
        (3.0, 0.0, "prefetchConcurrency"),
        (3.0, -2.0, "prefetchConcurrency"),
        (3.0, 17.0, "prefetchConcurrency"),
        (3.0, f64::INFINITY, "prefetchConcurrency"),
    ] {
        let refused = prefetch.configure(window, concurrency, true).unwrap_err();
        assert_eq!(refused.field, field, "{window} {concurrency}");
    }
    // A refused setting changed nothing: the default window of three is in force.
    assert_eq!(prefetch.start(&videos.videos(5)).unwrap(), 3);
    finished(&server, 3);
    assert_eq!(prefetch.status().done, 3);
}

#[test]
fn background_off_pauses_at_the_end_of_the_file_and_on_goes_on() {
    // Off: no file of the first video is started in the background; the ones
    // in progress (`FILES_AT_ONCE` of its eight) end.
    let (open, wait) = common::gate();
    let held = Videos::sized(8, {
        let wait = Arc::clone(&wait);
        move |path| {
            if path.starts_with("/v0/seg") {
                common::wait_at(&wait);
            }
            None
        }
    });
    let folder = Folder::new();
    let server = serving(&folder);
    let prefetch = server.prefetch();
    prefetch.configure(2.0, 1.0, false).unwrap();
    prefetch.start(&held.videos(2)).unwrap();
    // The playlist and the first four files.
    eventually("the first segments to be asked", || {
        held.origin.requests() == 5
    });
    prefetch.set_in_background(true);
    assert!(prefetch.status().paused);
    for _ in 0..4 {
        open.send(()).unwrap();
    }
    eventually("the files in progress to end", || {
        is_cached(&folder, &held.segment(0, 3)) && held.in_flight() == 0
    });
    settle();
    let asked = held.origin.requests();
    assert_eq!(asked, 5, "nothing starts while paused");
    assert_eq!(prefetch.status().done, 0);
    assert!(!is_cached(&folder, &held.segment(0, 4)));

    prefetch.set_in_background(false);
    assert!(!prefetch.status().paused);
    for _ in 0..4 {
        open.send(()).unwrap();
    }
    finished(&server, 2);
    assert!(is_cached(&folder, &held.segment(1, 7)));

    // On: the app in the background changes nothing.
    let folder = Folder::new();
    let server = serving(&folder);
    let free = Videos::plain();
    server.prefetch().configure(2.0, 1.0, true).unwrap();
    server.prefetch().set_in_background(true);
    assert!(!server.prefetch().status().paused);
    server.prefetch().start(&free.videos(2)).unwrap();
    finished(&server, 2);
    assert!(is_cached(&folder, &free.segment(1, 1)));
}

#[test]
fn a_failing_video_is_a_log_event_and_the_others_finish() {
    log::configure("debug", 10_000.0).unwrap();
    let videos = Videos::new(|path| path.starts_with("/v1/").then_some(404));
    let folder = Folder::new();
    let server = serving(&folder);
    server.prefetch().configure(3.0, 2.0, true).unwrap();
    server.prefetch().start(&videos.videos(3)).unwrap();
    finished(&server, 3);
    let status: Status = server.prefetch().status();
    assert_eq!((status.done, status.failed), (2, 1));
    assert!(is_cached(&folder, &videos.segment(0, 1)));
    assert!(is_cached(&folder, &videos.segment(2, 1)));
    assert!(!is_cached(&folder, &videos.video(1)));

    let (events, _) = log::take_events();
    let failed: Vec<&String> = events
        .iter()
        .filter(|event| event.contains("prefetch_failed") && event.contains("\"status\":404"))
        .collect();
    assert_eq!(failed.len(), 1, "{events:#?}");
    assert!(failed[0].contains("\"reason\":\"origin-status\""));
    assert!(failed[0].contains("\"resource\":\"127.0.0.1/index.m3u8\""));
    assert!(events.iter().any(|event| event.contains("prefetch_done")));
}

#[test]
fn follows_only_the_first_variant_of_a_master_playlist() {
    let origin = Upstream::new(|head, stream| {
        let path = head.split(' ').nth(1).unwrap_or("");
        match path {
            "/master.m3u8" => respond(
                stream,
                200,
                "",
                b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\nhigh/index.m3u8\n",
            ),
            p if p.ends_with(".m3u8") => respond(stream, 200, "", b"#EXTM3U\n#EXTINF:1,\ns.ts\n#EXT-X-ENDLIST\n"),
            _ => respond(stream, 200, "", &[1u8; 100]),
        }
    });
    let folder = Folder::new();
    let server = serving(&folder);
    server
        .prefetch()
        .start(&[origin.url("/master.m3u8")])
        .unwrap();
    finished(&server, 1);
    assert!(is_cached(&folder, &origin.url("/low/s.ts")));
    assert!(!is_cached(&folder, &origin.url("/high/index.m3u8")));
}

#[test]
fn a_server_without_a_cache_has_nothing_to_fill() {
    let server = Server::start(0, Origin::platform().unwrap()).unwrap();
    let refused = server
        .prefetch()
        .start(&["http://127.0.0.1:1/a.mp4".to_string()]);
    assert_eq!(refused, Err(rncv_core::prefetch::Refused::NoCache));
}

#[test]
fn an_address_that_is_no_video_fails_without_stopping_the_rest() {
    let videos = Videos::plain();
    let folder = Folder::new();
    let server = serving(&folder);
    server.prefetch().configure(3.0, 1.0, true).unwrap();
    let mut list = vec!["not a url".to_string(), "ftp://h/v.mp4".to_string()];
    list.push(videos.video(0));
    server.prefetch().start(&list).unwrap();
    finished(&server, 3);
    let status = server.prefetch().status();
    assert_eq!((status.done, status.failed), (1, 2));
    assert!(is_cached(&folder, &videos.segment(0, 1)));
}

#[test]
fn the_files_of_one_video_download_at_the_same_time_but_not_all_at_once() {
    // Eight files of 80 ms each: one after the other is over 640 ms.
    let videos = Videos::sized(8, |_| None);
    let folder = Folder::new();
    let server = serving(&folder);
    server.prefetch().configure(1.0, 1.0, true).unwrap();
    let begun = std::time::Instant::now();
    server.prefetch().start(&videos.videos(1)).unwrap();
    finished(&server, 1);
    let took = begun.elapsed();
    for segment in 0..8 {
        assert!(is_cached(&folder, &videos.segment(0, segment)), "{segment}");
    }
    assert!(videos.widest() > 1, "the files came one after the other");
    assert!(videos.widest() <= 4, "more than four files at once");
    assert_eq!(videos.at_most(), 1, "one video at a time");
    assert!(took < Duration::from_millis(560), "took {took:?}");
}
