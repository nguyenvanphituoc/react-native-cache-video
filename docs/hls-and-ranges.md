# HLS playlists and byte ranges

How prefetch treats master playlists, and which byte-range behaviours work.

## Master playlists

Most real HLS URLs are **master** playlists: the body lists renditions (`#EXT-X-STREAM-INF`)
pointing at *variant* playlists, and the actual media is one level further down.

Prefetch follows **the first variant** of a master playlist and fetches the first `prefetch.segmentCount`
segments of it (3 by default), with the `EXT-X-MAP` file when the playlist has one. The other variants and a
separate audio rendition are not fetched ahead; the player's own requests cache them.

One exception: a byte-range HLS video is fetched whole, whatever `segmentCount` is from 1 up. Its segments
(`EXT-X-BYTERANGE`) are parts of one media file, and prefetch asks for that file once, with no `Range`. With 0 it
asks for no segment, but a file that a tag such as `EXT-X-MAP` names is still fetched whole.

## Byte-range status

- A `Range` request is answered `206` with `Content-Range`, from the cached file or from a download that is
  still running. A range that has not arrived yet waits for those bytes.
- A range that starts at or past the length of the file is answered `416`.
- When the origin does not say how long the file is, a range waits for the end of the download, because a `206`
  names the total.
- `EXT-X-BYTERANGE` playlists work: the parts are cut from the ranges the player asks for.
- A download that fails while a range is waiting ends that answer short; it is never filled with zeros.
