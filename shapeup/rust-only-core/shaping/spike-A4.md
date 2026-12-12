---
shaping: true
feature: "[[rust-only-core]]"
doc_type: spike
part: A4
status: resolved
---

# Spike: can the core ask JS which videos to evict and wait for the answer?

## Question
Shape part A4 has the core send eviction candidates to JS when the cache is over its limit, wait for the ordered victims, and fall back to the built-in policy after a timeout (200 ms was assumed). Does the bridge that exists today support that, on both platforms?

## Acceptance Condition
Yes: the core can reach JS and get an answer back within the timeout, with no new native surface.
No: A4 needs another way for the core to reach JS, or a different timeout, and the shape changes.

## Investigation
Read from the code of this repository; nothing was run on a device.

- The core never calls JS. `rust/include/rncv_core.h` lists `rncv_core_poll` and the `rncv_core_index_*` calls, and no call takes a function pointer. The Android side (`android/src/main/java/com/cachevideo/RustCore.kt`) has `poll` and no listener.
- JS pulls. `src/ProxyCacheManager.ts` polls the core every `RUST_POLL_MS = 500`. Evictions and notices wait in the poll queue until the next poll (`rust/src/index.rs`).
- JS can reply at any time through the existing bridge methods (`rustIndexRemove`, `rustIndexRelease`, and so on); a new reply method for victims would be the same kind of call.
- The iOS module already pushes events to JS from native code with `RCTDeviceEventEmitter` (`ios/CacheVideoHttpProxy.mm`), so a push from the native layer is possible there. It needs a callback registered with the core, which is new surface on both platforms (a C function pointer on iOS, a JNI attach on Android).

What this means for the 200 ms assumption: with a 500 ms poll, JS sees a request 250 ms later on average and up to 500 ms later, so most requests would pass 200 ms before JS even looks. The value 200 ms was my own, not a measurement.

Not measured: round-trip latency of a push, and of a poll, while the JS thread is busy.

## Decision
Yes, with a changed timeout. No for 200 ms on the current bridge.

Two routes, one of which has to be chosen for A4 and A4b:
1. Use the existing poll. Default timeout of 1 to 2 seconds (configurable), poll answer carries the pending eviction request, JS replies through a new bridge method. No new native surface. Between the request and the answer the cache may be over its limit by what downloads in that time.
2. Add a push callback from the core. A faster decision (tens of milliseconds when JS is idle). New native code on both platforms.

## Chosen route
Route 1, the existing poll, chosen by the PO. The timeout default is a number of seconds, set after the first probe of A4 measures a round trip on both simulators. Route 2 (a push callback) stays out of this pitch.

## Constraints Discovered
- Eviction is not latency-critical: nothing waits on it, so a delay of a second does not slow playback. This is why route 1 is acceptable.
- A request that times out must be visible: the fallback sends a log event (A9) saying the policy was not asked in time, so the developer can see when their policy was bypassed.
- The reply must carry the request id; a late reply is dropped and reported, never applied.
- Batched access notices (A4b) travel the same way as eviction requests.
- Round-trip latency while JS is busy stays unmeasured. The first task of A4 is a probe that measures it on both simulators, and the timeout default is set from that, not from this note.
