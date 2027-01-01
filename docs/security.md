# Security

**The Rust core refuses every request that lacks its secret.** The library runs a small HTTP server inside your
app, so that the video player can read through the cache, and while it runs another app on the same device can
find its port. Each start makes a secret and the server refuses a request without it.

**What the server does**

- It listens on loopback only. Other devices on the network cannot connect, and nothing is advertised over
  Bonjour.
- `CacheManagerProvider` runs it while the app is in the foreground and stops it when the app
  leaves the foreground.
- It serves `GET` and `HEAD` only. Other methods are refused.
- A request cannot choose a path on disk: cache file names are derived by the library.

**What the core checks**

- **A secret of each start.** 128 bits of the system's random source. The address that
  `cacheManager.reverseProxyURL` gives carries it, and so does every address of a playlist the core
  rewrites. A request without it, with another one, or with two is answered 403 before anything is
  fetched or read. An address you build by hand from the server's port is answered 403 as well; use
  `cacheManager.reverseProxyURL`. The secret is not in `getServerState()`, not in the core's log, and
  not in the example apps' reports. It is in the address you give the player, so do not log that.
- **No private origins.** The core refuses (403) an origin that is a private or loopback address:
  `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `127.0.0.0/8`, `169.254.0.0/16`, `100.64.0.0/10`,
  `0.0.0.0/8`, `localhost` and `*.localhost`, their IPv6 forms (`::1`, `fc00::/7`, `fe80::/10`, mapped
  IPv4), a name whose lookup gives one (also among public ones), and a redirect to one. The name is looked
  up before every request, redirects included; when that look-up fails the platform is left to try, since a
  proxy may know the name. Android checks the address of every direct connection again, before the request
  is written. iOS gives no such moment, see below. The one exception is a host you list, written in full, in
  `origin.allowPrivateHosts`: not its subdomains, and not a look-alike.
- **Headers stay with their host.** A header of `origin.headers` is sent only to a host a rule names, checked
  again at each redirect; a redirect from `https` to `http` does not get them.
- **Limits.** One playlist is at most 8 MiB, one file at most 2 GiB (a longer answer is refused, or cut
  when it did not say its length), 64 connections are served at once (the next one waits for a free
  place), and an origin that is silent for 30 s is given up on (502). The total size of the cache is
  not a default of the core: bound it with `cache.maxVideos` or `cache.maxBytes`.

**What it does not protect against**

- **DNS rebinding on iOS.** The core looks a name up and `NSURLSession` looks it up again; a name that gives a
  public address the first time and a private one the second is connected to. On Android the connected address
  is checked, so this holds there only behind a proxy, which looks names up itself.
- **A secret is not an identity of an app:** another app that can read your app's memory or logs has it.
- **Cached files are not encrypted.** They sit in your app's cache folder as downloaded.
- **A cached segment is served without asking the origin again**, so an expired or revoked signed
  URL does not remove the cached copy. Delete cached files with `clear()`; `remove(key)` drops a single video.
- **A file without a video extension that is already on disk** (written by an earlier version) is still served.
- This is a cache, not content protection (DRM).

**Network settings in your app**

The player talks to the server over plain HTTP on loopback. Origins are asked with the platform's network stack
(`NSURLSession`, OkHttp), so its certificate checks, your pinning, your proxy, App Transport Security and your
network security config apply, and a server's certificate is judged by the system and your app alone. Use
`https` origins: cleartext to a remote origin is refused unless your app allows it. The [Expo config plugin](../README.md#use-with-expo)
allows cleartext traffic to loopback only. In a React Native CLI app, if a Release build blocks
requests to `127.0.0.1`, allow cleartext for `127.0.0.1` and `localhost` only, not for all traffic.

Your OkHttp interceptors run on the library's requests too. One that adds a token or a cookie to every request
adds it to CDN hosts as well, also after a redirect, and `origin.headers` cannot take it back: make such an
interceptor check the host.
