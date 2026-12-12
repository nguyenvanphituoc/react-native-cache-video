//! Byte ranges: `bytes=a-b` is answered 206 and kept under a name of its own,
//! the name JavaScript gives it; nothing partial ever becomes a whole file.

mod common;

use std::path::PathBuf;

use common::{caching, eventually, proxied, respond, settle, Folder, Player, Upstream};

const FILE: &[u8] = b"0123456789";

/// An origin that holds `FILE` and honours `bytes=a-b`; every other range gets
/// a fixed 206, and no range the whole file.
fn origin() -> Upstream {
    Upstream::new(|head, stream| {
        let range = head
            .lines()
            .find_map(|line| line.strip_prefix("range: "))
            .map(str::trim);
        let Some(range) = range else {
            return respond(stream, 200, "", FILE);
        };
        let asked = range
            .strip_prefix("bytes=")
            .and_then(|r| r.split_once('-'))
            .and_then(|(a, b)| Some((a.parse::<usize>().ok()?, b.parse::<usize>().ok()?)));
        match asked {
            Some((from, to)) if from <= to => {
                let to = to.min(FILE.len() - 1);
                let extra = format!("Content-Range: bytes {from}-{to}/{}\r\n", FILE.len());
                respond(stream, 206, &extra, &FILE[from..=to]);
            }
            _ => respond(stream, 206, "Content-Range: bytes 4-9/10\r\n", b"456789"),
        }
    })
}

/// Status, `Content-Range` and body of one ranged request.
fn ranged(port: u16, address: &str, range: &str) -> (u16, Option<String>, Vec<u8>) {
    let header = format!("Range: {range}\r\n");
    let mut player = Player::ask(port, "GET", &proxied(address), &header);
    let status = player.status();
    let content_range = player.header("content-range").map(String::from);
    let (body, complete) = player.finish();
    assert!(complete, "short transfer");
    (status, content_range, body)
}

fn partial(content_range: &str, body: &[u8]) -> (u16, Option<String>, Vec<u8>) {
    (206, Some(content_range.to_string()), body.to_vec())
}

/// The file `<name>-<from>-<to>.<extension>` of `address`.
fn part_file(folder: &Folder, address: &str, from: u64, to: u64) -> PathBuf {
    let whole = folder.file(address);
    let stem = whole.file_stem().unwrap().to_str().unwrap();
    folder.0.join(format!("{stem}-{from}-{to}.ts"))
}

#[test]
fn answers_a_missed_range_with_206_and_keeps_it_under_the_ranged_name() {
    let origin = origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");
    let file = part_file(&folder, &address, 2, 5);
    let expected = partial("bytes 2-5/10", b"2345");

    assert_eq!(ranged(server.port(), &address, "bytes=2-5"), expected);
    eventually("the part", || file.is_file());
    assert_eq!(std::fs::read(&file).unwrap(), b"2345");
    assert!(!folder.file(&address).exists());
    assert_eq!(folder.names().len(), 1);

    assert_eq!(ranged(server.port(), &address, "bytes=2-5"), expected);
    assert_eq!(origin.requests(), 1);
}

#[test]
fn serves_the_first_byte_the_last_byte_and_a_range_past_the_end() {
    let origin = origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");
    let port = server.port();

    for _ in 0..2 {
        for (range, content_range, body) in [
            ("bytes=0-0", "bytes 0-0/10", &b"0"[..]),
            ("bytes=9-9", "bytes 9-9/10", b"9"),
            ("bytes=8-99", "bytes 8-9/10", b"89"),
        ] {
            assert_eq!(
                ranged(port, &address, range),
                partial(content_range, body),
                "{range}"
            );
        }
        eventually("the parts", || folder.names().len() == 3);
    }
    assert_eq!(origin.requests(), 3);
}

