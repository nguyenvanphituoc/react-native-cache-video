//! What the app asks of the core beyond playback, through the C interface.

mod common;

use std::ffi::CString;

use common::videos::{answered, call, mapped, App};
use common::{eventually, Player};
use rncv_core::ios::{
    rncv_core_index_clear, rncv_core_index_start, rncv_core_lookup, rncv_core_prefetch_add,
    rncv_core_prefetch_app_state, rncv_core_prefetch_configure, rncv_core_prefetch_status,
    rncv_core_stop,
};

/// The app in the background: no server, and the files are still there.
#[test]
fn a_cached_video_is_looked_up_after_the_server_stopped() {
    let app = App::new();
    let origin = mapped(1, |_, _| false);
    let address = origin.url("/v.mp4");
    assert_eq!(Player::get(app.port, &address).whole().0, 200);
    eventually("the video to be kept", || {
        app.lookup(&address)["cached"] == true
    });
    let kept = app.lookup(&address);

    rncv_core_stop();

    assert_eq!(call(rncv_core_lookup, &address), kept);
    let other = call(rncv_core_lookup, &origin.url("/other.mp4"));
    assert_eq!(other["cached"], false, "{other}");
}

#[test]
fn clear_forgets_the_listed_videos_still_to_be_fetched() {
    let app = App::new();
    let origin = mapped(1, |_, _| false);
    let folder = CString::new(app.folder.0.to_str().unwrap()).unwrap();
    // SAFETY: the text outlives the call.
    let started = answered(unsafe { rncv_core_index_start(folder.as_ptr(), 2, 100.0, 1) });
    assert_eq!(started["code"], 0, "{started}");
    answered(rncv_core_prefetch_configure(3.0, 1.0, 0));
    answered(rncv_core_prefetch_app_state(1));
    let list = format!(
        "[\"{}\",\"{}\"]",
        origin.url("/a.mp4"),
        origin.url("/b.mp4")
    );
    assert_eq!(call(rncv_core_prefetch_add, &list)["accepted"], 2);
    assert_eq!(answered(rncv_core_prefetch_status())["queued"], 2);

    answered(rncv_core_index_clear());

    assert_eq!(answered(rncv_core_prefetch_status())["queued"], 0);
    answered(rncv_core_prefetch_app_state(0));
}
