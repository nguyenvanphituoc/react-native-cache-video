# The Rust core

<!-- rust-only:start -->
## The default engine

**The Rust core is the default engine** of `configure` and of `<CacheManagerProvider config={...}>`. The JavaScript proxy stays only behind `legacyJsProxy: true`, which is deprecated.

**Removed options.** These are refused with the error code `OPTION_REMOVED` (the migration guide is `docs/migration-rust-core.md`): `delegate` (use `cache.chooseVictims`, and the `eviction` and `policy_fallback` events of `logging.onLog`), `urlKeyExtractor` (use `keyRules` and `explainKey`), `onAccess` (use `cache.onAccessBatch`) and `onEvict` (use the `eviction` event of `logging.onLog`). The `FreePolicy`, `LFUPolicy` and `LFUSizePolicy` classes become `cache.maxVideos` or `cache.maxBytes`. `legacyJsProxy: true` keeps the old options.

**Protect list.** `cache.protect` is a list of keys, spelled as `dump` lists them (and as `explainKey` answers), that the core never evicts: not offered to `chooseVictims`, not deleted by its reply, not deleted by the built-in policy. A key that is not cached is ignored; when every cached video is protected nothing is evicted and the log says `eviction_all_protected`; at most 10000 keys; a later `configure` replaces the list. A video just read or added, or in use, is still never offered to the policy.

**Provider default.** A provider with no `config` runs the Rust core (since round 2 of this change; before it, a provider with no `config` served with the JavaScript proxy). `rustPlayback` given explicitly keeps its older behaviour and `config: { legacyJsProxy: true }` asks for the JavaScript proxy. `reverseProxyURL` gives a core address to an HLS playlist and, with the core, to an `.mp4` or `.m4v` address (the fragment dropped, the query kept); any other address stays `UNSUPPORTED_URL`. The app's state reaches the core through `CacheManager.reportAppState`, which the provider calls at each change; the provider still stops the server when the app goes to the background, so `prefetch.runInBackground` has no effect there.

**Not measured.** Nothing is measured on a real phone (real phones) or on the oldest supported systems: no virtual device of an older system is installed, so those cells are `not accepted`; the first seek on a large MP4 that is not cached, which waits for the whole download, is not measured; a figure of speed is of a virtual device and is in `docs/baseline/rust-only-perf.md`, where a cell that could not be run is `not accepted` with its reason and where a figure at which the core is slower than the JavaScript proxy is stated as it is. No gain is claimed here.
<!-- rust-only:end -->

A loopback server that downloads, saves and serves HLS and MP4 for the player. It is the default engine: an app
gets it from `<CacheManagerProvider>` with no `config`, or with `config={...}`:

```tsx
<CacheManagerProvider config={{ cache: { maxVideos: 20 } }}>
```

The sections from here to "Read this before turning it on" describe the explicit `rustPlayback` mode, which
keeps its older behaviour; the settings of the default engine are in the root `README.md` ("Configuration").

**The cache index covers one of four modes.** With `rustPlayback` on, no `urlKeyExtractor` and one of the
built-in policies (`FreePolicy`, `LFUPolicy`, `LFUSizePolicy`) the core keeps the index of the cache folder
(`rncv-core-index.json`, written as a temporary file and renamed) and evicts. The other three modes keep the
JavaScript registry, with today's failure modes (written only when the server stops, lost in a crash, eviction
paused while JavaScript is busy): the default proxy, a custom `MemoryCachePolicyInterface` or
`MemoryCacheDelegate`, and `rustPlayback` on with a `urlKeyExtractor`. In those the core creates no index and
evicts nothing. The old registry file (`react-native-cache-video`) is left untouched: the core reads it once to
carry the videos over, records that in its own index, and never writes it.

