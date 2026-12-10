//! Cache file names: the same as JavaScript's for the shared fixtures, no key
//! for what JavaScript refuses, the configured denylist, and no way out of the
//! cache folder.

mod common;

use common::{Folder, Player, Upstream};
use rncv_core::cache_name::{file_in, file_name};
use rncv_core::origin::Origin;
use rncv_core::server::{Cache, Server};
use serde_json::Value;

const FIXTURES: &str = include_str!("../../test-fixtures/cache-names.json");
/// `DEFAULT_DENYLIST_PARAMS` of the library.
const DEFAULT_DENYLIST: [&str; 5] = ["Expires", "Signature", "Key-Pair-Id", "Policy", "token"];

fn fixtures() -> Vec<(String, Vec<String>, Option<String>)> {
    let rows: Vec<Value> = serde_json::from_str(FIXTURES).unwrap();
    let text = |value: &Value| value.as_str().unwrap().to_string();
    rows.iter()
        .map(|row| {
            let denylist = match row["denylistParams"].as_array() {
                Some(names) => names.iter().map(text).collect(),
                None => DEFAULT_DENYLIST.map(String::from).to_vec(),
            };
            let name = row["name"].as_str().map(String::from);
            (text(&row["url"]), denylist, name)
        })
        .collect()
}

#[test]
fn names_the_shared_fixtures_as_javascript_does() {
    let rows = fixtures();
    assert!(rows.len() > 40);
    let different: Vec<_> = rows
        .iter()
        .filter_map(|(url, denylist, expected)| {
            let name = file_name(url, denylist);
            (name != *expected).then(|| format!("{url:?}: {name:?}, expected {expected:?}"))
        })
        .collect();
    assert!(different.is_empty(), "{different:#?}");
}

#[test]
fn derives_no_key_from_a_raw_percent_or_an_unparseable_address_and_answers_400() {
    let origin = Upstream::serving(200, b"bytes");
    let folder = Folder::new();
    let server = common::caching(folder.0.clone());
    for address in [
        origin.url("/100%.ts"),
        origin.url("/a%zz.ts"),
        origin.url("/a%FF.ts"),
        origin.url("/list%.m3u8"),
    ] {
        assert_eq!(file_name(&address, &[]), None, "{address}");
        let (status, _) = Player::get(server.port(), &address).whole();
        assert_eq!(status, 400, "{address}");
    }
    assert_eq!(origin.requests(), 0);
    assert!(folder.names().is_empty());
}

#[test]
fn uses_the_configured_denylist() {
    let origin = Upstream::serving(200, b"bytes");
    let folder = Folder::new();
    let cache = Cache {
        folder: folder.0.clone(),
        denylist: vec!["sig".to_string()],
    };
    let server = Server::caching(0, Origin::platform().unwrap(), cache).unwrap();

    // Two signatures of one file: one download.
    for signature in ["one", "two"] {
        let address = origin.url(&format!("/a.ts?sig={signature}&q=1"));
        let answer = Player::get(server.port(), &address).whole();
        assert_eq!(answer, (200, b"bytes".to_vec()));
        let name = file_name(&address, &["sig".to_string()]).unwrap();
        common::eventually("the file", || file_in(&folder.0, &name).is_file());
    }
    assert_eq!(origin.requests(), 1);

    // `token` is in the default list but not in this one.
    for token in ["one", "two"] {
        Player::get(server.port(), &origin.url(&format!("/b.ts?token={token}"))).whole();
    }
    assert_eq!(origin.requests(), 3);
}

#[test]
fn keeps_every_name_inside_the_folder() {
    let folder = std::path::Path::new("/cache");
    let mut unsafe_extensions = 0;
    for (url, denylist, _) in fixtures() {
        let Some(name) = file_name(&url, &denylist) else {
            continue;
        };
        unsafe_extensions += usize::from(name.contains('%'));
        assert!(!name.contains(['/', '\\', '\0']), "{url}: {name}");
        assert_eq!(file_in(folder, &name).parent(), Some(folder), "{url}");
    }
    assert!(unsafe_extensions >= 3);
    for address in [
        "https://cdn.example.com/a.%2E%2E%2F%2E%2E%2Fetc",
        "https://cdn.example.com/a/..%2F..%2F..%2Fx.ts%2F..",
        "https://cdn.example.com/x.%2F",
    ] {
        let name = file_name(address, &[]).unwrap();
        assert!(!name.contains(['/', '\\']), "{address}: {name}");
        assert_eq!(file_in(folder, &name).parent(), Some(folder));
    }
}
