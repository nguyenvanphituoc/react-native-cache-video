//! How a hop ends: its errors, what is kept of a body, cancellation,
//! backpressure and what is told too late or about no hop.

mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::fake::Wire;
use common::{eventually, proxied, settle, Folder, Player};
use hyper::{HeaderMap, Method};
use rncv_core::origin::SILENCE;
use rncv_core::origin::{Flow, HopRequest, OriginError, Relay, Transport, DECODED, DELIMITED};
use url::Url;

const MIB: usize = 1 << 20;

fn get(port: u16, address: &str) -> Player {
    Player::ask(port, "GET", &proxied(address), "")
}

/// A request that is passed to the origin: nothing of it is kept, and it is
/// read at the player's pace.
fn open_range(port: u16, address: &str) -> Player {
    Player::ask(port, "GET", &proxied(address), "Range: bytes=0-\r\n")
}

#[test]
fn says_why_a_hop_failed() {
    let wire = Wire::new(Duration::from_millis(300), |hand| {
        match hand.asked.url.rsplit('/').next().unwrap() {
            "certificate.ts" => hand.end(Err(OriginError::CertificateRefused), 0),
            "private.ts" => hand.end(Err(OriginError::PrivateAddress), 0),
            "gone.ts" => hand.end(Err(OriginError::Unreachable), 0),
            // An end without an answer is not a success.
            "nothing.ts" => hand.end(Ok(()), 0),
            // Bytes of no answer.
            "early.ts" => drop(hand.send(b"x")),
            _ => {}
        }
    });
    let folder = Folder::new();
    let server = wire.server(&folder);
    for (file, status, reason) in [
        ("certificate.ts", 502, "origin certificate refused"),
        ("private.ts", 403, "private origin refused"),
        ("gone.ts", 502, "origin unreachable"),
        ("nothing.ts", 502, "origin unreachable"),
        ("early.ts", 502, "origin unreachable"),
        ("silent.ts", 502, "origin unreachable"),
    ] {
        let address = format!("http://public.test/{file}");
        let expected = (status, format!("rncv-core: {reason}").into_bytes());
        assert_eq!(get(server.port(), &address).whole(), expected, "{file}");
    }
    assert!(folder.names().is_empty());
}

#[test]
fn keeps_only_a_body_whose_end_can_be_trusted() {
    let wire = Wire::scripted(|hand| {
        let file = hand.asked.url.rsplit('/').next().unwrap().to_string();
        let flags = match file.as_str() {
            "framed.ts" => DELIMITED,
            _ => 0,
        };
        let length = match file.as_str() {
            "length.ts" | "short.ts" => "content-length:5\n",
            // The compressed length of a body the platform unpacked.
            "decoded.ts" => "content-length:3\ncontent-encoding:gzip\n",
            _ => "",
        };
        let decoded = if file == "decoded.ts" { DECODED } else { 0 };
        hand.head(200, length, flags | decoded);
        hand.send(if file == "short.ts" { b"vid" } else { b"video" });
        let end = match file.as_str() {
            "broken.ts" => Err(OriginError::Unreachable),
            _ => Ok(()),
        };
        // Some platforms know the framing only at the end.
        let flags = match file.as_str() {
            "late.ts" | "decoded.ts" | "broken.ts" => DELIMITED,
            _ => 0,
        };
        hand.end(end, flags);
    });
    let folder = Folder::new();
    let server = wire.server(&folder);
    for (file, kept) in [
        ("length.ts", true),
        ("framed.ts", true),
        ("late.ts", true),
        ("decoded.ts", true),
        ("closed.ts", false),
        ("short.ts", false),
        ("broken.ts", false),
    ] {
        let address = format!("http://public.test/{file}");
        let mut player = get(server.port(), &address);
        assert_eq!(player.status(), 200, "{file}");
        assert_eq!(player.header("content-encoding"), None, "{file}");
        let (body, complete) = player.finish();
        if kept {
            assert_eq!((&body[..], complete), (&b"video"[..], true), "{file}");
            eventually(file, || folder.file(&address).is_file());
        } else {
            settle();
            assert!(!folder.file(&address).is_file(), "{file}");
        }
    }
}

/// An iOS transport reports a body cut between two chunks as a clean end, so
/// what arrived is not the length of the file.
#[test]
fn a_clean_close_does_not_give_the_length_of_a_range() {
    let wire = Wire::scripted(|hand| {
        if hand.asked.headers.contains_key("range") {
            hand.answer(206, "content-range:bytes 3-4/5\n", b"eo");
        } else {
            hand.head(200, "", 0);
            hand.send(b"vid");
            hand.end(Ok(()), 0);
        }
    });
    let folder = Folder::new();
    let server = wire.server(&folder);
    let path = proxied("http://public.test/a.mp4");
    let player = Player::ask(server.port(), "GET", &path, "Range: bytes=3-4\r\n");
    assert_eq!(player.whole(), (206, b"eo".to_vec()));
}

