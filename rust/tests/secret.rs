//! The guarded server: every address it gives carries this start's secret, and
//! a request without exactly that secret is refused before anything happens.

mod common;

use std::ffi::{CStr, CString};
use std::sync::{Mutex, PoisonError};

use common::{denylist, eventually, proxied, respond, settle, Folder, Player, Upstream};
use rncv_core::ios::{
    rncv_core_free, rncv_core_secret, rncv_core_serve_guarded, rncv_core_start, rncv_core_stop,
};
use rncv_core::origin::Origin;
use rncv_core::server::{Cache, Server};

const MASTER: &[u8] = b"#EXTM3U\n\
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"en\",URI=\"audio.m3u8\"\n\
#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"\n\
v/index.m3u8\n";
const MEDIA: &[u8] =
    b"#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:1,\nseg.ts?e=1\n#EXT-X-ENDLIST\n";

fn origin() -> Upstream {
    Upstream::new(|head, stream| {
        let path = head.split(' ').nth(1).unwrap_or("");
        let body: &[u8] = match path {
            "/master.m3u8" => MASTER,
            path if path.ends_with(".m3u8") => MEDIA,
            _ => b"bytes",
        };
        respond(stream, 200, "", body);
    })
}

fn guarded(folder: &Folder) -> Server {
    let cache = Cache {
        folder: folder.0.clone(),
        denylist: denylist(),
    };
    Server::guarded(0, Origin::platform().unwrap(), cache).unwrap()
}

/// The request target for `address` with `secret`, as the proxy address has it.
fn carrying(address: &str, secret: &str) -> String {
    format!("{}&__rncv_secret={secret}", proxied(address))
}

fn ask(port: u16, target: &str) -> (u16, Vec<u8>) {
    Player::ask(port, "GET", target, "").whole()
}

/// Follows an address of a served playlist exactly as it is written.
fn follow(port: u16, address: &str) -> (u16, Vec<u8>) {
    common::follow(port, address).whole()
}

#[test]
fn every_rewritten_address_carries_the_secret_and_plays() {
    let origin = origin();
    let folder = Folder::new();
    let server = guarded(&folder);
    let (port, secret) = (server.port(), server.secret().unwrap().to_string());
    assert_eq!(secret.len(), 32);
    assert!(secret.bytes().all(|byte| byte.is_ascii_hexdigit()));

    let (status, master) = ask(port, &carrying(&origin.url("/master.m3u8"), &secret));
    assert_eq!(status, 200);
    let variants = common::served_addresses(&master);
    assert_eq!(variants.len(), 2, "{variants:?}");

    let suffix = format!("&__rncv_secret={secret}");
    for variant in &variants {
        assert!(variant.ends_with(&suffix), "{variant}");
        let (status, media) = follow(port, variant);
        assert_eq!(status, 200, "{variant}");
        let files = common::served_addresses(&media);
        assert_eq!(files.len(), 2, "{files:?}");
        for file in &files {
            assert!(file.ends_with(&suffix), "{file}");
            assert_eq!(follow(port, file), (200, b"bytes".to_vec()), "{file}");
        }
    }
    // The secret stays between the player and the server.
    for index in 0..origin.requests() {
        assert!(!origin.head(index).contains(&secret));
    }
    // The files on disk hold the origin's text, so they fit any start.
    for name in folder.names() {
        let kept = std::fs::read(folder.0.join(&name)).unwrap();
        assert!(!String::from_utf8_lossy(&kept).contains(&secret), "{name}");
    }
}

/// Refused with 403: the origin is not asked and nothing is written.
fn refuses(targets: impl Fn(&str, &str) -> Vec<String>) {
    let origin = origin();
    let folder = Folder::new();
    let server = guarded(&folder);
    let (port, secret) = (server.port(), server.secret().unwrap().to_string());

    for path in ["/seg.ts", "/master.m3u8"] {
        for target in targets(&proxied(&origin.url(path)), &secret) {
            for method in ["GET", "HEAD", "POST"] {
                let mut player = Player::ask(port, method, &target, "");
                assert_eq!(player.status(), 403, "{method} {target}");
            }
        }
    }
    settle();
    assert_eq!(origin.requests(), 0);
    assert!(folder.names().is_empty(), "{:?}", folder.names());
}

