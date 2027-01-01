//! What the platform is asked for, and what is never asked of it: the port's
//! requests, its redirects and the guard before each hop.

mod common;

use common::fake::{Hand, Wire};
use common::{proxied, Folder, Player};
use rncv_core::ios::{rncv_core_free, rncv_core_origin_headers};

fn ok(hand: Hand) {
    hand.answer(200, "", b"video");
}

fn ask(port: u16, address: &str, headers: &str) -> (u16, Vec<u8>) {
    Player::ask(port, "GET", &proxied(address), headers).whole()
}

#[test]
fn asks_for_one_hop_without_a_user_agent_of_its_own() {
    let wire = Wire::scripted(ok);
    let folder = Folder::new();
    let server = wire.server(&folder);
    let address = "http://na%40me:p%3Aw@public.test/a.ts?x=1#part";
    assert_eq!(ask(server.port(), address, ""), (200, b"video".to_vec()));

    let asked = &wire.started()[0];
    assert_eq!(asked.method, "GET");
    assert_eq!(asked.url, "http://public.test/a.ts?x=1");
    assert_eq!(asked.headers["authorization"], "Basic bmFAbWU6cDp3");
    assert_eq!(asked.headers["accept-encoding"], "identity");
    // The platform says its own.
    assert_eq!(asked.headers.get("user-agent"), None);
    assert!(!asked.allow_private);
}

#[test]
fn the_players_user_agent_and_the_apps_rule_win() {
    let wire = Wire::scripted(ok);
    let folder = Folder::new();
    let server = wire.server(&folder);
    let player = "User-Agent: player/1\r\n";
    ask(server.port(), "http://public.test/a.ts", player);

    let rules =
        std::ffi::CString::new(r#"[{"host":"ruled.test","headers":{"User-Agent":"app/2"}}]"#)
            .unwrap();
    unsafe { rncv_core_free(rncv_core_origin_headers(rules.as_ptr())) };
    ask(server.port(), "http://ruled.test/b.ts", player);
    ask(server.port(), "http://ruled.test/c.ts", "User-Agent: \r\n");

    let agents: Vec<_> = wire
        .started()
        .iter()
        .map(|asked| asked.headers["user-agent"].clone())
        .collect();
    assert_eq!(agents, ["player/1", "app/2", "app/2"]);
}

#[test]
fn follows_redirects_itself_and_drops_the_credentials_for_another_host() {
    let wire = Wire::scripted(|hand| match hand.asked.url.as_str() {
        "https://one.test/a.ts" => hand.answer(302, "location:/b.ts\n", b""),
        "https://one.test/b.ts" => hand.answer(307, "location:http://two.test/c.ts\n", b""),
        _ => hand.answer(200, "", b"moved"),
    });
    let folder = Folder::new();
    let server = wire.server(&folder);
    let sent = "Authorization: token\r\nCookie: c=1\r\nX-Keep: yes\r\n";
    let answer = ask(server.port(), "https://one.test/a.ts", sent);
    assert_eq!(answer, (200, b"moved".to_vec()));

    let started = wire.started();
    let urls: Vec<_> = started.iter().map(|asked| asked.url.as_str()).collect();
    assert_eq!(
        urls,
        [
            "https://one.test/a.ts",
            "https://one.test/b.ts",
            "http://two.test/c.ts"
        ]
    );
    assert_eq!(started[1].headers["authorization"], "token");
    assert_eq!(started[2].headers.get("authorization"), None);
    assert_eq!(started[2].headers.get("cookie"), None);
    assert_eq!(started[2].headers["x-keep"], "yes");
}

#[test]
fn asks_nothing_of_the_platform_for_a_private_host_at_any_hop() {
    let wire = Wire::scripted(|hand| {
        let to = match hand.asked.url.contains("to-name") {
            true => "location:http://private.test/x.ts\n",
            false => "location:http://192.168.0.1/x.ts\n",
        };
        hand.answer(302, to, b"");
    });
    let folder = Folder::new();
    let server = wire.server(&folder);
    let refused = (403, b"rncv-core: private origin refused".to_vec());
    for host in ["private.test", "mixed.test", "10.0.0.1", "localhost"] {
        let address = format!("http://{host}/a.ts");
        assert_eq!(ask(server.port(), &address, ""), refused, "{host}");
    }
    assert!(wire.started().is_empty());
    for path in ["to-name.ts", "to-address.ts"] {
        let address = format!("http://public.test/{path}");
        assert_eq!(ask(server.port(), &address, ""), refused, "{path}");
    }
    assert_eq!(wire.started().len(), 2);
}

#[test]
fn leaves_a_name_this_device_cannot_look_up_to_the_platform() {
    let wire = Wire::scripted(ok);
    let folder = Folder::new();
    let server = wire.server(&folder);
    let answer = ask(server.port(), "http://unknown.test/a.ts", "");
    assert_eq!(answer, (200, b"video".to_vec()));
    assert_eq!(wire.started().len(), 1);
}
