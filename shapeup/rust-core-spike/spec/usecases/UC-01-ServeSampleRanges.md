---
type: usecase
feature: rust-core-spike
id: UC-01-ServeSampleRanges
actor: System
status: accepted
---

# Use Case: the Rust core serves the prepared sample

## Summary
The Rust core answers a player's requests for the sample, with byte ranges, and makes one HTTPS
request with the platform certificate verifier.

## Input
A folder to serve, a folder for the request log, a certificate address. See
[[contracts/rust-core.contract]].

## Steps
1. Bind `127.0.0.1` on a free port.
2. For each request, answer per the contract's table and log one line.
3. Make the certificate request and return its result as text.

## Output
The port, and the certificate result.

## Invariants
- [INV-01] The server listens on `127.0.0.1` only.
- [INV-02] No byte outside the served folder is ever sent.

## Error Cases
| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `NOT_FOUND` | unknown file or a path leaving the folder | 404 | nothing read |
| `RANGE_NOT_SATISFIABLE` | start at or past the end, or empty suffix | 416 | `Content-Range: bytes */size` |
| `METHOD_NOT_ALLOWED` | not `GET` or `HEAD` | 405 | |

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | test | run the crate tests that read the listener address | address is `127.0.0.1` | D1: INV-01 |
| TS-INV-02 | test | request `/../`, `/%2e%2e/` and an absolute path to a file outside | 404, no outside bytes | D1: INV-02 |
| TS-ERR-NOT_FOUND | test | request a missing file | 404 | D2 |
| TS-ERR-RANGE_NOT_SATISFIABLE | test | `bytes=<size>-` and `bytes=-0` | 416 with `bytes */size` | D2 |
| TS-ERR-METHOD_NOT_ALLOWED | test | `POST` a file | 405 | D2 |
| TS-REQ-range-boundary | test | `a-b`, `a-`, `-n`, `n` over size, `b` over size, malformed | per the contract table, bytes equal to the file | D3 |
| TS-NOGO-01 | test | request the sample playlist | bytes are identical to the file: no rewriting (pitch no-go) | D4 |
| TS-NOGO-02 | test | request a path that names a remote address | 404: nothing is fetched from an origin (pitch no-go) | D4 |
