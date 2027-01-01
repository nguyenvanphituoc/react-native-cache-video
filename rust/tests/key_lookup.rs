//! Asking through the C interface whether a video is cached, and the signing
//! parameters that are left out of its key.

mod common;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use common::videos::{answered, call, mapped, App, BODY};
use common::{eventually, send_held, settle, Player, Upstream};
use rncv_core::ios::{
    rncv_core_explain_key, rncv_core_index_start, rncv_core_key_rules, rncv_core_lookup,
    rncv_core_signing_params,
};
use serde_json::Value;

fn origin() -> Upstream {
    mapped(2, |_, _| false)
}

/// Plays `address` to its end and waits for its file.
fn play(app: &App, address: &str) {
    assert_eq!(Player::get(app.port, address).whole().0, 200, "{address}");
    eventually("the video to be kept", || {
        app.lookup(address)["cached"] == true
    });
}

fn key(app: &App, address: &str) -> String {
    let answer = app.lookup(address);
    assert_eq!(answer["code"], 0, "{address}: {answer}");
    answer["key"].as_str().unwrap().to_string()
}

fn set_signing(params: &str) -> Value {
    call(rncv_core_signing_params, params)
}

#[test]
fn answers_a_cached_video_under_a_new_signature() {
    let app = App::new();
    let origin = origin();
    let rules = r#"[{"rule":"dropParams","params":["sig"]}]"#;
    assert_eq!(call(rncv_core_key_rules, rules)["code"], 0);
    let played = origin.url("/a.mp4?sig=1");
    play(&app, &played);

    let answer = app.lookup(&origin.url("/a.mp4?sig=2"));
    assert_eq!(answer["cached"], true, "{answer}");
    assert_eq!(answer["key"], key(&app, &played));
    assert_eq!(answer["bytes"], BODY.len());
    let path = answer["path"].as_str().unwrap();
    assert_eq!(std::fs::read(path).unwrap(), BODY, "{path}");
    let explained = call(rncv_core_explain_key, &played);
    assert_eq!(answer["key"], explained["key"], "{explained}");
}

#[test]
fn gives_a_key_for_a_video_never_seen() {
    let app = App::new();
    let answer = app.lookup("https://videos.test/never.mp4");
    assert_eq!(answer["code"], 0, "{answer}");
    assert_eq!(answer["cached"], false);
    assert!(
        answer["key"].as_str().unwrap().ends_with(".mp4"),
        "{answer}"
    );
    assert!(answer.get("path").is_none(), "{answer}");
}

#[test]
fn refuses_what_is_no_address() {
    let app = App::new();
    let long = format!("https://videos.test/{}.mp4", "a".repeat(100_000));
    for (address, code) in [("", -10), ("not a url", -10), (long.as_str(), -1)] {
        let answer = app.lookup(address);
        assert_eq!(answer["code"], code, "{} bytes: {answer}", address.len());
        assert!(answer.get("cached").is_none(), "{answer}");
    }
    // SAFETY: null and any NUL-terminated bytes are what the entry point takes.
    for pointer in [std::ptr::null(), c"\xff\xfe".as_ptr()] {
        let answer = answered(unsafe { rncv_core_lookup(pointer) });
        assert_eq!(answer["code"], -1, "{answer}");
    }
}

#[test]
fn does_not_call_a_video_cached_while_it_downloads() {
    let app = App::new();
    let open = Arc::new(AtomicBool::new(false));
    let gate = Arc::clone(&open);
    let origin = Upstream::new(move |_, stream| {
        send_held(stream, &BODY, &gate);
    });
    let address = origin.url("/a.mp4");
    let mut player = Player::get(app.port, &address);
    player.read_at_least(BODY.len() / 2);
    let answer = app.lookup(&address);
    assert_eq!(answer["cached"], false, "{answer}");

    open.store(true, Ordering::SeqCst);
    assert_eq!(player.whole().0, 200);
    eventually("the video to be cached", || {
        app.lookup(&address)["cached"] == true
    });
}

