//! A download that fails, is interrupted or cannot be written leaves no half
//! file that is later served.

mod common;

use std::io::Write;

use common::{caching, eventually, proxied, respond, settle, Folder, Player, Upstream};

const FILE: &[u8] = b"0123456789";

fn nothing_kept(folder: &Folder) {
    settle();
    assert_eq!(folder.names(), Vec::<String>::new());
}

fn ranged(port: u16, address: &str, range: &str) -> (u16, Vec<u8>, bool) {
    let header = format!("Range: {range}\r\n");
    let mut player = Player::ask(port, "GET", &proxied(address), &header);
    let status = player.status();
    let (body, complete) = player.finish();
    (status, body, complete)
}

#[test]
fn keeps_no_file_when_the_origin_closes_half_way() {
    let upstream = Upstream::new(|_, stream| {
        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n01234");
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());

    for (path, range) in [("/seg.ts", ""), ("/clip.mp4", ""), ("/r.mp4", "bytes=0-9")] {
        let address = upstream.url(path);
        let target = proxied(&address);
        let header = if range.is_empty() {
            String::new()
        } else {
            format!("Range: {range}\r\n")
        };
        let mut player = Player::ask(server.port(), "GET", &target, &header);
        player.status();
        let (_, complete) = player.finish();
        assert!(!complete, "{path}");
        settle();
        assert!(!folder.file(&address).exists(), "{path}");
    }
    nothing_kept(&folder);
}

#[test]
fn keeps_nothing_of_a_page_or_a_404_for_an_mp4() {
    let upstream = Upstream::new(|head, stream| {
        if head.contains("missing") {
            respond(stream, 404, "", b"nothing here");
        } else {
            let html = "Content-Type: text/html\r\n";
            respond(stream, 200, html, b"<html>sign in</html>");
        }
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());

    for (path, expected) in [("/page.mp4", 502), ("/missing.mp4", 404)] {
        let address = upstream.url(path);
        for range in ["", "bytes=0-3"] {
            let header = if range.is_empty() {
                String::new()
            } else {
                format!("Range: {range}\r\n")
            };
            let target = proxied(&address);
            let mut player = Player::ask(server.port(), "GET", &target, &header);
            assert_eq!(player.status(), expected, "{path} {range}");
            let (body, _) = player.finish();
            assert!(!String::from_utf8_lossy(&body).contains("<html>"));
        }
    }
    nothing_kept(&folder);
}

#[test]
fn keeps_nothing_of_a_body_longer_than_declared() {
    // A part is declared by its `Content-Range`: two bytes more than it says.
    let upstream = Upstream::new(|_, stream| {
        let range = "Content-Range: bytes 2-5/10\r\n";
        respond(stream, 206, range, b"234567");
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());

    let (status, _, _) = ranged(server.port(), &upstream.url("/seg.ts"), "bytes=2-5");

    assert_eq!(status, 206);
    nothing_kept(&folder);
}

#[test]
fn removes_the_leftover_of_a_killed_process_and_never_serves_it() {
    let upstream = Upstream::serving(200, FILE);
    let folder = Folder::new();
    let address = upstream.url("/clip.mp4");
    let name = folder.file(&address);
    let leftover = format!(
        "{}.7.core.part",
        name.file_name().unwrap().to_str().unwrap()
    );
    folder.write(&leftover, 5);

    let server = caching(folder.0.clone());

    assert!(!folder.exists(&leftover), "removed at start");
    let (status, body) = Player::get(server.port(), &address).whole();
    assert_eq!((status, body.as_slice()), (200, FILE));
    assert_eq!(upstream.requests(), 1);
    eventually("the file", || name.is_file());
    assert_eq!(std::fs::read(name).unwrap(), FILE);
}

#[cfg(unix)]
#[test]
fn gives_the_player_the_bytes_and_keeps_no_half_file_when_it_cannot_write() {
    use std::os::unix::fs::PermissionsExt;
    const BODY: usize = 3 * 1024 * 1024;
    let body: Vec<u8> = (0..BODY).map(|at| (at % 251) as u8).collect();
    let served = body.clone();
    let upstream = Upstream::new(move |_, stream| respond(stream, 200, "", &served));
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let mode = std::fs::Permissions::from_mode;
    std::fs::set_permissions(&folder.0, mode(0o555)).unwrap();
    let writable = std::fs::write(folder.0.join("probe"), b"x").is_ok();

    let segment = Player::get(server.port(), &upstream.url("/seg.ts")).whole();
    let video = Player::get(server.port(), &upstream.url("/clip.mp4")).whole();
    let part = ranged(server.port(), &upstream.url("/r.mp4"), "bytes=1000-1999");
    settle();
    let names = folder.names();
    std::fs::set_permissions(&folder.0, mode(0o755)).unwrap();

    if writable {
        return; // running as a user the mode does not bind
    }
    assert!(segment == (200, body.clone()));
    assert!(video == (200, body.clone()));
    assert_eq!((part.0, part.2), (206, true));
    assert!(part.1 == body[1000..2000]);
    assert_eq!(names, Vec::<String>::new());
}
