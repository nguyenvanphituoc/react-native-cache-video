# Rust core against the JavaScript proxy

Five measurements of the same Release build of `example/`, once with `rustPlayback` off (the JavaScript
proxy) and once on (the Rust core), three runs each; a figure is the median of its runs. Every number is of a
virtual device (an Android emulator, an iOS simulator on this Mac) and is labelled so: it says nothing about a
phone. Written by `bash scripts/acceptance/rust-compare.sh <platform>`; the evidence of each run, including which
server answered it, is in `artifacts/acceptance/<run>-rust-compare-<platform>/`.

Android: measured 2026-12-11. iOS: measured 2026-12-11.

## Figures

| measurement | platform | option | figure | unit | runs | label |
|---|---|---|---|---|---|---|
| time to first byte | android | off | 48 | ms | 3 | virtual-device |
| time to first byte | android | on | 49 | ms | 3 | virtual-device |
| time to first byte | ios | off | 16 | ms | 3 | virtual-device |
| time to first byte | ios | on | 17 | ms | 3 | virtual-device |
| JavaScript memory while scrolling | android | off | 2.6 | MB | 3 | virtual-device |
| JavaScript memory while scrolling | android | on | 2.7 | MB | 3 | virtual-device |
| JavaScript memory while scrolling | ios | off | 2.3 | MB | 3 | virtual-device |
| JavaScript memory while scrolling | ios | on | 2.4 | MB | 3 | virtual-device |
| peak memory on 1080p HLS | android | off | 151 | MB | 3 | virtual-device |
| peak memory on 1080p HLS | android | on | 114.3 | MB | 3 | virtual-device |
| peak memory on 1080p HLS | ios | off | 327 | MB | 3 | virtual-device |
| peak memory on 1080p HLS | ios | on | 308.4 | MB | 3 | virtual-device |
| cache hit rate | android | off | 100 | % | 3 | virtual-device |
| cache hit rate | android | on | 100 | % | 3 | virtual-device |
| cache hit rate | ios | off | 100 | % | 3 | virtual-device |
| cache hit rate | ios | on | 100 | % | 3 | virtual-device |
| start time | android | off | 268 | ms | 3 | virtual-device |
| start time | android | on | 167 | ms | 3 | virtual-device |
| start time | ios | off | 517 | ms | 3 | virtual-device |
| start time | ios | on | 500 | ms | 3 | virtual-device |

## Bar

The bar is that the core is no worse than the JavaScript proxy on a figure. A figure where it is worse is named
here, and fixing it is a new pitch.

| measurement | platform | JavaScript proxy | core | meets the bar | note |
|---|---|---|---|---|---|
| time to first byte | android | 48 | 49 | no | the core is worse: does not meet the bar |
| time to first byte | ios | 16 | 17 | no | the core is worse: does not meet the bar |
| JavaScript memory while scrolling | android | 2.6 | 2.7 | no | the core is worse: does not meet the bar |
| JavaScript memory while scrolling | ios | 2.3 | 2.4 | no | the core is worse: does not meet the bar |
| peak memory on 1080p HLS | android | 151 | 114.3 | yes |  |
| peak memory on 1080p HLS | ios | 327 | 308.4 | yes |  |
| cache hit rate | android | 100 | 100 | yes |  |
| cache hit rate | ios | 100 | 100 | yes |  |
| start time | android | 268 | 167 | yes |  |
| start time | ios | 517 | 500 | yes |  |

### Not meeting the bar

- time to first byte on android (core 49 ms, JavaScript proxy 48 ms)
- time to first byte on ios (core 17 ms, JavaScript proxy 16 ms)
- JavaScript memory while scrolling on android (core 2.7 MB, JavaScript proxy 2.6 MB)
- JavaScript memory while scrolling on ios (core 2.4 MB, JavaScript proxy 2.3 MB)

## How each figure is taken

- **time to first byte**: from the app asking the proxy for a segment that nobody has cached until the answer
  begins (`fetch` resolves), local test origin.
- **JavaScript memory while scrolling**: peak Hermes heap in use (`js_allocatedBytes`) while a list scrolls and
  two playlists and five segments are fetched through the proxy.
- **peak memory on 1080p HLS**: peak resident memory of the whole app process, read from outside every second
  (Android: `dumpsys meminfo` total PSS; iOS simulator: `ps` resident size), while 8 seconds of a 1080p
  MPEG-TS stream play.
- **cache hit rate**: one minus the segments the origin was asked for when the same video plays a second time,
  over those it was asked for the first time.
- **start time**: from giving the player the address, cache empty, until the player's first progress.

## Limits

- Virtual devices only. A simulator shares this Mac's memory management, so its figures differ from a phone's.
- The origin is local (loopback), so network time is almost nothing: the figures tell the cost of the proxies,
  not of a network.
- Three runs. A difference smaller than the spread of the runs is not a difference; each run's own figure is in
  `figures.json` of its evidence folder.