#[test]
fn does_not_call_a_deleted_file_cached() {
    let app = App::new();
    let folder = std::ffi::CString::new(app.folder.0.to_str().unwrap()).unwrap();
    // SAFETY: the text outlives the call.
    let started = answered(unsafe { rncv_core_index_start(folder.as_ptr(), 0, 0.0, 1) });
    assert_eq!(started["code"], 0, "{started}");
    let origin = origin();
    let address = origin.url("/a.mp4");
    play(&app, &address);

    let path = app.lookup(&address)["path"].as_str().unwrap().to_string();
    std::fs::remove_file(path).unwrap();
    let answer = app.lookup(&address);
    assert_eq!(answer["cached"], false, "{answer}");
}

#[test]
fn gives_playback_prefetch_lookup_and_removal_one_key_under_the_signing_list() {
    let app = App::new();
    let origin = origin();
    assert_eq!(set_signing(r#"["sig"]"#)["code"], 0);
    let signed = |signature: u8| origin.url(&format!("/a.mp4?sig={signature}"));
    play(&app, &signed(1));
    assert_eq!(key(&app, &signed(1)), key(&app, &signed(2)));

    assert_eq!(
        Player::get(app.port, &signed(2)).whole(),
        (200, BODY.to_vec())
    );
    app.window(&[signed(3)]);
    app.idle();
    settle();
    assert_eq!(
        origin.requests(),
        1,
        "playback and prefetch use the one file"
    );

    let removed = app.remove(&signed(4));
    assert_eq!(removed["key"], key(&app, &signed(1)), "{removed}");
    assert_eq!(removed["removed"].as_array().unwrap().len(), 1, "{removed}");
    assert_eq!(app.lookup(&signed(1))["cached"], false);
}

#[test]
fn uses_the_default_parameters_for_an_empty_list() {
    let app = App::new();
    let address = |query: &str| format!("https://videos.test/a.mp4?{query}");
    assert_eq!(set_signing(r#"["sig"]"#)["code"], 0);
    assert_ne!(
        key(&app, &address("Expires=1")),
        key(&app, &address("Expires=2"))
    );
    assert_eq!(set_signing("[]")["code"], 0);
    for name in ["Expires", "Signature", "Key-Pair-Id", "Policy", "token"] {
        let (one, two) = (format!("{name}=1"), format!("{name}=2"));
        assert_eq!(
            key(&app, &address(&one)),
            key(&app, &address(&two)),
            "{name}"
        );
    }
    assert_ne!(key(&app, &address("sig=1")), key(&app, &address("sig=2")));
}

#[test]
fn refuses_a_list_with_an_empty_name_and_keeps_the_old_one() {
    let app = App::new();
    let address = |query: &str| format!("https://videos.test/a.mp4?{query}");
    assert_eq!(set_signing(r#"["sig"]"#)["code"], 0);
    for list in [
        r#"["a",""]"#,
        r#"["a\nb"]"#,
        r#"["a\r"]"#,
        "not a list",
        "[1]",
    ] {
        let answer = set_signing(list);
        assert_eq!(answer["code"], -7, "{list}: {answer}");
        assert_eq!(answer["field"], "signingParams", "{list}");
    }
    assert_eq!(key(&app, &address("sig=1")), key(&app, &address("sig=2")));
    assert_ne!(key(&app, &address("a=1")), key(&app, &address("a=2")));
}

#[test]
fn takes_a_changed_list_while_the_server_runs() {
    let app = App::new();
    let origin = origin();
    let address = |query: &str| origin.url(&format!("/a.mp4?{query}"));
    assert_eq!(set_signing(r#"["sig"]"#)["code"], 0);
    play(&app, &address("x=1"));
    play(&app, &address("x=2"));
    assert_eq!(origin.requests(), 2, "x is part of the key");

    assert_eq!(set_signing(r#"["x"]"#)["code"], 0);
    play(&app, &address("x=3"));
    play(&app, &address("x=4"));
    assert_eq!(origin.requests(), 3, "x is left out now");
}

#[test]
fn leaves_out_a_parameter_given_twice() {
    let app = App::new();
    assert_eq!(set_signing(r#"["sig"]"#)["code"], 0);
    let twice = key(&app, "https://videos.test/a.mp4?sig=1&a=1&sig=2");
    assert_eq!(twice, key(&app, "https://videos.test/a.mp4?a=1"));
}
