//! One test per row of the answer table, against a real loopback listener.

mod common;

use std::fs;
use std::net::{IpAddr, Ipv4Addr};
use std::path::PathBuf;

use common::{get, pattern, scratch, send, Answer};
use rncv_spike::server;

const SIZE: usize = 200_000;
const PLAYLIST: &str = "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\nseg000.ts\n#EXT-X-ENDLIST\n";
const SECRET: &[u8] = b"outside-the-served-folder";

struct Site {
    port: u16,
    address: IpAddr,
    base: PathBuf,
    file: Vec<u8>,
}

fn site() -> Site {
    let base = scratch("server");
    let root = base.join("root");
    let sample = root.join("sample");
    fs::create_dir_all(&sample).unwrap();
    let file = pattern(SIZE);
    fs::write(sample.join("video.mp4"), &file).unwrap();
    fs::write(sample.join("seg000.ts"), pattern(1000)).unwrap();
    fs::write(sample.join("index.m3u8"), PLAYLIST).unwrap();
    fs::write(sample.join("empty.mp4"), b"").unwrap();
    fs::write(base.join("secret.txt"), SECRET).unwrap();
    std::os::unix::fs::symlink(base.join("secret.txt"), sample.join("link.txt")).unwrap();
    std::os::unix::fs::symlink(&base, root.join("up")).unwrap();
    let address = server::spawn(&root, &base.join("log")).unwrap();
    Site {
        port: address.port(),
        address: address.ip(),
        base,
        file,
    }
}

impl Site {
    fn video(&self, range: Option<&str>) -> Answer {
        get(self.port, "/sample/video.mp4", range)
    }

    fn log(&self) -> Vec<String> {
        fs::read_to_string(self.base.join("log").join(server::LOG_FILE_NAME))
            .unwrap()
            .lines()
            .map(str::to_string)
            .collect()
    }

    fn assert_part(&self, range: &str, first: usize, last: usize) {
        let answer = self.video(Some(range));
        assert_eq!(answer.status, 206, "{range}");
        assert_eq!(
            answer.header("Content-Range"),
            Some(format!("bytes {first}-{last}/{SIZE}").as_str()),
            "{range}"
        );
        let length = (last - first + 1).to_string();
        assert_eq!(answer.header("Content-Length"), Some(length.as_str()));
        assert_eq!(answer.header("Accept-Ranges"), Some("bytes"));
        assert!(answer.body == self.file[first..=last], "bytes of {range}");
    }
}

#[test]
fn listens_on_the_loopback_address_only() {
    let site = site();
    assert_eq!(site.address, IpAddr::V4(Ipv4Addr::LOCALHOST));
}

#[test]
fn whole_file_without_a_range() {
    let site = site();
    let answer = site.video(None);
    assert_eq!(answer.status, 200);
    assert_eq!(answer.header("Content-Length"), Some("200000"));
    assert_eq!(answer.header("Accept-Ranges"), Some("bytes"));
    assert_eq!(answer.header("Content-Type"), Some("video/mp4"));
    assert_eq!(answer.header("Connection"), Some("close"));
    assert!(answer.body == site.file);
}

#[test]
fn a_to_b() {
    let site = site();
    site.assert_part("bytes=100-199", 100, 199);
    site.assert_part("bytes=0-1", 0, 1);
    site.assert_part("bytes=0-0", 0, 0);
    site.assert_part("bytes=199999-199999", SIZE - 1, SIZE - 1);
}

#[test]
fn end_past_the_file_is_clamped() {
    let site = site();
    site.assert_part("bytes=199000-999999", 199_000, SIZE - 1);
    site.assert_part("bytes=5-99999999999999999999999999", 5, SIZE - 1);
}

#[test]
fn from_a_to_the_end() {
    let site = site();
    site.assert_part("bytes=150000-", 150_000, SIZE - 1);
    site.assert_part("bytes=0-", 0, SIZE - 1);
}

#[test]
fn last_n_bytes() {
    let site = site();
    site.assert_part("bytes=-500", SIZE - 500, SIZE - 1);
    site.assert_part("bytes=-200000", 0, SIZE - 1);
    site.assert_part("bytes=-900000", 0, SIZE - 1);
}

#[test]
fn unsatisfiable_ranges() {
    let site = site();
    for range in [
        "bytes=200000-",
        "bytes=200000-200010",
        "bytes=999999-",
        "bytes=99999999999999999999999999-",
        "bytes=-0",
    ] {
        let answer = site.video(Some(range));
        assert_eq!(answer.status, 416, "{range}");
        assert_eq!(answer.header("Content-Range"), Some("bytes */200000"));
        assert!(answer.body.is_empty());
    }
    let empty = get(site.port, "/sample/empty.mp4", Some("bytes=-5"));
    assert_eq!(empty.status, 416);
    assert_eq!(empty.header("Content-Range"), Some("bytes */0"));
}

#[test]
fn malformed_and_multi_part_ranges_give_the_whole_file() {
    let site = site();
    for range in [
        "bytes=0-1,5-9",
        "bytes=",
        "bytes=-",
        "bytes=abc-def",
        "bytes=9-3",
        "bytes=+1-5",
        "bytes=1-5x",
        "items=0-1",
        "0-1",
        "bytes=0-1\r\nRange: bytes=2-3",
    ] {
        let answer = site.video(Some(range));
        assert_eq!(answer.status, 200, "{range:?}");
        assert_eq!(answer.header("Content-Range"), None);
        assert!(answer.body == site.file, "{range:?}");
    }
}

