//! The prefetch scheduler: the window and the videos downloading at once. Nothing
//! here reads the poll: the downloads end by themselves.

mod common;

use common::videos::{Videos, SEGMENTS};
use common::{eventually, settle, Folder};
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
