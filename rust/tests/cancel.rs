//! What the app's cache index is told, and what it can stop: reports of the
//! files the core writes, cancelling a video while it is downloading, and the
//! totals of parts kept earlier.

mod common;

use std::ffi::{CStr, CString};
use std::sync::{Arc, Mutex};

use common::*;
use rncv_core::ios::{
    rncv_core_cancel, rncv_core_free, rncv_core_poll, rncv_core_save_totals, rncv_core_serve,
    rncv_core_stop,
};
use rncv_core::server::Server;
use serde_json::{json, Value};

const PLAYLIST: &[u8] = b"#EXTM3U\n#EXTINF:2,\nseg0.ts\n#EXTINF:2,\nseg1.ts\n#EXT-X-ENDLIST\n";
const SLOW: &[u8] = b"0123456789";

fn name(folder: &Folder, address: &str) -> String {
    let file = folder.file(address);
    file.file_name().unwrap().to_str().unwrap().to_string()
}

fn ranged(name: &str, from: u64, to: u64) -> String {
    let (stem, extension) = name.rsplit_once('.').unwrap();
    format!("{stem}-{from}-{to}.{extension}")
}

fn take(server: &Server) -> Value {
    serde_json::from_str(&server.journal().take(server.port())).unwrap()
}

fn cancel(server: &Server, playlist: &str, listed: bool) -> Vec<String> {
    serde_json::from_str(&server.journal().cancel(playlist, listed)).unwrap()
}

fn sorted(mut names: Vec<String>) -> Vec<String> {
    names.sort();
    names
}

/// A playlist of two segments; the second stops half-way at the gate.
struct Slow {
    origin: Upstream,
    open: std::sync::mpsc::Sender<()>,
}

fn slow_origin() -> Slow {
    let (open, gate) = gate();
    let origin = Upstream::new(move |head, stream| {
        use std::io::Write;
        if head.contains("index.m3u8") {
            respond(stream, 200, "", PLAYLIST);
        } else if head.contains("seg1") {
            let _ = write!(
                stream,
                "HTTP/1.1 200 X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                SLOW.len()
            );
            let _ = stream.write_all(&SLOW[..5]);
            wait_at(&gate);
            let _ = stream.write_all(&SLOW[5..]);
        } else {
            respond(stream, 200, "", b"first");
        }
    });
    Slow { origin, open }
}

#[test]
fn remove_during_a_download() {
    let slow = slow_origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let playlist = slow.origin.url("/v/index.m3u8");
    let segments = addresses(server.port(), &playlist);
    let video = name(&folder, &playlist);
    let seg0 = name(&folder, &slow.origin.url("/v/seg0.ts"));
    let seg1 = name(&folder, &slow.origin.url("/v/seg1.ts"));
    follow(server.port(), &segments[0]).whole();
    eventually("the first segment", || folder.names().contains(&seg0));

    let mut player = follow(server.port(), &segments[1]);
    player.read_at_least(5);
    assert_eq!(take(&server)["busy"], json!([video]));

    let files = cancel(&server, &video, true);
    assert_eq!(
        sorted(files),
        sorted(vec![video.clone(), seg0.clone(), seg1.clone()])
    );
    // What the app does next: it deletes the named files.
    for file in folder.names() {
        let _ = std::fs::remove_file(folder.0.join(file));
    }

    slow.open.send(()).unwrap();
    assert_eq!(player.whole(), (200, SLOW.to_vec()));
    eventually("the download to end", || take(&server)["busy"] == json!([]));
    assert_eq!(folder.names(), Vec::<String>::new(), "nothing came back");

    // The player goes on, without the playlist: served, not written.
    assert_eq!(follow(server.port(), &segments[0]).whole().0, 200);
    settle();
    assert_eq!(folder.names(), Vec::<String>::new());
    assert_eq!(take(&server)["reports"], json!([]));

    // The playlist asked for again lets the video be written again.
    addresses(server.port(), &playlist);
    follow(server.port(), &segments[0]).whole();
    eventually("the segment kept again", || folder.names().contains(&seg0));
    assert_eq!(
        take(&server)["reports"],
        json!([
            { "kind": "playlist", "file": video, "status": "MISS", "bytes": PLAYLIST.len() },
            { "kind": "file", "owner": video, "file": seg0, "bytes": 5 },
        ])
    );
}

