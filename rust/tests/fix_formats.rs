//! WebM, AVI and WMV are videos of one file, as MP4 is.

mod common;

use common::videos::{App, BODY};
use common::{eventually, proxied, respond, Player, Upstream};

#[test]
fn caches_webm_avi_and_wmv_as_whole_files_with_their_types() {
    let app = App::new();
    let origin = Upstream::new(|_, stream| respond(stream, 200, "", &BODY));
    let kinds = [
        ("/a.webm", "video/webm"),
        ("/b.AVI", "video/x-msvideo"),
        ("/c.wmv", "video/x-ms-wmv"),
    ];
    for (path, kind) in kinds {
        let address = origin.url(path);
        // A range first: the file is downloaded whole and the range cut from it.
        let target = proxied(&address);
        let mut player = Player::ask(app.port, "GET", &target, "Range: bytes=10-19\r\n");
        assert_eq!(player.status(), 206, "{path}");
        assert_eq!(player.header("content-type"), Some(kind));
        assert_eq!(player.finish(), (BODY[10..20].to_vec(), true));
        eventually("the video to be kept", || {
            app.lookup(&address)["cached"] == true
        });
        let mut player = Player::get(app.port, &address);
        assert_eq!(player.status(), 200);
        assert_eq!(player.header("content-type"), Some(kind));
        assert_eq!(origin.asked(path), 1, "served from the cache");
        assert_eq!(app.remove(&address)["removed"].as_array().unwrap().len(), 1);
    }
    app.window(&[origin.url("/d.webm")]);
    assert_eq!(app.idle()["done"], 1);
}
