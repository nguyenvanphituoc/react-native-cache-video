---
schema_version: 1
feature: rust-only-core
entry_point: "src/index.tsx"
---

# Plan — rust-only-core

The Rust core becomes the engine for everyone by default: it serves HLS and MP4, runs prefetch, applies key rules the
developer gives as JSON, and keeps the one index. The developer stays in charge of two things: the eviction policy
(the core asks the developer's policy which videos to drop and falls back to a built-in policy after a timeout) and
debugging (structured log events, access batches, `dump`, `explainKey`). The JS proxy stays behind a deprecated
`legacyJsProxy` flag; its code is removed in a later pitch. Options the core cannot honour are refused with
`OPTION_REMOVED`. Work is in the Rust core (`rust/`), the native bridges (`ios/`, `android/`), the JS layer (`src/`),
and the two host apps. Nothing is merged, tagged or published.

## Requirements

| req | clause | source |
|---|---|---|
| REQ-1 | The core serves an MP4 request through the local server, with the same key and file rules as HLS files | R1, A1 |
| REQ-2 | An MP4 is downloaded once, a range request (seek) is answered from the file, and it plays again offline | R2, A1 |
| REQ-3 | Every request to the core server must carry the per-start secret, in every configuration | R11, A6 |
| REQ-4 | The core refuses to fetch a revocation-list address that is private, local or a name that resolves to one | R15, A6 |
| REQ-5 | A playlist that starts with a byte order mark is parsed and plays | R15, A6 |
| REQ-6 | Prefetch runs inside the core, within the window and concurrency set by configuration, and keeps going while JS does not poll | R3, A2 |
| REQ-7 | The core applies key rules given as JSON, and `explainKey(url)` returns the key and the rule that produced it | R4, A3 |
| REQ-8 | With no key rules, a URL gets the same cache key the previous version gave it | R10, A3 |
| REQ-9 | When the cache is over its limit the core sends a request with an id and the candidates, applies the victims the developer returns, never evicts a protected or in-use video, and drops a late or unknown reply | R5, A4 |
| REQ-10 | When no valid reply arrives within the timeout, the core applies its built-in policy so the limit holds, and emits a fallback event naming the request | R5, A4 |
| REQ-11 | The core counts accesses per key and hands them out in batches; when not polled the batches coalesce into counts, and no count is lost | R6, A4b |
| REQ-12 | The core records structured events (request, hit or miss, bytes, eviction, prefetch, clear, error) in a ring buffer, hides signed query strings, and counts the events lost to overflow | R7, A9 |
| REQ-13 | `dump` lists every cached entry with key, size, count and last access, and `status` reports the totals | R8, A5 |
| REQ-14 | A cache of 10,000 files starts, and clears, in under 5 seconds each, and `clear` leaves no cache file behind | R14, A5 |
| REQ-15 | A cache folder the previous version wrote, including files its index does not list, is read at the first start without downloading a cached video again | R10, A5 |
| REQ-16 | The core is the default engine; the JS proxy runs only with `legacyJsProxy` set, with a deprecation warning in the log | R1, R16, A7 |
| REQ-17 | When the core is missing the library fails with the stable code `CORE_MISSING` and the host app shows it, and does not fall back silently | R11, A7 |
| REQ-18 | A removed option (request delegate, key function, `onAccess` or `onEvict` that change a Map) is refused at `configure` with the stable code `OPTION_REMOVED` | R12, A7 |
| REQ-19 | One config object (cache, prefetch, keyRules, logging, clear) is checked at `configure`, and a wrong value is refused with a config error that names the field | R9, A10 |
| REQ-20 | The JS layer hands each eviction request to the developer's policy and sends its answer back, and hands access batches and log events to the developer's handlers | R5, R6, R7, A4, A4b, A9 |
| REQ-21 | `explainKey`, `dump`, `status`, `remove`, `clear` and `prefetch` can be called from JS and return typed values | R4, R8, R9, A3, A5 |
| REQ-22 | Every new native method refuses null, a wrong type and a missing argument without crashing, on iOS and Android | rule for native modules |
| REQ-23 | Time to first byte and prefetch speed are measured with the JS thread idle and busy, JS proxy against core, on an iOS simulator and an Android emulator; idle playback is not worse than the JS proxy | R13, A11 |
| REQ-24 | In both host apps on both platforms the default core plays HLS and MP4, the developer's policy picks victims, the fallback event appears with JS busy, and the log, `dump` and `explainKey` show in the app | R1 to R9, V1 to V9 |
| REQ-25 | The README, the release notes, the Rust README and a migration guide state the default, the removed options and their replacements, and what is not measured | R12, R16 |
| REQ-26 | `reverseProxyURL` gives a core address for an MP4 address (`.mp4`, `.m4v`), so a player reaches the core's MP4 path with the default engine; other non-HLS addresses it cannot route stay refused with `UNSUPPORTED_URL` | R1, A1 (found in round 1) |
| REQ-27 | A `cache.protect` list of keys reaches the core, and a protected key is never listed as a candidate and never deleted by a reply or by the fallback | R5, A10 (found in round 1) |
| REQ-28 | When the app goes to the background or returns, the JS layer tells the core when it is ready, and the setting `prefetch.runInBackground` is documented as having no effect while the provider stops the server in the background | R3, A2 (found in round 1; cut in part, see Risks) |

## Cases

| case | req | kind | given | expect | check |
|---|---|---|---|---|---|
| REQ-1.1 | REQ-1 | happy | a request for `/clip.mp4` to a local origin that serves a 1 MiB MP4 | the core answers 200 with the 1 MiB body and writes one cache file named by the same rules as HLS files | `cargo test --manifest-path rust/Cargo.toml --test mp4` |
| REQ-1.2 | REQ-1 | boundary | a 0-byte MP4; an MP4 of exactly the size limit; a URL with a query string | the 0-byte file is served and not cached; the limit-sized file is cached; the query string is part of the key rule, not of the file name | `cargo test --manifest-path rust/Cargo.toml --test mp4` |
| REQ-1.3 | REQ-1 | invalid | an origin that answers 404, then one that answers `text/html` for an `.mp4` path | the core passes the 404 through and caches nothing; the HTML body is not stored as video | `cargo test --manifest-path rust/Cargo.toml --test mp4` |
| REQ-1.4 | REQ-1 | state | the same MP4 requested twice in a row | the second request is served from the file; the origin saw one fetch | `cargo test --manifest-path rust/Cargo.toml --test mp4` |
| REQ-1.5 | REQ-1 | failure | the origin closes the connection after 300 bytes of a 1 MiB body | the partial file is not kept as a cached video and the next request fetches again | `cargo test --manifest-path rust/Cargo.toml --test mp4` |
| REQ-2.1 | REQ-2 | happy | `Range: bytes=1000-1999` on an MP4 not yet cached | 206 with 1000 bytes; the whole file ends up cached with one origin fetch | `cargo test --manifest-path rust/Cargo.toml --test mp4` |
| REQ-2.2 | REQ-2 | boundary | `Range: bytes=0-0`, `bytes=-1` (suffix), and `bytes=1048576-` (start at the size) | 206 with 1 byte; 206 with the last byte; 416 for the start at the size | `cargo test --manifest-path rust/Cargo.toml --test mp4` |
| REQ-2.3 | REQ-2 | invalid | `Range: bytes=abc`, `bytes=5-2`, and two ranges `bytes=0-1,5-6` | each is answered with the whole file or 416 by one stated rule, never a crash | `cargo test --manifest-path rust/Cargo.toml --test mp4` |
| REQ-2.4 | REQ-2 | state | the origin is stopped after the first full download, then a range is requested | the range is answered from the file with the origin down | `cargo test --manifest-path rust/Cargo.toml --test mp4` |
| REQ-2.5 | REQ-2 | failure | two simultaneous requests for the same uncached MP4 | the origin saw one fetch and both requests got the full body | `cargo test --manifest-path rust/Cargo.toml --test mp4` |
| REQ-3.1 | REQ-3 | happy | a request with the right secret | served | `cargo test --manifest-path rust/Cargo.toml --test secret` |
| REQ-3.2 | REQ-3 | boundary | a secret one character short, one character long, and the secret of the previous start | refused each time | `cargo test --manifest-path rust/Cargo.toml --test secret` |
| REQ-3.3 | REQ-3 | invalid | no secret, an empty secret and a non-ASCII secret | refused with 403 and nothing is learnt about the cache | `cargo test --manifest-path rust/Cargo.toml --test secret` |
| REQ-3.4 | REQ-3 | state | the core is stopped and started again | the new start has a new secret and the old one is refused | `cargo test --manifest-path rust/Cargo.toml --test secret` |
| REQ-3.5 | REQ-3 | failure | the secret is requested while no core runs | `rustSecret` answers none and a request cannot be signed | `cargo test --manifest-path rust/Cargo.toml --test secret` |
| REQ-4.1 | REQ-4 | happy | a revocation-list address on a public name | fetched | `cargo test --manifest-path rust/Cargo.toml --test private_origin` |
| REQ-4.2 | REQ-4 | boundary | addresses `127.0.0.1`, `10.0.0.1`, `169.254.169.254`, `[::1]`, `[fe80::1]` and a name that resolves to `127.0.0.1` | each is refused | `cargo test --manifest-path rust/Cargo.toml --test private_origin` |
| REQ-4.3 | REQ-4 | invalid | an address that is not a URL, an empty one and one with a scheme other than http | refused without a fetch | `cargo test --manifest-path rust/Cargo.toml --test private_origin` |
| REQ-4.4 | REQ-4 | state | a public address that redirects to `127.0.0.1` | the redirect target is refused | `cargo test --manifest-path rust/Cargo.toml --test private_origin` |
| REQ-4.5 | REQ-4 | failure | the check cannot resolve the name | the fetch is refused, not allowed | `cargo test --manifest-path rust/Cargo.toml --test private_origin` |
| REQ-5.1 | REQ-5 | happy | a media playlist that starts with the bytes EF BB BF | its segments are listed and fetched | `cargo test --manifest-path rust/Cargo.toml --test playlist` |
| REQ-5.2 | REQ-5 | boundary | a playlist of only the BOM and `#EXTM3U`; a BOM in the middle of the file | the first lists nothing and does not crash; the second is not treated as a BOM | `cargo test --manifest-path rust/Cargo.toml --test playlist` |
| REQ-5.3 | REQ-5 | invalid | a file that starts with EF BB and then a letter | it is not a playlist and is passed through | `cargo test --manifest-path rust/Cargo.toml --test playlist` |
| REQ-5.4 | REQ-5 | state | n/a: parsing keeps no state | | n/a: parsing keeps no state |
| REQ-5.5 | REQ-5 | failure | n/a: a malformed file is the invalid case | | n/a: covered by REQ-5.3 |
| REQ-6.1 | REQ-6 | happy | a prefetch window of 3 videos and concurrency 2, with no poll for 5 seconds | all 3 are cached, never more than 2 downloading at once | `cargo test --manifest-path rust/Cargo.toml --test prefetch` |
| REQ-6.2 | REQ-6 | boundary | a window of 0; concurrency 1; a window larger than the list | 0 downloads nothing; 1 serialises; the larger window downloads the whole list and stops | `cargo test --manifest-path rust/Cargo.toml --test prefetch` |
| REQ-6.3 | REQ-6 | invalid | a negative window and a concurrency of 0 | refused with a config error, nothing downloads | `cargo test --manifest-path rust/Cargo.toml --test prefetch` |
| REQ-6.4 | REQ-6 | state | the app goes to the background with background prefetch off, then on | off pauses the downloads and on keeps them | `cargo test --manifest-path rust/Cargo.toml --test prefetch` |
| REQ-6.5 | REQ-6 | failure | the origin fails one of three videos | the other two finish and the failure is a log event | `cargo test --manifest-path rust/Cargo.toml --test prefetch` |
| REQ-7.1 | REQ-7 | happy | the rule `drop params token, sig` and the URL `https://h/v.m3u8?id=1&token=a&sig=b` | the key is the key of `https://h/v.m3u8?id=1` and `explainKey` names the rule | `cargo test --manifest-path rust/Cargo.toml --test key_rules` |
| REQ-7.2 | REQ-7 | boundary | rules `keep params id` with no `id` in the URL; two rules in order; a pattern at its length limit | no `id` gives the key of the URL without a query; the order is respected; the pattern at the limit is accepted and one character over is refused | `cargo test --manifest-path rust/Cargo.toml --test key_rules` |
| REQ-7.3 | REQ-7 | invalid | JSON that is not an array, an unknown rule name, a pattern that can run without end, `null` | refused with an error that names the rule; the core keeps its previous rules | `cargo test --manifest-path rust/Cargo.toml --test key_rules` |
| REQ-7.4 | REQ-7 | state | the rules are replaced while a download of the old key is running | the running download finishes under its old key and new requests use the new rules | `cargo test --manifest-path rust/Cargo.toml --test key_rules` |
| REQ-7.5 | REQ-7 | failure | a URL that cannot be parsed | `explainKey` returns an error, not a key | `cargo test --manifest-path rust/Cargo.toml --test key_rules` |
| REQ-8.1 | REQ-8 | happy | no key rules and 20 URLs taken from the previous version's key test fixtures | each key equals the previous version's key | `cargo test --manifest-path rust/Cargo.toml --test key_rules` |
| REQ-8.2 | REQ-8 | boundary | a URL with a fragment, a port, uppercase host and an encoded space | the key equals the previous version's key | `cargo test --manifest-path rust/Cargo.toml --test key_rules` |
| REQ-8.3 | REQ-8 | invalid | n/a: an unparsable URL is covered by REQ-7.5 | | n/a: covered by REQ-7.5 |
| REQ-8.4 | REQ-8 | state | n/a: keys keep no state | | n/a: keys keep no state |
| REQ-8.5 | REQ-8 | failure | n/a: no key rules cannot fail | | n/a: no key rules cannot fail |
| REQ-9.1 | REQ-9 | happy | a limit of 2 videos, 3 cached, and a reply that names the second-oldest | that video is deleted and an `evicted` event follows | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-9.2 | REQ-9 | boundary | a reply that names 0 videos; a reply that names all candidates; a reply naming the one protected video | 0 leaves the cache over the limit and asks again after the next write; all is applied except the protected one; the protected one is kept | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-9.3 | REQ-9 | invalid | a reply with an unknown key, a duplicate key, a wrong request id and a reply that is not a list | none of them deletes a file, and each is reported as a log event | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-9.4 | REQ-9 | state | the named video is being played when the reply comes | it is kept and the next candidate is not chosen in its place without a new request | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-9.5 | REQ-9 | failure | a reply that arrives after the fallback already ran | it is dropped and reported, and no file is deleted twice | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-10.1 | REQ-10 | happy | no reply within a timeout of 300 ms in the test | the built-in policy deletes enough to hold the limit and a `policy_fallback` event names the request id | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-10.2 | REQ-10 | boundary | a reply at the timeout minus 10 ms and one 10 ms after it | the first is applied and no fallback ran; the second is dropped | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-10.3 | REQ-10 | invalid | a timeout of 0, a negative one and one above the stated maximum | refused with a config error that names `evictionTimeoutMs` | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-10.4 | REQ-10 | state | three writes in a row while one request is pending | one request is pending at a time and the limit still holds when it resolves | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-10.5 | REQ-10 | failure | the file to delete is already gone | the fallback goes on with the next candidate and reports the missing file | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-11.1 | REQ-11 | happy | 5 requests for two keys with a poll after | one batch with a count of 3 for one key and 2 for the other | `cargo test --manifest-path rust/Cargo.toml --test access_batch` |
| REQ-11.2 | REQ-11 | boundary | no access between two polls; 100,000 accesses to one key between two polls | the first poll returns no batch; the second returns one entry with the count 100,000 | `cargo test --manifest-path rust/Cargo.toml --test access_batch` |
| REQ-11.3 | REQ-11 | invalid | an access to a key the index does not list | it is not counted and not an error | `cargo test --manifest-path rust/Cargo.toml --test access_batch` |
| REQ-11.4 | REQ-11 | state | counts gathered while no poll ran, then a poll | the counts are the sum, none is lost | `cargo test --manifest-path rust/Cargo.toml --test access_batch` |
| REQ-11.5 | REQ-11 | failure | the core is stopped with counts not yet polled | the index keeps the counts and the next start has them | `cargo test --manifest-path rust/Cargo.toml --test access_batch` |
| REQ-12.1 | REQ-12 | happy | one HLS request and one eviction | the log has an event for each with `requestId`, key, hit or miss, bytes and time | `cargo test --manifest-path rust/Cargo.toml --test log_ring` |
| REQ-12.2 | REQ-12 | boundary | a ring of 4 and 10 events | 4 are kept (the newest) and the lost counter says 6 | `cargo test --manifest-path rust/Cargo.toml --test log_ring` |
| REQ-12.3 | REQ-12 | invalid | a URL with `?sig=abc&Expires=1&token=t` in a log field | `sig`, `Expires` and `token` values are hidden in every event | `cargo test --manifest-path rust/Cargo.toml --test log_ring` |
| REQ-12.4 | REQ-12 | state | logging level off, then on | no event while off, events after, and the lost counter is unchanged by off | `cargo test --manifest-path rust/Cargo.toml --test log_ring` |
| REQ-12.5 | REQ-12 | failure | a ring size of 0 or negative | refused with a config error that names the field | `cargo test --manifest-path rust/Cargo.toml --test log_ring` |
| REQ-13.1 | REQ-13 | happy | three cached videos | `dump` lists three entries with key, size, count and last access, and `status` reports 3 entries and the byte total | `cargo test --manifest-path rust/Cargo.toml --test index_dump` |
| REQ-13.2 | REQ-13 | boundary | an empty cache and a cache of 10,000 entries | empty gives an empty list; 10,000 are listed in one call | `cargo test --manifest-path rust/Cargo.toml --test index_dump` |
| REQ-13.3 | REQ-13 | invalid | n/a: `dump` takes no argument | | n/a: `dump` takes no argument |
| REQ-13.4 | REQ-13 | state | a write during `dump` | the list is consistent: it holds the entry or not, never half of it | `cargo test --manifest-path rust/Cargo.toml --test index_dump` |
| REQ-13.5 | REQ-13 | failure | no index is open | `dump` answers a stable error code | `cargo test --manifest-path rust/Cargo.toml --test index_dump` |
| REQ-14.1 | REQ-14 | happy | a folder with 10,000 files | the first start takes under 5 seconds and `clear` takes under 5 seconds and removes every cache file | `cargo test --manifest-path rust/Cargo.toml --test index_scale` |
| REQ-14.2 | REQ-14 | boundary | 4,000 files, then 20,000 files | the time grows in line with the count (the 20,000 case under 2.5 times the 10,000 time) | `cargo test --manifest-path rust/Cargo.toml --test index_scale` |
| REQ-14.3 | REQ-14 | invalid | n/a: the count is not an input | | n/a: the count is not an input |
| REQ-14.4 | REQ-14 | state | 1,000 writes in a row | the index file is rewritten in part, not in full each time, and its size stays under 2 times the entries' size | `cargo test --manifest-path rust/Cargo.toml --test index_scale` |
| REQ-14.5 | REQ-14 | failure | the process is killed in the middle of `clear` | the next start finishes the clear or keeps a consistent index, never one that lists a deleted file | `cargo test --manifest-path rust/Cargo.toml --test index_scale` |
| REQ-15.1 | REQ-15 | happy | a folder and index written by the previous version | every cached video is kept and served from the file with no origin fetch | `cargo test --manifest-path rust/Cargo.toml --test index_migrate` |
| REQ-15.2 | REQ-15 | boundary | files the index does not list (the loose files of the previous version) | they are kept, marked loose, and leave only by the size limit, `remove` or `clear` | `cargo test --manifest-path rust/Cargo.toml --test index_migrate` |
| REQ-15.3 | REQ-15 | invalid | an index of an unknown version and a damaged one | neither deletes the cache without notice; each is reported as a log event | `cargo test --manifest-path rust/Cargo.toml --test index_migrate` |
| REQ-15.4 | REQ-15 | state | the first start migrates, then the process is killed and started again | the second start gives the same result | `cargo test --manifest-path rust/Cargo.toml --test index_migrate` |
| REQ-15.5 | REQ-15 | failure | the folder cannot be read | the core reports it and serves from the origin | `cargo test --manifest-path rust/Cargo.toml --test index_migrate` |
| REQ-16.1 | REQ-16 | happy | `configure` with no `legacyJsProxy` | the owner is the core and the JS proxy does not serve | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-16.2 | REQ-16 | boundary | `legacyJsProxy` true; `legacyJsProxy` false | true runs the JS proxy and logs a deprecation warning; false is the default | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-16.3 | REQ-16 | invalid | `legacyJsProxy` set to `'yes'`, `null` and `1` | refused with a config error that names the field | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-16.4 | REQ-16 | state | `configure` called twice with a different flag | the second call is refused while the first engine runs, with a stable code | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-16.5 | REQ-16 | failure | the core fails to start with the flag off | the error is reported and the JS proxy is not started | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-16.6 | REQ-16 | state | `<CacheManagerProvider>` rendered with no `config` prop and no `rustPlayback` | it serves through the core, not the JS proxy, and the owner it reports is the core | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-16.7 | REQ-16 | happy | `<CacheManagerProvider cachePolicy={new LFUPolicy(5)}>` with no `config` and no `rustPlayback` | the core starts with a limit of 5 videos (the native index start gets policy count-of-videos and capacity 5), the same bound the JS proxy gave | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-16.8 | REQ-16 | boundary | `LFUSizePolicy` with a byte limit, and `FreePolicy`, as `cachePolicy` with no `config` | the byte limit becomes the core's byte limit; `FreePolicy` gives no limit and says so in one log line | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-16.9 | REQ-16 | invalid | a custom `cachePolicy` class (not one of the three built-in policies) with no `config` and `legacyJsProxy` not set | refused with `OPTION_REMOVED` naming `cachePolicy` and the migration guide; no server starts | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-17.1 | REQ-17 | happy | the native library is absent | `configure` rejects with `CORE_MISSING` and the host app shows the banner | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-17.2 | REQ-17 | boundary | the library is present but `init` returns false | the same `CORE_MISSING` or a distinct stable code `CORE_INIT_FAILED`, never a start | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-17.3 | REQ-17 | invalid | n/a: no input is involved | | n/a: no input is involved |
| REQ-17.4 | REQ-17 | state | the library is added after a first failed start and `configure` is called again | the second call starts the core | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-17.5 | REQ-17 | failure | the library is absent and `legacyJsProxy` is false | no JS proxy is started | `yarn jest src/__tests__/core-default.test.ts` |
| REQ-18.1 | REQ-18 | happy | a config with a `delegate` | rejected with `OPTION_REMOVED` naming `delegate` and a pointer to the migration guide | `yarn jest src/__tests__/core-removed-options.test.ts` |
| REQ-18.2 | REQ-18 | boundary | a `urlKeyExtractor` function, an `onAccess` and an `onEvict` | each is rejected with its own field name; with `legacyJsProxy` true they are accepted as before | `yarn jest src/__tests__/core-removed-options.test.ts` |
| REQ-18.3 | REQ-18 | invalid | a removed option set to `undefined` and to `null` | `undefined` is accepted as absent; `null` is rejected | `yarn jest src/__tests__/core-removed-options.test.ts` |
| REQ-18.4 | REQ-18 | state | a rejected `configure`, then a valid one | the valid one starts the core; the rejected one left nothing behind | `yarn jest src/__tests__/core-removed-options.test.ts` |
| REQ-18.5 | REQ-18 | failure | n/a: a removed option is the happy case of rejection | | n/a: covered by REQ-18.1 |
| REQ-19.1 | REQ-19 | happy | a full config object with all five sections | accepted and each section reaches the core | `yarn jest src/__tests__/core-config.test.ts` |
| REQ-19.2 | REQ-19 | boundary | an empty object; one section only; every number at its stated minimum and maximum | accepted with the documented defaults | `yarn jest src/__tests__/core-config.test.ts` |
| REQ-19.3 | REQ-19 | invalid | a number as a string, a negative limit, `NaN`, an unknown section, a null section | each refused with a config error that names the field | `yarn jest src/__tests__/core-config.test.ts` |
| REQ-19.4 | REQ-19 | state | `configure` called again with a changed limit | the new limit reaches the core without a restart | `yarn jest src/__tests__/core-config.test.ts` |
| REQ-19.5 | REQ-19 | failure | the core refuses a value the JS check allowed | the core's error reaches the developer with the field name | `yarn jest src/__tests__/core-config.test.ts` |
| REQ-20.1 | REQ-20 | happy | an eviction request in a poll and a policy function that returns two keys | the reply with the request id and those two keys is sent; a log event reaches `onLog`; a batch reaches `onAccessBatch` | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-20.2 | REQ-20 | boundary | a policy that returns an empty list and a policy that returns a promise | an empty list is sent as is; the promise is awaited | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-20.3 | REQ-20 | invalid | a policy that throws, returns a string, or returns keys not in the candidates | no reply is sent for a throw; the invalid ones are sent as they are and the core refuses them; each is a log event | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-20.4 | REQ-20 | state | two polls in a row with the same pending request | the policy is called once | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-20.5 | REQ-20 | failure | the JS thread is blocked past the timeout | the core's fallback ran and the late reply is dropped (checked against the native mock's timing) | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-21.1 | REQ-21 | happy | `explainKey`, `dump`, `status`, `remove`, `clear` and `prefetch` against the native mock | each returns the typed value | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-21.2 | REQ-21 | boundary | `dump` of an empty cache; `prefetch([])`; `remove` of an unknown key | an empty list; a no-op; a false result | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-21.3 | REQ-21 | invalid | `explainKey(null)`, `remove(42)`, `prefetch('x')` | each rejects with a typed error and calls nothing native | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-21.4 | REQ-21 | state | a call before `configure` | rejected with a stable code | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-21.5 | REQ-21 | failure | the native call rejects | the rejection reaches the developer with the native code | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-21.6 | REQ-21 | state | the core answers `status` with `policy` as a name string, for each policy name the core emits | `status()` resolves with the typed totals and never rejects with `CORE_REFUSED` for a valid answer | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-22.1 | REQ-22 | happy | each new native method with correct arguments, in a Release build on a simulator | it answers | `bash scripts/acceptance/rust-bad-values.sh ios` |
| REQ-22.2 | REQ-22 | boundary | the same on an Android emulator | it answers | `bash scripts/acceptance/rust-bad-values.sh android` |
| REQ-22.3 | REQ-22 | invalid | each argument null, of a wrong type and missing, on iOS | every call ends in an error, the app lives and the core still serves | `bash scripts/acceptance/rust-bad-values.sh ios` |
| REQ-22.4 | REQ-22 | state | the same on Android | the same | `bash scripts/acceptance/rust-bad-values.sh android` |
| REQ-22.5 | REQ-22 | failure | n/a: a failing call is the invalid case | | n/a: covered by REQ-22.3 |
| REQ-23.1 | REQ-23 | happy | the comparison on an Android emulator and an iOS simulator, JS idle | the report holds time to first byte and prefetch speed for the JS proxy and the core, idle not worse for the core | `node scripts/release/report-check.mjs only-perf` |
| REQ-23.2 | REQ-23 | boundary | the same with the JS thread busy for the whole run | the report holds the busy figures next to the idle ones, whatever they show | `node scripts/release/report-check.mjs only-perf` |
| REQ-23.3 | REQ-23 | invalid | a report with a missing cell or a figure with no unit | the check exits 1 | `node scripts/release/report-check.mjs self-test` |
| REQ-23.4 | REQ-23 | state | n/a: a measurement has no state | | n/a: a measurement has no state |
| REQ-23.5 | REQ-23 | failure | a cell that could not be run | it is reported not accepted with the reason, never a pass | `node scripts/release/report-check.mjs only-perf` |
| REQ-23.6 | REQ-23 | state | the JS proxy's prefetch figure | it is taken after its prefetch call resolved and the files exist, not when the call returned | `node scripts/release/report-check.mjs only-perf` |
| REQ-24.1 | REQ-24 | happy | Release builds of `example/` and `example-expo/` on iOS and Android | HLS and MP4 play through the core, and the screen shows the state, the log, the dump and `explainKey` | `node scripts/release/report-check.mjs only-cells` |
| REQ-24.2 | REQ-24 | boundary | a limit of 2 videos and a policy in the app, then the JS thread made busy | the policy's victims are deleted; with JS busy the fallback event appears | `node scripts/release/report-check.mjs only-cells` |
| REQ-24.3 | REQ-24 | invalid | a delegate passed to `configure` in the app | the app shows `OPTION_REMOVED` | `node scripts/release/report-check.mjs only-cells` |
| REQ-24.4 | REQ-24 | state | background then foreground, and a kill and reopen | the cache survives and plays again | `node scripts/release/report-check.mjs only-cells` |
| REQ-24.5 | REQ-24 | failure | a cell that could not be run | reported not accepted with the reason | `node scripts/release/report-check.mjs only-cells` |
| REQ-24.6 | REQ-24 | state | an MP4 in each host app on each platform | the player's address is on the core port and the log shows the core's request for it | `node scripts/release/report-check.mjs only-cells` |
| REQ-25.1 | REQ-25 | happy | the four documents | each states the default engine, the removed options with their replacements, and the figures not measured | `node scripts/release/report-check.mjs only-docs` |
| REQ-25.2 | REQ-25 | boundary | the order of the statements | the default and the removed options come before any claim of improvement | `node scripts/release/report-check.mjs only-docs` |
| REQ-25.3 | REQ-25 | invalid | a document that claims a performance gain with no measured figure | the check exits 1 | `node scripts/release/report-check.mjs self-test` |
| REQ-25.4 | REQ-25 | state | n/a: a document has no state | | n/a: a document has no state |
| REQ-25.5 | REQ-25 | failure | n/a: a missing file fails the check of REQ-25.1 | | n/a: covered by REQ-25.1 |
| REQ-26.1 | REQ-26 | happy | `https://h/v.mp4` after the core started | a core address with the secret, whose request the core serves | `yarn jest src/__tests__/core-mp4-route.test.ts` |
| REQ-26.2 | REQ-26 | boundary | `https://h/V.M4V`, `https://h/v.mp4?x=1` and `https://h/v.mp4#t=5` | each gets a core address that keeps the query and drops the fragment | `yarn jest src/__tests__/core-mp4-route.test.ts` |
| REQ-26.3 | REQ-26 | invalid | `https://h/v.ts`, then `ftp://h/v.mp4` and an empty string | `https://h/v.ts` gives `UNSUPPORTED_URL`; `ftp://h/v.mp4` and the empty string give `INVALID_URL`, the address comes back unchanged with one warning, and the test asserts those codes | `yarn jest src/__tests__/core-mp4-route.test.ts` |
| REQ-26.4 | REQ-26 | state | the core has not started | `reverseProxyURL` never throws: the origin address comes back with one `SERVER_NOT_STARTED` warning (`APP_BACKGROUNDED` when the background stopped the server), so playback still works, and the test asserts it | `yarn jest src/__tests__/core-mp4-route.test.ts` |
| REQ-26.5 | REQ-26 | failure | the same MP4 address with `legacyJsProxy` true | the legacy behaviour, unchanged | `yarn jest src/__tests__/core-mp4-route.test.ts` |
| REQ-26.6 | REQ-26 | boundary | an address with no query read through the bare React Native `URL`, whose `pathname` gains a trailing slash (`https://h/video.mp4` gives `/video.mp4/`) | it still gets a core address, because the test cuts the query and fragment from the string and does not rely on `pathname` | `yarn jest src/__tests__/core-mp4-route.test.ts` |
| REQ-27.1 | REQ-27 | happy | a protect list of one key, the cache over its limit | the candidates leave that key out and the fallback deletes others | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-27.2 | REQ-27 | boundary | a protect list holding every cached key | nothing is evicted, the cache stays over the limit and a log event says so | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-27.3 | REQ-27 | invalid | a protect list that is not a list, holds a number, or holds 100,000 keys | a config error that names `cache.protect` | `yarn jest src/__tests__/core-config.test.ts` |
| REQ-27.4 | REQ-27 | state | a second `configure` with another protect list | the new list is in force at once | `yarn jest src/__tests__/core-config.test.ts` |
| REQ-27.5 | REQ-27 | failure | a protected key that is not cached | it is ignored without an error | `cargo test --manifest-path rust/Cargo.toml --test evict` |
| REQ-28.1 | REQ-28 | happy | the app goes to the background with `prefetch.runInBackground` false | the state is sent to the core when it is ready and resent at the next serve; the README, the migration guide and the config comments say `runInBackground` has no effect while the provider stops the server in the background | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-28.2 | REQ-28 | boundary | active, background and active again within one second | the last state wins | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-28.3 | REQ-28 | invalid | n/a: the state comes from the system | | n/a: the state comes from the system |
| REQ-28.4 | REQ-28 | state | a state change before `configure` | it is sent after the core starts | `yarn jest src/__tests__/core-bridge.test.ts` |
| REQ-28.5 | REQ-28 | failure | the native call rejects | it is logged and nothing crashes | `yarn jest src/__tests__/core-bridge.test.ts` |