#[test]
fn head_sends_headers_only() {
    let site = site();
    let answer = send(
        site.port,
        "HEAD /sample/video.mp4 HTTP/1.1\r\nRange: bytes=0-1\r\n\r\n",
    );
    assert_eq!(answer.status, 200);
    assert_eq!(answer.header("Content-Length"), Some("200000"));
    assert_eq!(answer.header("Accept-Ranges"), Some("bytes"));
    assert!(answer.body.is_empty());
}

#[test]
fn content_types_and_an_unchanged_playlist() {
    let site = site();
    let playlist = get(site.port, "/sample/index.m3u8", None);
    assert_eq!(
        playlist.header("Content-Type"),
        Some("application/vnd.apple.mpegurl")
    );
    assert_eq!(playlist.body, PLAYLIST.as_bytes(), "no rewriting");
    let segment = get(site.port, "/sample/seg000.ts", None);
    assert_eq!(segment.header("Content-Type"), Some("video/mp2t"));
    assert_eq!(segment.body, pattern(1000));
}

#[test]
fn a_query_does_not_change_the_file() {
    let site = site();
    let answer = get(site.port, "/sample/seg000.ts?token=1", None);
    assert_eq!(answer.status, 200);
    assert_eq!(answer.body, pattern(1000));
}

#[test]
fn unknown_file_is_not_found() {
    let site = site();
    for target in ["/sample/missing.ts", "/", "/sample", "/sample/", "/__mark2"] {
        let answer = get(site.port, target, None);
        assert_eq!(answer.status, 404, "{target}");
        assert!(answer.body.is_empty());
    }
}

#[test]
fn no_path_leaves_the_folder() {
    let site = site();
    let secret = site.base.join("secret.txt");
    let absolute = secret.to_str().unwrap();
    let targets = [
        "/../secret.txt".to_string(),
        "/sample/../../secret.txt".to_string(),
        "/%2e%2e/secret.txt".to_string(),
        "/%2E%2E%2Fsecret.txt".to_string(),
        "/sample/..%2f..%2fsecret.txt".to_string(),
        "/..%5csecret.txt".to_string(),
        "/%252e%252e/secret.txt".to_string(),
        "/sample/link.txt".to_string(),
        "/up/secret.txt".to_string(),
        absolute.to_string(),
        format!("/{absolute}"),
        format!("/%2f{}", absolute.trim_start_matches('/')),
        "../secret.txt".to_string(),
        "/sample/video.mp4%00".to_string(),
        "/%zz".to_string(),
    ];
    for target in &targets {
        let answer = get(site.port, target, None);
        // The absolute path on its own is read as a path under the root.
        assert_eq!(answer.status, 404, "{target}");
        assert!(answer.body.is_empty(), "{target}");
    }
}

#[test]
fn nothing_is_fetched_from_another_server() {
    let site = site();
    for target in [
        "http://example.com/video.mp4",
        "/http://example.com/video.mp4",
        "//example.com/video.mp4",
        "/http%3A%2F%2Fexample.com%2Fvideo.mp4",
    ] {
        let answer = get(site.port, target, None);
        assert_eq!(answer.status, 404, "{target}");
        assert!(answer.body.is_empty());
    }
}

#[test]
fn other_methods_are_refused() {
    let site = site();
    for method in ["POST", "PUT", "DELETE", "OPTIONS"] {
        let answer = send(
            site.port,
            &format!("{method} /sample/video.mp4 HTTP/1.1\r\nContent-Length: 4\r\n\r\nbody"),
        );
        assert_eq!(answer.status, 405, "{method}");
        assert_eq!(answer.header("Allow"), Some("GET, HEAD"));
        assert!(answer.body.is_empty());
    }
}

#[test]
fn one_log_line_per_request_without_timing() {
    let site = site();
    site.video(None);
    site.video(Some("bytes=100-199"));
    site.video(Some("bytes=0-1, 5-9"));
    site.video(Some("bytes=-0"));
    get(site.port, "/sample/missing.ts", None);
    send(site.port, "POST /sample/video.mp4 HTTP/1.1\r\n\r\n");
    send(site.port, "HEAD /sample/video.mp4 HTTP/1.1\r\n\r\n");
    assert_eq!(get(site.port, "/__mark?hls-playing", None).status, 204);

    assert_eq!(
        site.log(),
        [
            "GET /sample/video.mp4 - 200 200000",
            "GET /sample/video.mp4 bytes=100-199 206 100",
            "GET /sample/video.mp4 bytes=0-1,5-9 200 200000",
            "GET /sample/video.mp4 bytes=-0 416 0",
            "GET /sample/missing.ts - 404 0",
            "POST /sample/video.mp4 - 405 0",
            "HEAD /sample/video.mp4 - 200 0",
            "GET /__mark?hls-playing - 204 0",
        ]
    );
}

#[test]
fn a_client_that_hangs_up_still_gets_a_line() {
    use std::io::{Read, Write};
    let base = scratch("hang-up");
    fs::write(base.join("big.mp4"), vec![1u8; 32 * 1024 * 1024]).unwrap();
    let port = server::spawn(&base, &base.join("log")).unwrap().port();
    let mut stream = std::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    stream.write_all(b"GET /big.mp4 HTTP/1.1\r\n\r\n").unwrap();
    stream.read_exact(&mut [0u8; 1024]).unwrap();
    drop(stream);

    let log = base.join("log").join(server::LOG_FILE_NAME);
    for _ in 0..200 {
        let text = fs::read_to_string(&log).unwrap();
        if text.ends_with('\n') {
            let sent: u64 = text.trim().rsplit(' ').next().unwrap().parse().unwrap();
            assert!(sent < 32 * 1024 * 1024, "{text}");
            assert_eq!(get(port, "/big.mp4", Some("bytes=0-0")).status, 206);
            let _ = fs::remove_dir_all(&base);
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    panic!("no log line");
}