#[test]
fn cuts_a_range_from_the_whole_file() {
    let origin = origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");
    std::fs::write(folder.file(&address), FILE).unwrap();
    let port = server.port();

    for (range, content_range, body) in [
        ("bytes=0-0", "bytes 0-0/10", &b"0"[..]),
        ("bytes=3-6", "bytes 3-6/10", b"3456"),
        ("bytes=9-9", "bytes 9-9/10", b"9"),
        ("bytes=7-18446744073709551615", "bytes 7-9/10", b"789"),
    ] {
        assert_eq!(
            ranged(port, &address, range),
            partial(content_range, body),
            "{range}"
        );
    }
    let mut head = Player::ask(port, "HEAD", &proxied(&address), "Range: bytes=3-6\r\n");
    assert_eq!(head.status(), 206);
    assert_eq!(head.header("content-length"), Some("4"));
    assert_eq!(head.header("content-range"), Some("bytes 3-6/10"));
    assert_eq!(origin.requests(), 0);
    assert_eq!(folder.names().len(), 1);
}

#[test]
fn stores_nothing_for_an_open_range_several_ranges_or_garbage() {
    let origin = origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");

    for range in [
        "bytes=4-",
        "bytes=0-1,4-5",
        "bytes=-6",
        "bytes=5-2",
        "bytes=+1-3",
        "chunks",
    ] {
        assert_eq!(ranged(server.port(), &address, range).0, 206, "{range}");
    }
    settle();
    assert!(folder.names().is_empty(), "{:?}", folder.names());
    assert_eq!(origin.requests(), 6);
}

#[test]
fn keeps_no_206_that_is_not_the_range_asked_for() {
    // another start, another end, too few bytes, no Content-Range
    let origin = Upstream::new(|head, stream| {
        let (extra, body): (&str, &[u8]) = if head.contains("/start") {
            ("Content-Range: bytes 0-3/10\r\n", b"0123")
        } else if head.contains("/end") {
            ("Content-Range: bytes 2-3/10\r\n", b"23")
        } else if head.contains("/short") {
            ("Content-Range: bytes 2-5/10\r\n", b"23")
        } else {
            ("", b"2345")
        };
        respond(stream, 206, extra, body);
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());

    for path in ["/start.ts", "/end.ts", "/short.ts", "/bare.ts"] {
        assert_eq!(
            ranged(server.port(), &origin.url(path), "bytes=2-5").0,
            206,
            "{path}"
        );
    }
    settle();
    assert!(folder.names().is_empty(), "{:?}", folder.names());
}

#[test]
fn answers_a_kept_range_206_with_a_saved_total_and_200_without() {
    let origin = origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    // Files as the JavaScript proxy leaves them.
    let told = origin.url("/told.ts");
    let untold = origin.url("/untold.ts");
    for address in [&told, &untold] {
        std::fs::write(part_file(&folder, address, 2, 5), b"2345").unwrap();
    }
    rncv_core::save_total(part_file(&folder, &told, 2, 5), 10);

    assert_eq!(
        ranged(server.port(), &told, "bytes=2-5"),
        partial("bytes 2-5/10", b"2345")
    );
    assert_eq!(
        ranged(server.port(), &untold, "bytes=2-5"),
        (200, None, b"2345".to_vec())
    );
    assert_eq!(origin.requests(), 0);
}

#[test]
fn keeps_the_total_of_a_range_across_a_restart_of_the_server() {
    let origin = origin();
    let folder = Folder::new();
    let address = origin.url("/seg.ts");
    let first = caching(folder.0.clone());
    ranged(first.port(), &address, "bytes=2-5");
    eventually("the part", || folder.names().len() == 1);
    drop(first);

    let server = caching(folder.0.clone());
    assert_eq!(
        ranged(server.port(), &address, "bytes=2-5"),
        partial("bytes 2-5/10", b"2345")
    );
    assert_eq!(origin.requests(), 1);
}

#[test]
fn passes_on_a_200_to_a_range_and_stores_nothing() {
    let origin = Upstream::serving(200, FILE);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");

    for _ in 0..2 {
        assert_eq!(
            ranged(server.port(), &address, "bytes=2-5"),
            (200, None, FILE.to_vec())
        );
        settle();
    }
    assert!(folder.names().is_empty(), "{:?}", folder.names());
    assert_eq!(origin.requests(), 2);
}