## Flows

| place | affordance | calls | slice |
|---|---|---|---|
| P1 | U1 `cache` config | `configure`, then the core's index limit and policy | S4 |
| P1 | U2 `keyRules` config | `configure`, then the core's key rule engine | S4 |
| P1 | U3 `prefetch` config | `configure`, then the core's prefetch scheduler | S4 |
| P1 | U4 `logging` config | `configure`, then the core's log ring and eviction timeout | S4 |
| P1 | U5 policy function `chooseVictims` | the poll handler that answers an eviction request | S4 |
| P1 | U6 handler `onAccessBatch` | the poll handler that delivers batches | S4 |
| P1 | U7 handler `onLog` | the poll handler that delivers log events | S4 |
| P1 | U8 calls `remove`, `clear`, `dump`, `status`, `explainKey`, `prefetch` | the bridge methods of the same names | S4 |
| P2 | U9 server state and port | `getServerState` and `subscribeServerState` | S5 |
| P2 | U10 live log list | the `onLog` handler | S5 |
| P2 | U11 buttons Prefetch, Clear, Dump, Explain key | the calls of U8 | S5 |
| P2 | U12 index list | the result of `dump` | S5 |
| P2 | U13 switch to keep the JS thread busy | a loop in the host app that blocks the JS thread | S5 |
| P2 | U14 banner `CORE_MISSING` | the error of `configure` | S5 |
| P1 | U15 `legacyJsProxy` flag | `configure`, which picks the owner | S4 |
| P1 | U16 error `OPTION_REMOVED` | `configure`, which refuses a removed option | S4 |
| P3 | N1 `configure(config)` | type guards and the removed-option check | S4 |
| P3 | N2 `startCore(config)` | the native start, which returns port and secret | S4 |
| P3 | N4 poll loop | `rustPoll` | S4 |
| P3 | N5 eviction handler | the developer's policy, then `rustEvictReply` | S4 |
| P4 | N10 to N16 bridge methods | the native methods in `ios/` and `android/` | S4 |
| P5 | N20 request handler for HLS and MP4 | the secret check, the key rules, the index and the download | S1 |
| P5 | N21 download | verified write of a cache file | S1 |
| P5 | N22 index | register, mark, remove, clear and `dump` | S2 |
| P5 | N23 to N26 eviction request, fallback, apply, delete | the pending requests and the built-in policy | S2 |
| P5 | N27 access batches | the poll queue | S2 |
| P5 | N28 log ring | the poll queue | S2 |
| P5 | N29 key rule engine | the request handler and `explainKey` | S3 |
| P5 | N30 prefetch scheduler | the downloader | S3 |
| P5 | N31 secret check | every request | S1 |
| P3 | N32 missing-core detection | `configure` | S4 |
| P3 | N41 owner choice | `configure`, the core or the legacy path | S4 |
| P3 | N42 legacy JS proxy path | the existing proxy code, unchanged, reached only through N41 | S4 |
| P3 | N43 removed-option check | `configure` | S4 |
| P2 | N40 loop that keeps the JS thread busy | a timer-free loop in the host app | S5 |

