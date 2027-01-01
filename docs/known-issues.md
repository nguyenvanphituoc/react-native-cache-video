# Known issues

Known limitations of the current code.

## Known limitations

Current, verified against the code — not a wish list. What is not measured is in
[Performance and what is not measured](performance.md).

- **Real phones and the oldest supported systems were not run with 1.0.** Physical Android phones (#48) and the
  oldest supported systems, iOS 15.1 and Android API 24 (#47), were never run with any version, so those cells
  are `not accepted`.
- **iOS: a segment sent chunked over HTTP/1.1 is not kept.** `NSURLSession` takes a connection closed between
  two chunks for the end of the body, so such a body is played and not written to the cache. A body with a
  `Content-Length`, and any body over HTTP/2 or HTTP/3, is kept. Android keeps chunked bodies.
- **A body with no `Content-Length` and no mark of its end can be cut without anyone knowing** (on iOS this
  includes chunked HTTP/1.1). The player gets what came. Nothing of it is kept, and a byte range of an `.mp4`
  that is still downloading is then asked of the origin.
- **iOS: a body that says it is gzip and is not fails.** `NSURLSession` unpacks it before the library sees it.
- **iOS: the private-origin check is of the name, not of the connection.** The core looks the name up before a
  request and `NSURLSession` looks it up again, so a name that answers differently the second time (DNS
  rebinding) is not caught. Behind a proxy, on both platforms, the proxy's look-up decides.
- **Android: with a system HTTP proxy, the player's requests to `127.0.0.1` can go to the proxy** and never reach
  the local server (seen on an Android 16 emulator with a global proxy and no bypass list). Add `127.0.0.1` to the
  proxy's bypass list, or have your `OkHttpClientFactory` set a `ProxySelector` that answers `Proxy.NO_PROXY`
  for it.
- **At most 16 requests wait at once for a player that does not read.** A further one fails, and can be
  asked again.
- **A slow origin can leave the first screen blank for long.** With segments arriving slower than they play, one
  iOS run showed no picture for over 110 s although all had arrived after 41 s. The cause is not known.
- **Under `cache.maxVideos`, segments and playlists of HLS videos that no index lists are counted only once the
  video is played** (a cache written by 0.8.1's JavaScript engine). `cache.maxBytes` counts them all.
- **A query segment cached by 0.8.1 under a name without its query** goes to whichever video asks for it first.
- **A far seek on a large `.mp4` that is not cached waits** until the download reaches it.
- **An origin that declares no length** makes a byte range wait for the whole download.
- **A `200` whose origin sends more bytes than its `Content-Length`** is kept at the declared length.
- **Prefetch of a master playlist follows only its first variant**, so a separate audio rendition is not
  cached by prefetch. `prefetch.runInBackground` has no effect: the provider stops the server in the
  background.
- **Prefetch does not cut a byte-range video short.** A byte-range HLS video is fetched whole, whatever
  `segmentCount` is from 1 up, because its segments are parts of one file and prefetch asks for that file without
  a `Range`. A long video costs its full size.
- **The core keeps `prefetch.window` videos of the window it is sent** (3 by default), fewer than the 4 of the
  hook's own default window; raise `prefetch.window` to keep them all.
- **Cache status events have no `HIT`.** Ask `cacheManager.lookup(url)`.
- **The `key` of an `RNCV_CACHE_STATUS` event is not spelled as `lookup` and `explainKey` spell it.** It has
  neither the `react-native-cache-video-` prefix nor the file extension. Cut both off before you compare:
  `key.slice(KEY_PREFIX.length + 1).split('.')[0] === event.key`.
- **`cache.maxVideos` counts playlists, not HLS videos.** For HLS, a master playlist and each variant played count
  as separate entries (a separate audio rendition too), so an adaptive video takes two places or more and is
  evicted sooner than the number suggests. Its master playlist can be evicted while a variant stays, and the video then
  does not play offline. Raise `cache.maxVideos`, or bound the cache with `cache.maxBytes`.
- **After an app restart, removing a video by address** knows its files only from the stored playlists; segments
  of a variant whose playlist was never stored stay until eviction.
- **A video kept by an earlier version under an address with no extension** is not played from the cache: the
  hook plays the origin, and `lookup` and removal by address answer unsupported.

## Known bugs

Found and fixed in earlier versions:

- [x] Cancel mechanism when cache evicts
- [x] Crash when entering background suddenly
- [x] Every proxy request double-dispatched when the server was started twice
- [x] Plain-text error bodies hanging the Android proxy
- [x] Origin 4xx/5xx bodies cached as if they were media
- [x] Prefetched segments invisible to byte accounting, leaked on evict
- [x] `Utils/util.ts` ↔ `Utils/cacheKeyPolicy.ts` require cycle (Metro warning)

Contributions welcome — please check the open issues for details.
