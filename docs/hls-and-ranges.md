# HLS playlists and byte ranges

How prefetch treats master playlists, and which byte-range behaviours work.

## Master playlists


Most real HLS URLs are **master** playlists: the body lists renditions (`#EXT-X-STREAM-INF`)
pointing at *variant* playlists, and the actual `.ts` media is one level further down.

Prefetch descends that ladder. Given a master, it picks the **lowest advertised `BANDWIDTH`**
rendition — the cheapest bet to place before the player has chosen one, and where HLS players
conventionally start before adapting upward — then warms that variant's first `segmentCount`
segments. Descent is exactly one level, guarded so a malformed self-referential ladder
terminates instead of looping.

> Before this landed, a master playlist's rendition URIs were mistaken for media segments, so
> prefetching a typical stream downloaded five small `.m3u8` files and **no video at all**.
> Verified against `https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8`: five variants, of which
> the 240p rung resolves to 64 real `.ts` segments.

A media (non-master) playlist is unaffected — it is used directly, with a single fetch.

## Byte-range status


`main` used to forward the player's `Range` header to origin and read/write at a range-suffixed
path. That regressed, and this release restores it:

| Behaviour | Status |
|---|---|
| `Range` header forwarded to origin | ✅ |
| Response body is the ranged bytes, not the whole file | ✅ |
| Cached at the range-suffixed path (next identical range is a disk hit) | ✅ |
| Origin's status code passed through (`206` instead of a hard-coded `200`) | ✅ |
| `Content-Range` returned to the player | ✅ |
| A **cache hit** on a ranged request answers `206` with `Content-Range` | ✅ see below |

Returning `Content-Range` required a native change: `respond` previously took
`(requestId, code, type, body)` with no header channel on either platform, so no response header
could be returned from JS at all. It now takes an optional fifth `headersJson` argument, which
both platforms parse defensively — a malformed payload costs the headers, never the response.

> **When a ranged hit answers `200`.** The total size seen on the first fetch is saved in the cache
> registry, which is written to disk when the server stops (for example when the app goes to the
> background) or the memory cache is disabled. A segment with no saved total, such as one cached just
> before the app was killed, is served as `200` without `Content-Range`.