## Slices

| slice | reqs | files | depends_on | entry_call_site |
|---|---|---|---|---|
| S1 | REQ-1, REQ-2, REQ-3, REQ-4, REQ-5 | rust/src/server.rs, rust/src/download.rs, rust/src/origin.rs, rust/src/revocation.rs, rust/src/playlist.rs, rust/src/cache_name.rs, rust/src/lib.rs, rust/src/ios.rs, rust/src/android.rs, rust/include/rncv_core.h, rust/Cargo.toml, rust/Cargo.lock, rust/tests/common/mod.rs, rust/tests/mp4.rs, rust/tests/secret.rs, rust/tests/private_origin.rs, rust/tests/playlist.rs | | `rust/src/lib.rs` serve and start entry points |
| S2 | REQ-9, REQ-10, REQ-11, REQ-12, REQ-13, REQ-14, REQ-15 | rust/src/index.rs, rust/src/registry.rs, rust/src/log.rs, rust/src/server.rs, rust/src/lib.rs, rust/src/ios.rs, rust/src/android.rs, rust/include/rncv_core.h, rust/Cargo.toml, rust/Cargo.lock, rust/tests/common/mod.rs, rust/tests/evict.rs, rust/tests/access_batch.rs, rust/tests/log_ring.rs, rust/tests/index_dump.rs, rust/tests/index_scale.rs, rust/tests/index_migrate.rs, rust/tests/index_store.rs, rust/tests/index_policy.rs | S1 | `rust/src/lib.rs` index start and poll entry points |
| S3 | REQ-6, REQ-7, REQ-8 | rust/src/keyrules.rs, rust/src/prefetch.rs, rust/src/server.rs, rust/src/download.rs, rust/src/cache_name.rs, rust/src/lib.rs, rust/src/ios.rs, rust/src/android.rs, rust/include/rncv_core.h, rust/Cargo.toml, rust/Cargo.lock, rust/tests/common/mod.rs, rust/tests/prefetch.rs, rust/tests/key_rules.rs | S2 | `rust/src/lib.rs` configuration entry point |
| S4 | REQ-16, REQ-17, REQ-18, REQ-19, REQ-20, REQ-21, REQ-26, REQ-27, REQ-28 | src/ProxyCacheManager.ts, src/Libs/rustCore.ts, src/NativeCacheVideoHttpProxy.ts, src/types/type.d.ts, src/Hooks/useProxyCacheProvider.tsx, src/Provider/PrefetchWindow.ts, src/Provider/PreCacheProvider.ts, src/index.tsx, src/__mock__/native-cache-video-http-proxy.js, ios/CacheVideoHttpProxy.mm, android/src/main/java/com/cachevideo/CacheVideoHttpProxyModule.kt, android/src/main/java/com/cachevideo/RustCore.kt, src/__tests__/core-default.test.ts, src/__tests__/core-removed-options.test.ts, src/__tests__/core-config.test.ts, src/__tests__/core-bridge.test.ts, src/__tests__/core-mp4-route.test.ts, README.md, docs/migration-rust-core.md, rust/README.md, rust/src/index.rs, rust/src/lib.rs, rust/src/ios.rs, rust/src/android.rs, rust/include/rncv_core.h, rust/tests/evict.rs | S3 | `src/index.tsx` through `CacheManagerProvider` |
| S5 | REQ-22, REQ-23, REQ-24, REQ-25 | example/src/App.tsx, example/src/components/CoreOnlyPanel.tsx, example/src/components/BadValues.ts, example-expo/src/App.tsx, example-expo/src/components/CoreOnlyPanel.tsx, scripts/acceptance/rust-bad-values.sh, scripts/acceptance/rust-only.sh, scripts/acceptance/rust-compare.sh, scripts/release/report-check.mjs, docs/baseline/rust-only-matrix.md, docs/baseline/rust-only-perf.md, docs/migration-rust-core.md, README.md, CHANGELOG.md, rust/README.md, rust/src/prefetch.rs, rust/src/download.rs, rust/tests/prefetch.rs | S4 | the host apps' `App.tsx` |