#[test]
fn a_secret_that_is_nearly_right_is_refused() {
    refuses(|target, secret| {
        let last = if secret.ends_with('0') { "1" } else { "0" };
        let short = &secret[..secret.len() - 1];
        [
            short.to_string(),
            format!("{secret}0"),
            format!("{short}{last}"),
        ]
        .iter()
        .map(|wrong| format!("{target}&__rncv_secret={wrong}"))
        .collect()
    });
}

#[test]
fn no_secret_an_empty_one_and_a_second_wrong_one_are_refused() {
    refuses(|target, secret| {
        vec![
            target.to_string(),
            format!("{target}&__rncv_secret="),
            format!("{target}&__rncv_secret"),
            format!("{target}&__rncv_secret={secret}&__rncv_secret=wrong"),
            format!("{target}&__rncv_secret=wrong&__rncv_secret={secret}"),
            // inside the origin address it is not the request's own parameter
            format!("{target}%3F__rncv_secret%3D{secret}"),
        ]
    });
}

#[test]
fn a_new_start_makes_a_new_secret_and_serves_what_was_kept() {
    let origin = origin();
    let folder = Folder::new();
    let address = origin.url("/seg.ts");

    let first = guarded(&folder);
    let old = first.secret().unwrap().to_string();
    assert_eq!(
        ask(first.port(), &carrying(&address, &old)),
        (200, b"bytes".to_vec())
    );
    eventually("the file", || folder.file(&address).is_file());
    drop(first);

    let second = guarded(&folder);
    let new = second.secret().unwrap().to_string();
    assert_ne!(old, new);
    let mut stale = Player::ask(second.port(), "GET", &carrying(&address, &old), "");
    assert_eq!(stale.status(), 403);
    assert_eq!(
        ask(second.port(), &carrying(&address, &new)),
        (200, b"bytes".to_vec())
    );
    assert_eq!(origin.requests(), 1, "served from the same cache file");
}

/// The apps' entry points share one server, so their tests take turns.
static APP: Mutex<()> = Mutex::new(());

/// The secret as an app reads it.
fn app_secret() -> Option<String> {
    let pointer = rncv_core_secret();
    if pointer.is_null() {
        return None;
    }
    // SAFETY: a string of the core, copied and then freed once.
    unsafe {
        let secret = CStr::from_ptr(pointer).to_str().unwrap().to_string();
        rncv_core_free(pointer);
        Some(secret)
    }
}

#[test]
fn the_server_of_the_apps_plain_start_refuses_a_stranger() {
    let _turn = APP.lock().unwrap_or_else(PoisonError::into_inner);
    let origin = origin();
    let address = origin.url("/seg.ts");
    let port = u16::try_from(rncv_core_start(0)).unwrap();
    let secret = app_secret().expect("a running server has a secret");

    for target in [proxied(&address), carrying(&address, &"0".repeat(32))] {
        let mut stranger = Player::ask(port, "GET", &target, "");
        assert_eq!(stranger.status(), 403, "{target}");
    }
    settle();
    assert_eq!(origin.requests(), 0);

    assert_eq!(
        ask(port, &carrying(&address, &secret)),
        (200, b"bytes".to_vec())
    );
    assert_eq!(origin.requests(), 1);

    rncv_core_stop();
    assert_eq!(app_secret(), None);
}

/// The entry points the apps call. A request with no origin address tells the
/// two answers apart without asking any origin.
#[test]
fn the_apps_server_asks_for_the_secret_it_hands_out() {
    let _turn = APP.lock().unwrap_or_else(PoisonError::into_inner);
    let folder = Folder::new();
    let path = CString::new(folder.0.to_str().unwrap()).unwrap();
    let list = CString::new("token\n").unwrap();

    // SAFETY: both strings outlive the call.
    let port = unsafe { rncv_core_serve_guarded(0, path.as_ptr(), list.as_ptr()) };
    let port = u16::try_from(port).unwrap();
    let secret_of_start = app_secret().expect("a running server has a secret");

    let mut stranger = Player::ask(port, "GET", "/index.m3u8", "");
    assert_eq!(stranger.status(), 403);
    let target = format!("/index.m3u8?__rncv_secret={secret_of_start}");
    let mut app = Player::ask(port, "GET", &target, "");
    assert_eq!(app.status(), 400);

    rncv_core_stop();
    assert_eq!(app_secret(), None);
}
