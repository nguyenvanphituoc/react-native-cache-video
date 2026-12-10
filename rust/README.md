# The Rust core

A loopback server that downloads, saves and serves HLS for the player. An app turns it on with
`rustPlayback` on `CacheManagerProvider`:

```tsx
<CacheManagerProvider rustPlayback cachePolicy={policy}>
```

The cache index and eviction stay in JavaScript. MP4 does not go through the core: a pre-cached MP4
plays from its file, as without the option.

The JavaScript proxy serves instead when the option is off, or when the app has a `urlKeyExtractor`
(the core cannot run it). With the option on in an app built without the core, the server state is
`failed` and the player gets the origin address.

## Read this before turning it on

### The core downloads with its own client

Its requests do **not** go through the app's networking stack. They skip:

- app interceptors,
- the system proxy,
- certificate pinning,
- cookies kept by the app.

Headers the player sends with a request are passed on to the origin, except those of the connection
itself. The client speaks HTTP/1.1 only.

### Certificates, and the Android revocation limit

Certificate chains are judged by the platform's verifier. A self-signed origin is refused.

**On Android, a certificate that names no OCSP responder and has been revoked by CRL is accepted.**
Android's verifier can only check revocation over OCSP, and reports every certificate without a
responder as revoked, including the good ones many public authorities now issue. The core lets that one
case through, after checking the host name itself. Such a certificate is not revocation-checked on
Android. Do not rely on the core to refuse revoked certificates there. For every other certificate the
platform's answer stands.

Revocation was not tested on either platform.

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

The built libraries are not in the repository and not in the published package. Without them the
library and the apps still build.

```bash
bash scripts/rust/build.sh android   # needs NDK 27.1.12297006
bash scripts/rust/build.sh ios       # needs Xcode
```

The toolchain and targets are named in `rust-toolchain.toml`. Output goes to `rust/dist/`. On iOS, run
`build.sh ios` before `pod install`: the pod decides then whether the core is linked. After pulling a
change to the core, build again, or the iOS app can fail to compile against the older library.

### Android: the verifier's Maven repository

The certificate verifier has a Kotlin part, shipped beside the built core. The app has to declare its
repository. The Expo config plugin does it. A React Native CLI app adds this to its root
`android/build.gradle`, as `example/android` does:

```gradle
allprojects {
    repositories {
        def rncv = rootProject.findProject(':react-native-cache-video')
        if (rncv != null) {
            maven {
                url = new File(rncv.projectDir, '../rust/dist/android/maven')
                content { includeGroup 'rustls' }
            }
        }
    }
}
```

## Checking

| Command | What it checks |
|---|---|
| `cargo test --manifest-path rust/Cargo.toml` | the core on the development machine |
| `bash scripts/rust/stop-check.sh <check>` | size, certificates in the app, building without the core |
| `bash scripts/acceptance/rust-cells.sh <cell>` | a Release host app playing and seeking through the core |
| `bash scripts/rust/final-check.sh <check>` | size of the finished core, and the written report |

The results of the last runs, and what was never run, are in
[`docs/baseline/rust-playback-report.md`](../docs/baseline/rust-playback-report.md).

## Known limits

- A segment being downloaded is held in memory until it and its readers are done. There is no size
  limit on a file or on a download.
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