## Risks

| risk | answer | cut |
|---|---|---|
| RH1: JSON key rules too weak, or too strong (an unbounded pattern stalls the core) | the rule set is a fixed list (drop params, keep params, drop or keep host, replace a path part by a pattern, in order) and the pattern language has a length limit and cannot run without end; REQ-7.2 and REQ-7.3 test both edges. A key function that needs outside data cannot be expressed and is refused as `OPTION_REMOVED`, with the replacement written in the migration guide | arbitrary key functions |
| RH2: the core never calls JS, and JS polls every 500 ms, so an eviction answer takes up to a poll interval | the timeout default is 2000 ms and is configurable; the first test in S2 measures a round trip in the core with a simulated poll, and S5 records the measured round trip on both virtual devices; if a measured round trip is more than half the timeout, the report says so. A push callback is a no-go for this pitch | a push callback |
| RH3: MP4 range requests, sizes and partial files differ from HLS; a locally played MP4 is not counted as an access | REQ-1 and REQ-2 cover ranges, partial files and single-flight; an MP4 read through the core counts as an access (REQ-11); a file the app plays without the core is outside this pitch and is stated in the docs | accesses outside the core |
| RH4: reading caches the previous version wrote, including files its index does not list | REQ-15: they are kept, marked loose, and leave only by the size limit, `remove` or `clear`; this is the behaviour already known from the index pitch | |
| RH5: log volume crossing the JS bridge | REQ-12 bounds it with a ring and counts what is lost; the level defaults to off | |
| RH6: both host apps on both platforms, Release builds, one device run at a time | S5 runs the cells one at a time and reports a cell that could not be run as not accepted with the reason; no parallel Release builds | |
| RH7: the secret must work the same in the React Native CLI and Expo installations | REQ-3 is checked in the core; REQ-24 observes both apps with the default settings | |
| Assumption: a configuration that passes a removed option is refused at `configure` with `OPTION_REMOVED` | chosen as the loudest and simplest behaviour (REQ-18); changing it to a warning is a one-line change in the plan and in S4 | |
| Estimates add up to 8.75 weeks against an appetite of 8.5 | named at the census; the parts that cannot be finished are reported as cuts, never as done | later parts of S5 first |
| Measurements come from virtual devices only | REQ-23 and REQ-24 say so in the report; no real-device figure is claimed | real phones |
| No-goes: deleting the JS proxy code (A8), a native network client, ExoPlayer's own cache, a push callback, real-phone measurements, request interception by the developer | none of them is planned; the delegate is replaced by the log and removed with `OPTION_REMOVED` | all of them |
| Flows: U9 to U14 and N40 exist only in the host apps | they are built in S5 and their data comes from the S4 handlers | |
| Round 1 failed REQ-16.1, REQ-21.1, REQ-23.1 and REQ-24.1 | REQ-16.6, REQ-21.6, REQ-23.6, REQ-24.6 and REQ-26 are added; the provider default is flipped, the `status` parsing is fixed, MP4 is routed through the core, and the core's prefetch speed is worked on in S5 (its row now holds the prefetch and download sources). The REQ-23 bar is not lowered: if round 2 still shows the core slower, the census reports it as a cut, never as met | none unless the census says so |
| The protect list and the app-state call were reported missing in round 1 | REQ-27 and REQ-28 are added to S4, whose row now holds the core entry points that REQ-27 needs | |
| REQ-24 does not name the oldest supported system | the oldest-system cells stay not accepted with the reason (no virtual device installed); the plan is not widened to claim them | oldest-system cells |
| Round 2 failed REQ-26.3, REQ-26.4 and REQ-28.1; the gate agent (decision log entry 2) judged the first two plan defects and the third a cut | REQ-26.3 and REQ-26.4 are amended to the existing public behaviour (`INVALID_URL` for `ftp://` and the empty string; the origin address with a `SERVER_NOT_STARTED` warning before the core starts). REQ-28.1 is amended: `prefetch.runInBackground` has no effect while the provider stops the server in the background, and is documented so; the plan had called it `prefetch.background`, the code calls it `runInBackground` | prefetch that continues or pauses at the end of a file while the app is in the background; carried as a new raw idea, to be decided with real-device evidence |
| QA-001 of the hunt: a provider given `cachePolicy` and no `config` ran the core with no limit and ignored the policy without a word, while the README showed it as the way to bound the cache | the three built-in policies map to the core's limits (REQ-16.7, 16.8) and a custom policy is refused with `OPTION_REMOVED` (REQ-16.9); the README examples are corrected | none |
