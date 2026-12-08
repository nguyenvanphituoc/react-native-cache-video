---
type: contract
feature: rust-core-spike
status: accepted
---

# Contract — the Rust core

Spike only. Nothing here is a public API of the published library; the branch is never merged.

## Native method (TypeScript specification)

`rustSpikeStart(certificateUrl: string): Promise<{ port: number; certificate: string }>`

| Field | Type | Meaning |
|---|---|---|
| `certificateUrl` | string, required, `https://` | the one test request made with the platform certificate verifier |
| `port` | number | the port the Rust server listens on, on `127.0.0.1` only |
| `certificate` | string | `ok <HTTP status line>` when the chain was accepted, else `failed: <reason>` |

Rejections: `RUST_START_FAILED` (library not loaded, sample not found, or no port).
A failed certificate request does not reject: it is reported in `certificate`.

A second call returns the port of the server already running and makes the request again.

## Local HTTP server

Serves one folder, the prepared sample. `GET` and `HEAD` only. Every answer closes or keeps the
connection correctly for the platform player.

| Request | Answer |
|---|---|
| a file, no `Range` | 200, `Content-Length`, `Accept-Ranges: bytes`, whole file |
| `Range: bytes=a-b` | 206, `Content-Range: bytes a-b/size`, exactly those bytes; `b` past the end is clamped |
| `Range: bytes=a-` | 206 from `a` to the end |
| `Range: bytes=-n` | 206 with the last `n` bytes; `n` larger than the file gives the whole file |
| `a` at or past the end, or `n` = 0 | 416, `Content-Range: bytes */size` |
| a malformed or multi-part `Range` | 200, whole file |
| unknown file | 404 |
| a path leaving the folder (`..`, encoded or absolute) | 404, nothing read |
| another method | 405 |
| `GET /__mark?<text>` | 204; `<text>` is recorded in the request log |

Content types: `.m3u8` `application/vnd.apple.mpegurl`, `.ts` `video/mp2t`, `.mp4` `video/mp4`.

## Request log

The server appends one line per request to `rncv-requests.log` in a folder the platform code gives
it: method, path, `Range` value or `-`, status, bytes sent. No timings (they would be read as phone
numbers).

## Sample

`sample/index.m3u8` with relative segment addresses, its `.ts` segments, and `sample/video.mp4`.
Generated on the maintainer's machine with `ffmpeg` from a test pattern, at least 20 seconds long so
a seek is visible. Not committed.