#[test]
fn reports_not_yet_taken_are_dropped_with_the_video() {
    let origin = Upstream::serving(200, PLAYLIST);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let first = origin.url("/a/index.m3u8");
    let second = origin.url("/b/index.m3u8");
    addresses(server.port(), &first);
    addresses(server.port(), &second);

    cancel(&server, &name(&folder, &first), false);

    let reports = take(&server)["reports"].clone();
    assert_eq!(reports.as_array().unwrap().len(), 1, "{reports}");
    assert_eq!(reports[0]["file"], json!(name(&folder, &second)));
}

#[test]
fn a_playlist_in_flight_when_cancelled_is_not_written() {
    let (open, gate) = gate();
    let origin = Upstream::new(move |_, stream| {
        wait_at(&gate);
        respond(stream, 200, "", PLAYLIST);
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let playlist = origin.url("/v/index.m3u8");
    let player = Player::get(server.port(), &playlist);
    eventually("the origin to be asked", || origin.requests() == 1);

    cancel(&server, "", true);
    open.send(()).unwrap();

    assert_eq!(player.whole().0, 200);
    assert_eq!(folder.names(), Vec::<String>::new());
    assert_eq!(take(&server)["reports"], json!([]));
}

/// A master that lists a relative variant with a query (cached without it), and
/// a variant of byte ranges over one media file.
#[test]
fn ranged_files_and_names_taken_from_the_master() {
    let origin = Upstream::new(|head, stream| {
        if head.contains("master.m3u8") {
            let master = b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8?v=2\n";
            respond(stream, 200, "", master);
        } else if head.contains("low.m3u8") {
            let low = b"#EXTM3U\n#EXTINF:2,\n#EXT-X-BYTERANGE:4@0\nmedia.m4s?v=2\n";
            respond(stream, 200, "", low);
        } else {
            respond(stream, 206, "Content-Range: bytes 0-3/100\r\n", b"abcd");
        }
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let master = origin.url("/v/master.m3u8");
    let variant = addresses(server.port(), &master).remove(0);
    let (status, body) = follow(server.port(), &variant).whole();
    assert_eq!(status, 200);
    let media = served_addresses(&body).remove(0);
    let target = media
        .strip_prefix(&format!("http://127.0.0.1:{}", server.port()))
        .unwrap();
    let ask = || Player::ask(server.port(), "GET", target, "Range: bytes=0-3\r\n").whole();
    assert_eq!(ask().0, 206);

    // The names JavaScript gives these relative lines: without the query.
    let master = name(&folder, &master);
    let low = name(&folder, &origin.url("/v/low.m3u8"));
    let part = ranged(&name(&folder, &origin.url("/v/media.m4s")), 0, 3);
    eventually("the part", || folder.names().contains(&part));
    let reported = json!({
        "kind": "file", "owner": low, "file": part, "bytes": 4, "total": 100
    });
    assert_eq!(take(&server)["reports"][2], reported);

    // A hit is reported too, with the total.
    assert_eq!(ask().0, 206);
    assert_eq!(take(&server)["reports"], json!([reported]));

    assert_eq!(cancel(&server, &master, false), vec![master.clone()]);
    assert_eq!(
        sorted(cancel(&server, &master, true)),
        sorted(vec![master, low, part])
    );
}

#[test]
fn the_master_of_a_busy_variant_is_busy() {
    let (open, gate) = gate();
    let origin = Upstream::new(move |head, stream| {
        if head.contains("master.m3u8") {
            let master = b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8\n";
            respond(stream, 200, "", master);
        } else if head.contains("low.m3u8") {
            respond(stream, 200, "", PLAYLIST);
        } else {
            wait_at(&gate);
            respond(stream, 200, "", b"segment");
        }
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let master = origin.url("/v/master.m3u8");
    let variant = addresses(server.port(), &master).remove(0);
    let (_, body) = follow(server.port(), &variant).whole();
    let player = follow(server.port(), &served_addresses(&body)[0]);
    eventually("the segment to be asked", || origin.requests() == 3);

    let busy: Vec<String> = serde_json::from_value(take(&server)["busy"].clone()).unwrap();
    assert_eq!(
        sorted(busy),
        sorted(vec![
            name(&folder, &master),
            name(&folder, &origin.url("/v/low.m3u8"))
        ])
    );
    open.send(()).unwrap();
    player.whole();
}

#[test]
fn the_outcome_of_each_playlist_request_is_reported() {
    let up = Arc::new(Mutex::new(200));
    let status = Arc::clone(&up);
    let origin = Upstream::new(move |_, stream| {
        respond(stream, *status.lock().unwrap(), "", PLAYLIST);
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let playlist = origin.url("/v/index.m3u8");
    let other = origin.url("/w/index.m3u8");
    addresses(server.port(), &playlist);
    *up.lock().unwrap() = 500;
    addresses(server.port(), &playlist);
    assert_eq!(Player::get(server.port(), &other).whole().0, 500);

    let video = name(&folder, &playlist);
    let length = PLAYLIST.len();
    assert_eq!(
        take(&server)["reports"],
        json!([
            { "kind": "playlist", "file": video, "status": "MISS", "bytes": length },
            { "kind": "playlist", "file": video, "status": "STALE-FALLBACK", "bytes": length },
            { "kind": "playlist", "file": name(&folder, &other), "status": "MISS" },
        ])
    );
}

/// The calls the iOS module makes. The only test that uses the app's one server
/// and journal.
#[test]
fn the_native_boundary() {
    let owned = |pointer: *mut std::ffi::c_char| {
        assert!(!pointer.is_null());
        // SAFETY: a string the core just returned, freed once.
        unsafe {
            let text = CStr::from_ptr(pointer).to_str().unwrap().to_string();
            rncv_core_free(pointer);
            serde_json::from_str::<Value>(&text).unwrap()
        }
    };
    assert_eq!(
        owned(rncv_core_poll()),
        json!({ "port": 0, "busy": [], "reports": [] })
    );

    let origin = Upstream::serving(500, b"no");
    let folder = Folder::new();
    let address = origin.url("/v/media.m4s");
    let part = ranged(&name(&folder, &address), 10, 13);
    std::fs::write(folder.0.join(&part), b"abcd").unwrap();

    // A part kept before the app was launched again: its total comes from the
    // app's index.
    let path = CString::new(folder.0.to_str().unwrap()).unwrap();
    let totals = CString::new(format!("100\t{part}\nbroken\n7\t../outside\n")).unwrap();
    let denylist = CString::new("token\n").unwrap();
    // SAFETY: NUL-terminated strings that outlive the calls.
    let port = unsafe {
        rncv_core_save_totals(path.as_ptr(), totals.as_ptr());
        rncv_core_save_totals(std::ptr::null(), totals.as_ptr());
        rncv_core_serve(0, path.as_ptr(), denylist.as_ptr())
    };
    let port = u16::try_from(port).unwrap();
    // The stored copy of the playlist: what the part will be listed under.
    let playlist = origin.url("/v/index.m3u8");
    std::fs::write(folder.file(&playlist), PLAYLIST).unwrap();
    assert_eq!(Player::get(port, &playlist).whole().0, 200);
    let mut player = Player::ask(port, "GET", &proxied(&address), "Range: bytes=10-13\r\n");
    assert_eq!(player.status(), 206);
    assert_eq!(player.header("content-range"), Some("bytes 10-13/100"));

    let polled = owned(rncv_core_poll());
    assert_eq!(polled["port"], json!(port));
    assert_eq!(polled["reports"][1]["total"], json!(100));
    let all = CString::new("").unwrap();
    // SAFETY: as above; null is answered with null.
    unsafe {
        assert!(rncv_core_cancel(std::ptr::null(), 1).is_null());
        let files = owned(rncv_core_cancel(all.as_ptr(), 1));
        assert_eq!(
            sorted(serde_json::from_value(files).unwrap()),
            sorted(vec![part, name(&folder, &playlist)])
        );
    }

    rncv_core_stop();
    assert_eq!(owned(rncv_core_poll())["port"], json!(0));
}
