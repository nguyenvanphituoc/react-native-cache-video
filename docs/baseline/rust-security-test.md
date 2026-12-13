# Rust core security test

## Tester

An agent (the `task-executor` worker, slice S3 of the rust-release run), which did not write the code under test: the secret, the private-origin rule, the limits and the cache names were built by slice S1. It probed the core as an outsider would, from the public Rust interface and the plain TCP port, on the development machine only. No device, network address outside this machine, or download was used, and nothing was changed in the core.

A test by an independent person: not done. This report is by an agent, and the person who owns the release has not had the core tested by anyone else.

What the tests could not reach: the Android platform verifier and the iOS one (the revocation probe uses a verifier that answers what it is told), a real public name or address (a test must not depend on the internet), and the host apps' JavaScript and native code.

## Probes

All probes are in `rust/tests/security_probe.rs`, `security_probe_limits.rs` and `security_probe_revocation.rs`. Run them all with `cargo test --manifest-path rust/Cargo.toml --test security_probe --test security_probe_limits --test security_probe_revocation`. Each row names the test that holds it.

| probe | command | observed |
|---|---|---|
| Secret: none, empty, wrong last digit, a prefix, one more character, upper-case copy, name in another case, another name, twice (right and wrong in both orders, both right), in the path, in the fragment, padded, with a null byte, only in a header, cookie or authorization | `cargo test --test security_probe a_guarded_server_answers_only_the_exact_secret` | none answered 200; those that reached the check were 403 `rncv-core: secret refused`; the origin was asked 0 times and the cache folder stayed empty |
| Secret: POST, PUT, DELETE, HEAD, OPTIONS, TRACE, CONNECT without it | same test | every one 403 (the secret is checked before the method, so a stranger learns nothing about methods) |
| Secret: the exact one, and the name percent-encoded | same test | 200 with the file; the secret was not forwarded to the origin |
| Secret: what a refusal says | `cargo test --test security_probe a_refusal_names_neither` | the 403 names neither the secret (whole or a part) nor the origin address nor its query |
| Secret: made fresh | `cargo test --test security_probe the_secret_is_not_the_same_twice` | 50 starts gave 50 different 32-digit hex secrets |
| Private origins: userinfo tricks (`user@`, `example.com@127.0.0.1`, `%40`, backslash), short and octal and hex forms of 127.0.0.1, trailing dot, `0`, IPv6 forms of loopback, a zone id, `localhost.localdomain`, 169.254.169.254, `fd00:ec2::254`, 192.168.1.1, 100.100.100.200 | `cargo test --test security_probe private_origins_written_in_unusual_ways` | none served; two listeners on `127.0.0.1` and `::1` were never connected to; nothing written |
| Private origins: the edges of the address rule (6to4, NAT64, mapped, compatible, unspecified, site local, multicast, broadcast) | `cargo test --test security_probe the_private_rule_has_no_gap` | 17 addresses judged as the table of the rule says |
| Limits: a playlist of 9 MiB, an announced length of 4 GB over a lowered file limit, a file of no length that grows past the limit | `cargo test --test security_probe_limits an_origin_that_floods` | 502; 502 `origin answer too large`; the endless one never completed whole; no finished file kept |
| Limits: 70 connections that send nothing, then a request | `cargo test --test security_probe_limits idle_connections -- --nocapture` | the player's request got no answer for the 2 s it was watched; after the idle ones closed the server answered 200 again and was alive (see F2) |
| Limits: a request head of 40 KiB, a head that never ends | `cargo test --test security_probe_limits a_head_over_the_limit` | no 200; the connection was cut; the server went on answering |
| Path tricks: 20 origin paths (`../`, `%2e%2e`, `%2f`, backslash, null byte, 400-character name and extension, query and fragment with `../`, right-to-left mark, `.`, `..`, `/`) with no range, a range, and a range with `../` in it | `cargo test --test security_probe_limits path_tricks_in_the_origin_address` | every answer a status; nothing written outside the cache folder; every file in it is named `react-native-cache-video-<hash>` with no `/` or `..` |
| Revocation list address: a certificate naming `http://127.0.0.1:<port>/internal/admin?x=1` as its list, reported revoked by the platform without an OCSP responder | `cargo test --test security_probe_revocation the_revocation_list_address_is_connected_to` | the core connected to the loopback address and sent `GET /internal/admin?x=1 HTTP/1.0` to it (see F1); the certificate was then refused for lack of a list |
| Revocation list address: a list server that accepts and stays silent | `cargo test --test security_probe_revocation a_silent_revocation_list_server` | given up on after 5 s, certificate refused |

## Findings

| id | finding | disposition | reason | in the security section |
|---|---|---|---|---|
| F1 | The address of a revocation list, read from the origin's own certificate, is fetched on a plain socket with no private-address check (`rust/src/revocation.rs`, `fetch`). A certificate that names a loopback, local-network or link-local address as its list address makes the core send a GET to it. | accepted | Not fixed in this slice: the core's source is outside the slice's files, so the test records today's behaviour (it passes while the address is reached) and must be turned around when the fix is made. Exposure is small: it exists on Android only, only for a certificate that the platform accepted as trusted but reports revoked without an OCSP responder (a certificate authority had to issue it with that address), the request is a bare GET whose answer is read only as a revocation list and never shown, and the wait is 5 s and 16 MiB. The fix is to apply the origin's address rule to the list address, as to any connection of the core. The maintainer decides before publishing. | no |
| F2 | The caching server accepts a request before it has checked the secret on a slot: 64 connections that send nothing hold every place until the 15 s head timeout, and the player's request waits. A second app on the device can do this repeatedly. | accepted | Loopback only, needs an app on the same device, and it denies playback only: no file is read, no origin is asked and nothing is stored. The slot count and the head timeout are the limits the plan set. | no |
| F3 | The address the player holds carries the secret, so an app or a player error that logs the address logs the secret. | accepted | By design: the player has to send it. The README tells the reader not to log that address. The secret lasts one start. | yes |
| F4 | With the option off, and with the option on plus a `urlKeyExtractor`, the JavaScript proxy has no secret and no authentication: another app on the device that finds the port can use it. | accepted | Not part of the Rust core and unchanged by this release. The README Security section says it first. | yes |
| F5 | `rncv_core_serve`, the caching server that asks for no secret, is an exported symbol of the shipped library. | accepted | It is a C symbol of the app's own binary, not an address; only code inside the host app can call it, and the library never does. It exists for the checks on the development machine. | n/a |