#[test]
fn stops_the_hop_of_a_player_that_left() {
    let (first, begun) = channel();
    let first = Mutex::new(first);
    let wire = Wire::scripted(move |hand| {
        hand.head(200, "", DELIMITED);
        hand.send(b"start");
        first.lock().unwrap().send(hand.asked.id).unwrap();
        // The origin stays on, and sends no more.
        std::thread::sleep(Duration::from_secs(5));
    });
    let folder = Folder::new();
    let server = wire.server(&folder);
    let mut player = open_range(server.port(), "http://public.test/a.ts");
    player.read_at_least(5);
    let id = begun.recv().unwrap();
    assert!(!wire.was_cancelled(id));
    drop(player);
    assert!(wire.cancels(id), "the hop goes on");
}

#[test]
fn stops_every_hop_with_the_server() {
    let wire = Wire::scripted(|_| {});
    let folder = Folder::new();
    let server = wire.server(&folder);
    let _player = get(server.port(), "http://public.test/a.ts");
    eventually("the hop", || wire.started().len() == 1);
    let id = wire.started()[0].id;
    drop(server);
    assert!(wire.cancels(id), "the hop goes on");
}

#[test]
fn keeps_saying_pause_to_a_platform_that_goes_on() {
    let (told, flows) = channel();
    let wire = Wire::scripted(move |hand| {
        hand.head(200, "", DELIMITED);
        // Not what a platform should do: it goes on without waiting.
        let said = [vec![7; MIB], vec![7; 1], vec![7; 1]]
            .map(|bytes| hand.relay.data(hand.asked.id, &bytes));
        told.send(said).unwrap();
    });
    // The body is never read, so nothing of it drains.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    let answer = runtime.block_on(wire.relay.send(HopRequest {
        method: Method::GET,
        url: Url::parse("http://public.test/big.ts").unwrap(),
        headers: HeaderMap::new(),
        allow_private: false,
    }));
    assert!(answer.is_ok());
    assert_eq!(flows.recv().unwrap(), [Flow::Pause; 3]);
}

#[test]
fn pauses_a_slow_consumer_without_holding_back_the_others() {
    let passed = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&passed);
    let wire = Wire::scripted(move |hand| {
        if hand.asked.url.ends_with("small.ts") {
            return hand.answer(200, "", b"small");
        }
        hand.head(200, "", DELIMITED);
        while counted.load(Ordering::SeqCst) < 32 * MIB && hand.send(&[7; 64 * 1024]) {
            counted.fetch_add(64 * 1024, Ordering::SeqCst);
        }
        hand.end(Ok(()), 0);
    });
    let folder = Folder::new();
    let server = wire.server(&folder);
    let mut slow = open_range(server.port(), "http://public.test/big.ts");
    slow.read_at_least(1);
    let id = wire.started()[0].id;
    // Not read any more: once the socket is full the platform is held, far
    // from the whole body.
    std::thread::sleep(Duration::from_millis(500));
    let held = passed.load(Ordering::SeqCst);
    assert!(
        held < 16 * MIB,
        "{held} bytes taken of a player that reads none"
    );
    settle();
    assert_eq!(passed.load(Ordering::SeqCst), held);
    let resumed = wire.resumes(id);

    let other = get(server.port(), "http://public.test/small.ts").whole();
    assert_eq!(other, (200, b"small".to_vec()));

    let (body, complete) = slow.finish();
    assert!(complete && body.len() == 32 * MIB, "{}", body.len());
    assert_eq!(passed.load(Ordering::SeqCst), 32 * MIB);
    assert!(wire.resumes(id) > resumed);
}

#[test]
fn a_body_that_goes_silent_is_cut_and_stopped() {
    let wire = Wire::new(Duration::from_millis(300), |hand| {
        hand.head(200, "content-length:10\n", 0);
        hand.send(b"half.");
        std::thread::sleep(Duration::from_secs(2));
        // Too late: the hop is over.
        assert!(!hand.send(b"more."));
        hand.end(Ok(()), DELIMITED);
    });
    let folder = Folder::new();
    let server = wire.server(&folder);
    let player = open_range(server.port(), "http://public.test/a.ts");
    assert_eq!(player.finish(), (b"half.".to_vec(), false));
    assert!(wire.cancels(wire.started()[0].id));
}

#[test]
fn ignores_what_is_told_about_no_hop_or_after_its_end() {
    let relay = Relay::new(SILENCE);
    relay.respond(9, 200, b"a:b\n", 0);
    assert_eq!(relay.data(9, b"x"), Flow::Gone);
    relay.finish(9, Ok(()), 0);

    let (late, over) = channel();
    let late = Mutex::new(late);
    let wire = Wire::scripted(move |hand| {
        hand.answer(200, "", b"first");
        // After the end: a second answer, more bytes and another end.
        hand.head(500, "content-length:1\n", 0);
        let flow = hand.relay.data(hand.asked.id, b"tail");
        hand.end(Err(OriginError::CertificateRefused), 0);
        late.lock().unwrap().send(flow).unwrap();
    });
    let folder = Folder::new();
    let server = wire.server(&folder);
    let answer = get(server.port(), "http://public.test/a.ts").whole();
    assert_eq!(answer, (200, b"first".to_vec()));
    assert_eq!(over.recv().unwrap(), Flow::Gone);
}