In the index mode the core registers what it writes, applies the policy of the app (the count of `LFUPolicy`,
the bytes of `LFUSizePolicy`; `FreePolicy` evicts nothing) and skips a video that is played or downloaded. At
each start it removes `*.core.part` files and adopts cached files that the index does not list, by name; a
damaged index, or one of an unknown version, is kept beside the new one (`rncv-core-index.damaged-<n>`) and a
notice is sent. MP4 does not go through the core: a pre-cached MP4 plays from its file, as without the option,
and the app registers it with the index after the write. The count limit and the size limit hold while
JavaScript is busy or paused in this mode only.

The JavaScript proxy serves instead when the option is off, or when the app has a `urlKeyExtractor`
(the core cannot run it). With the option on in an app built without the core, the server state is
`failed` and the player gets the origin address.

## Read this before using it

### Who can use the server

While it serves, **each start makes a secret** (128 bits) that every address of the proxy carries; a request
without exactly that secret is answered 403 before anything is fetched or read. Use
`cacheManager.reverseProxyURL`, which adds it: an address built by hand from the port is refused. The
JavaScript proxy has no secret, and by default there is no authentication.

The core also **refuses private origins**: a private, loopback, link-local or carrier address (`10/8`,
`172.16/12`, `192.168/16`, `127/8`, `169.254/16`, `100.64/10`, `0/8`, the IPv6 forms), `localhost`, a name whose
lookup gives one, and a redirect to one are answered 403. The address of a certificate's revocation list on
Android is not checked this way (it is fetched by the certificate step, from what the certificate says).

**Limits:** a playlist is at most 8 MiB, a file at most 2 GiB (a longer answer is refused with 502, or cut when
it did not say its length), 64 connections are served at once (the next waits), and an origin silent for 30 s is
given up on (502). The core does not bound the size of the whole cache: that is the app's `cachePolicy`.

### The core downloads with its own client

Its requests do **not** go through the app's networking stack. They skip:

- app interceptors,
- the system proxy,
- certificate pinning,
- cookies kept by the app.

Headers the player sends with a request are passed on to the origin, except those of the connection
itself. The client speaks HTTP/1.1 only.

### Certificates, and revocation on Android

Certificate chains are judged by the platform's verifier. A self-signed origin is refused.

Android's verifier can only check revocation over OCSP, and reports every certificate without a
responder as revoked, including the good ones many public authorities now issue with a revocation list
(CRL) only. For that case the core checks the host name and then fetches the certificate's own list over
plain HTTP. The certificate is accepted when a current list, signed by its issuer, does not name it. For
every other certificate the platform's answer stands.

On Android such a certificate is therefore **refused** when:

- the list cannot be fetched within 5 seconds, is larger than 16 MiB, answers with a redirect, is out of
  date or is not signed by the issuer;
- the certificate names no `http` list address (some very short-lived certificates name none);
- the origin does not send the issuer's certificate.

A list is reused for up to one hour, so a revocation published meanwhile is seen late. Only the origin's
own certificate is checked against the list, not the issuers above it. The list request is made by the
core itself, so the app's cleartext traffic setting does not apply to it.

Revocation with a revoked certificate was tried in the library's tests only, not on a device.

### What the core logs

One line per event, in the platform log: tag `rncv-core` on Android (logcat), the unified log on iOS.
**It logs in every build, Release included, and there is no switch to silence it.**

Each line is `APPLOG {...}` with `ts` (milliseconds since 1970), `level`, `event` and `module`:

| `event` | Other fields |
|---|---|
| `server_started`, `server_stopped` | `port` |
| `request` | `requestId`, `status`, `resource` |
| `download` | `requestId`, `resource`, `bytes`, `kept` |
| `panic` | `at`: source file and line, never the message |

`resource` is the origin's host and the last part of the path (`cdn.example.com/seg001.ts`). The
scheme, port, other path parts and query are never logged. If a secret is part of the host name or of
the file name itself, it is logged.

## Building

The built libraries are not in the repository; they are made by the commands below and then packed into the
published package. Without them the library and the apps still build, and `configure` is refused with
`CORE_MISSING`.

