//! The core's structured events: kept in a ring, signed query strings hidden,
//! and the events lost to overflow counted.

mod common;

use std::sync::Mutex;
use std::time::{Duration, Instant};

use common::{caching, Folder, Player, Upstream};
use rncv_core::index::{Index, NewFile, PolicyKind};
use rncv_core::log::{self, Recorder};
use serde_json::Value;

/// The tests that use the core's one ring wait for each other.
static RING: Mutex<()> = Mutex::new(());

fn event(name: &str, number: usize) -> String {
    format!("{{\"ts\":1,\"level\":\"info\",\"event\":\"{name}\",\"n\":{number}}}")
}

fn parsed(lines: &[String]) -> Vec<Value> {
    lines
        .iter()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[test]
fn one_request_and_one_eviction_each_leave_an_event_with_what_they_were() {
    let _ring = RING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    log::configure("info", 1000.0).unwrap();
    let _ = log::take_events();
    let origin = Upstream::serving(200, b"0123456789");
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");

    let first = Player::get(server.port(), &address).whole();
    let second = Player::get(server.port(), &address).whole();
    assert_eq!((first.0, second.0), (200, 200));

    // an eviction by the built-in policy
    let kept = Folder::new();
    let index = Index::start(&kept.0, PolicyKind::Lfu, 1.0).unwrap().index;
    for key in ["a", "b"] {
        let name = format!("react-native-cache-video-{key}.ts");
        kept.write(&name, 6);
        let file = NewFile {
            name: &name,
            bytes: 6,
            total: None,
        };
        index.register(key, &[file]);
    }

    let started = Instant::now();
    let mut events = Vec::new();
    while started.elapsed() < Duration::from_secs(10) {
        events.extend(parsed(&log::take_events().0));
        let requests = events.iter().filter(|e| e["event"] == "request").count();
        if requests >= 2 {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    log::configure("off", 256.0).unwrap();

    let requests: Vec<&Value> = events
        .iter()
        .filter(|e| e["event"] == "request" && e["status"] == 200 && e["bytes"] == 10)
        .collect();
    assert_eq!(requests.len(), 2, "{events:?}");
    for request in &requests {
        assert!(request["requestId"].as_u64().unwrap() > 0);
        assert!(!request["key"].as_str().unwrap().is_empty());
        assert!(request["ts"].as_u64().unwrap() > 0);
        assert!(request["ms"].as_u64().is_some());
    }
    assert_eq!(requests[0]["hit"], false, "the first is a miss");
    assert_eq!(requests[1]["hit"], true, "the second is a hit");
    let evictions: Vec<&Value> = events.iter().filter(|e| e["event"] == "eviction").collect();
    assert_eq!(evictions.len(), 1);
    assert_eq!(evictions[0]["key"], "a");
    assert_eq!(evictions[0]["bytes"], 6);
    // no address of the origin, no query string
    assert!(!events.iter().any(|e| e.to_string().contains("127.0.0.1:")));
}

#[test]
fn a_ring_of_four_keeps_the_newest_four_of_ten_and_counts_six_lost() {
    let mut ring = Recorder::new("info", 4.0).unwrap();

    for number in 0..10 {
        ring.record("info", &event("e", number));
    }

    assert_eq!(ring.lost(), 6);
    let (kept, lost) = ring.take();
    assert_eq!(lost, 6);
    let numbers: Vec<u64> = parsed(&kept)
        .iter()
        .map(|e| e["n"].as_u64().unwrap())
        .collect();
    assert_eq!(numbers, [6, 7, 8, 9]);
    // what was taken is not lost again, and the total stays
    ring.record("info", &event("e", 10));
    assert_eq!(ring.take().1, 6);
}

#[test]
fn the_values_of_signed_parameters_are_hidden_in_every_event() {
    let mut ring = Recorder::new("debug", 10.0).unwrap();
    let url = "https://h.example/v/seg.ts?id=7&sig=abc&Expires=1&token=t&quality=hd";
    for (at, field) in [
        format!("\"resource\":\"{url}\""),
        format!("\"detail\":\"retry {url} later\""),
        format!("\"redirect\":\"{url}#frag\""),
    ]
    .iter()
    .enumerate()
    {
        ring.record("error", &format!("{{\"event\":\"e{at}\",{field}}}"));
    }

    let (kept, _) = ring.take();
    assert_eq!(kept.len(), 3);
    for line in &kept {
        for secret in ["abc", "=1&", "=t&"] {
            assert!(!line.contains(secret), "{line}");
        }
        assert!(
            line.contains("sig=***") && line.contains("Expires=***") && line.contains("token=***")
        );
        // what is not signed stays
        assert!(
            line.contains("id=7") && line.contains("quality=hd"),
            "{line}"
        );
        serde_json::from_str::<Value>(line).unwrap();
    }
    assert_eq!(
        log::hide_signed("no query here; a=b&c=d but ?x=1"),
        "no query here; a=b&c=d but ?x=1"
    );
    // a name and a value with letters outside ASCII do not stop the check
    assert_eq!(
        log::hide_signed("?é=1&Signature=é&t=2"),
        "?é=1&Signature=***&t=2"
    );
}

#[test]
fn nothing_is_kept_while_the_level_is_off_and_the_lost_count_does_not_move() {
    let mut ring = Recorder::new("info", 2.0).unwrap();
    for number in 0..3 {
        ring.record("info", &event("e", number));
    }
    assert_eq!(ring.lost(), 1);

    ring.configure("off", 2.0).unwrap();
    for number in 3..50 {
        ring.record("error", &event("e", number));
    }
    assert_eq!(ring.lost(), 1, "off loses nothing");

    ring.configure("info", 2.0).unwrap();
    ring.record("info", &event("e", 50));
    ring.record("debug", &event("e", 51));
    let (kept, lost) = ring.take();
    // the ring held 1 and 2; the one new event pushed 1 out, as it should
    assert_eq!(lost, 2);
    let numbers: Vec<u64> = parsed(&kept)
        .iter()
        .map(|e| e["n"].as_u64().unwrap())
        .collect();
    assert_eq!(numbers, [2, 50], "{numbers:?}");
}

#[test]
fn a_ring_of_nothing_or_less_or_too_big_is_refused_naming_the_field() {
    for bad in [0.0, -1.0, 1.5, 10_001.0, f64::NAN] {
        let refused = Recorder::new("info", bad).err();
        assert_eq!(
            refused.map(|error| error.field),
            Some("logRingSize"),
            "{bad}"
        );
    }
    assert_eq!(
        Recorder::new("loud", 4.0).err().map(|error| error.field),
        Some("logLevel")
    );
    assert!(Recorder::new("info", 1.0).is_ok());
    assert!(Recorder::new("info", 10_000.0).is_ok());
    // a refused setting changes nothing
    let mut ring = Recorder::new("info", 4.0).unwrap();
    assert!(ring.configure("info", 0.0).is_err());
    for number in 0..5 {
        ring.record("info", &event("e", number));
    }
    assert_eq!(ring.lost(), 1);
    let _ring = RING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    assert_eq!(
        log::configure("info", 0.0).err().map(|error| error.field),
        Some("logRingSize")
    );
}

#[test]
fn the_c_call_refuses_a_bad_ring_with_a_code_and_a_field() {
    use rncv_core::ios::{rncv_core_free, rncv_core_log_configure};
    let _ring = RING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let call = |level: &str, size: f64| {
        let level = std::ffi::CString::new(level).unwrap();
        // SAFETY: a NUL-terminated string that outlives the call, and a string
        // the core just returned, freed once.
        unsafe {
            let pointer = rncv_core_log_configure(level.as_ptr(), size);
            let text = std::ffi::CStr::from_ptr(pointer)
                .to_str()
                .unwrap()
                .to_string();
            rncv_core_free(pointer);
            serde_json::from_str::<Value>(&text).unwrap()
        }
    };
    assert_eq!(call("off", 256.0)["code"], 0);
    let refused = call("info", -3.0);
    assert_eq!(refused["code"], -7);
    assert_eq!(refused["field"], "logRingSize");
    assert_eq!(call("nope", 10.0)["field"], "logLevel");
    // SAFETY: a null pointer is refused, not read.
    assert!(unsafe { rncv_core_log_configure(std::ptr::null(), 10.0) }.is_null());
}
