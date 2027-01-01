//! The prefetch scheduler: the background, a failing video, and downloads that
//! need no poll. Nothing here reads the poll: the downloads end by themselves.

mod common;

use std::sync::Arc;
use std::time::Duration;

use common::videos::Videos;
use common::{eventually, respond, settle, Folder, Upstream};
use rncv_core::log;
use rncv_core::origin::Origin;
use rncv_core::prefetch::Status;
use rncv_core::server::Server;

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
    server.prefetch().set_segment_count(8.0).unwrap();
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
    server.prefetch().set_segment_count(8.0).unwrap();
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