```bash
bash scripts/rust/build.sh android   # needs NDK 27.1.12297006
bash scripts/rust/build.sh ios       # needs Xcode
```

The toolchain and targets are named in `rust-toolchain.toml`. Output goes to `rust/dist/`. On iOS, run
`build.sh ios` before `pod install`: the pod decides then whether the core is linked. After pulling a
change to the core, build again, or the iOS app can fail to compile against the older library.

### What the package holds

`npm pack` holds `rust/dist/android/jniLibs` (four processor types), `rust/dist/android/verifier.jar` (the
certificate verifier's Kotlin classes, so no Maven repository is declared) and `rust/dist/ios`. The library's
Gradle build and its podspec pick them up where they are. `bash scripts/release/pack-check.sh contents` checks
the package; it refuses a core built with `RNCV_LOCAL_ORIGINS=1`, the check build that may fetch from
`127.0.0.1` (the apps' own test origin is there; a shipped core refuses it).

## Checking

| Command | What it checks |
|---|---|
| `cargo test --manifest-path rust/Cargo.toml` | the core on the development machine |
| `bash scripts/rust/stop-check.sh <check>` | size, certificates in the app, building without the core |
| `bash scripts/acceptance/rust-cells.sh <cell>` | a Release host app playing and seeking through the core |
| `bash scripts/acceptance/rust-index.sh <cell>` | a Release host app in the index mode: a kill during a download, an upgrade from the JavaScript registry, the limit with JavaScript blocked |
| `node scripts/release/report-check.mjs index` and `index-docs` | the index matrix report, and the order of the documents' statement of scope |
| `bash scripts/rust/final-check.sh <check>` | size of the finished core, and the written report |
| `bash scripts/release/pack-check.sh contents` | what the package holds |
| `bash scripts/release/consumer-check.sh <cell>` | an app made outside the repository builds with the packed package and no Rust |

The results of the last runs, and what was never run, are in
[`docs/baseline/rust-playback-report.md`](../docs/baseline/rust-playback-report.md).

## Known limits

- The index mode does not count an MP4 that the app plays from its local path as an access (the C API has
  no access command), and `getCachedFile()` returns `undefined` there (`getCachedFileAsync()` answers from the
  disk). No proxy emits the `HIT` status today. Loose files that the index adopts (a lost or damaged
  index, files the default proxy wrote while the option was off) are never counted or evicted by an
  `LFUPolicy` count; a size limit, `remove` or `clear` removes them. Index work grows with the square of the
  number of files (1000 files 0.4 s, 4000 files 4.6 s, 10000 files 26 s in total): keep a cache to a few
  thousand files. `clear` leaves unlisted files, a URL ending in `.part` gives a name the index refuses, and
  `register` refuses an absolute path that spells the folder differently from the start call.
- REQ-021, REQ-043 and REQ-050 are text outside the repository and were never compared with the build. The
  open items of the Rust core release stay open: the revocation-list address on Android, no secret on the
  JavaScript proxy, the playlist with a byte-order mark, and the publish workflow that never ran.
- The index mode was observed in Release builds on virtual devices only (an iOS simulator and an Android
  emulator); not on iOS 15.1, Android API 24 or real phones.
- A segment being downloaded is held in memory until it and its readers are done, so a file of up to the 2 GiB
  limit can be held whole: the limit bounds one answer, not what is in memory at once.
- Relative addresses of a redirected playlist resolve against the address asked for, not the redirect
  target (the JavaScript proxy does the same).
- A playlist path holding `%2F` is resolved differently by the JavaScript proxy, so the two do not share
  those files.
- Prefetching a master playlist does not store its variant playlist, so a video that was prefetched and
  never played does not play offline.
- Removing a master playlist also removes its variants only if the core served the master since the app
  started.
- A prefetch still running when its video is removed can leave segment files that no entry lists.
- Prefetching a byte-range playlist downloads the whole shared file. With the option off, a prefetched
  and never played byte-range video does not play offline.
