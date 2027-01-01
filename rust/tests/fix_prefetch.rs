//! The order of prefetch: the window first, then the lists, the newest first.
//! And what every prefetch request says of itself.

mod common;

use common::videos::Videos;
use common::{caching, eventually, Folder, Player};
use rncv_core::originheaders;
use rncv_core::server::Server;

/// The videos whose playlists the origin was asked for, in order.
fn order(videos: &Videos) -> Vec<String> {
    let paths = videos.origin.paths();
    paths
        .iter()
        .filter_map(|path| path.strip_suffix("/index.m3u8"))
        .map(|path| path.trim_start_matches('/').to_string())
        .collect()
}

/// A server whose prefetch holds still until `go`.
fn held(folder: &Folder) -> Server {
    let server = caching(folder.0.clone());
    server.prefetch().configure(3.0, 1.0, false).unwrap();
    server.prefetch().set_in_background(true);
    server
}

fn go(server: &Server) {
    server.prefetch().set_in_background(false);
    eventually("the prefetch to finish", || {
        server.prefetch().status().idle()
    });
}

fn list(videos: &Videos, numbers: &[usize]) -> Vec<String> {
    numbers.iter().map(|n| videos.video(*n)).collect()
}

#[test]
fn the_window_goes_first_and_a_newer_list_ahead_of_an_older_one() {
    let videos = Videos::plain();
    let folder = Folder::new();
    let server = held(&folder);
    server.prefetch().add(&list(&videos, &[0, 1])).unwrap();
    server.prefetch().start(&list(&videos, &[5, 6])).unwrap();
    server.prefetch().add(&list(&videos, &[2, 3])).unwrap();
    go(&server);
    assert_eq!(order(&videos), ["v5", "v6", "v2", "v3", "v0", "v1"]);
}

#[test]
fn a_listed_video_that_enters_the_window_goes_with_the_window() {
    let videos = Videos::plain();
    let folder = Folder::new();
    let server = held(&folder);
    server.prefetch().add(&list(&videos, &[0, 1, 2])).unwrap();
    server.prefetch().start(&list(&videos, &[2, 7])).unwrap();
    go(&server);
    assert_eq!(order(&videos), ["v2", "v7", "v0", "v1"]);
}

#[test]
fn an_empty_window_leaves_the_listed_videos() {
    let videos = Videos::plain();
    let folder = Folder::new();
    let server = held(&folder);
    server.prefetch().add(&list(&videos, &[0, 1])).unwrap();
    server.prefetch().start(&list(&videos, &[5])).unwrap();
    server.prefetch().start(&[]).unwrap();
    go(&server);
    assert_eq!(order(&videos), ["v0", "v1"]);
}

/// The `User-Agent` of each request the origin got.
fn agents(videos: &Videos) -> Vec<String> {
    (0..videos.origin.requests())
        .map(|at| {
            let head = videos.origin.head(at);
            head.lines()
                .find_map(|line| line.strip_prefix("user-agent: "))
                .unwrap_or("")
                .to_string()
        })
        .collect()
}

// One test for both: the header rules are those of the whole process.
#[test]
fn sends_a_user_agent_and_lets_the_app_and_the_player_choose_it() {
    let videos = Videos::plain();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    server.prefetch().start(&list(&videos, &[0])).unwrap();
    eventually("the prefetch to finish", || {
        server.prefetch().status().idle()
    });
    assert_eq!(agents(&videos), ["react-native-cache-video"; 3]);

    let target = common::proxied(&videos.video(1));
    Player::ask(server.port(), "GET", &target, "User-Agent: player/1\r\n").whole();
    assert_eq!(agents(&videos)[3], "player/1");

    let rules = r#"[{"host":"127.0.0.1","headers":{"User-Agent":"app/2"}}]"#;
    originheaders::set_json(rules).unwrap();
    server.prefetch().start(&list(&videos, &[2])).unwrap();
    eventually("the prefetch to finish", || {
        server.prefetch().status().idle()
    });
    originheaders::set_json("[]").unwrap();
    assert_eq!(agents(&videos)[4..], ["app/2"; 3]);
}
