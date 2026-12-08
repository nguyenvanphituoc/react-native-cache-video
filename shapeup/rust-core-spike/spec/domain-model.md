---
type: domain-model
feature: rust-core-spike
---

# Domain model

One bounded context: the spike. No aggregate is persisted.

| Thing | Kind | Meaning |
|---|---|---|
| Rust core | module | a static or shared library: file server, certificate request, C and JNI entry points |
| Prepared sample | value | the folder of media the server reads |
| Range answer | value | the status, headers and byte span chosen for a request |
| Measurement | value | size growth and page alignment for one processor type |
| Verdict | value | provisional `go`, `no-go`, or `no decision`, with its reasons |

Interfaces: see [[contracts/rust-core.contract]].

Rules:
- The Rust server has its own port. The existing proxy of the library is not changed.
- A criterion that was not run is `not measured`, never `pass`.
