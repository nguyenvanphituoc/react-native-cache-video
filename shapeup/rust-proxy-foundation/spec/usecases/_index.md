---
type: usecase-index
feature: rust-proxy-foundation
status: ready
---

# Use cases

| ID | Use case | Part | Place | Requirements | Verifiable in an unattended run |
|---|---|---|---|---|---|
| [[UC-01-StartLocalOnly]] | Start the proxy on the phone only | A1 | P2, P4 | REQ-0, REQ-1, REQ-9, REQ-20 | partly: bind and options yes; second device and the iOS prompt no |
| [[UC-02-NativeRequestIntake]] | Native intake answers every request | A2 | P2 | REQ-2, REQ-10, REQ-11, REQ-3, REQ-12, REQ-21, REQ-23 | Android by JVM test; iOS by compile |
| [[UC-03-DispatchToHandler]] | Dispatch a forwarded request to a handler | A2 | P3 | REQ-3, REQ-12, REQ-22 | yes (jest) |
| [[UC-04-SafeCacheFileNames]] | Name cached files safely | A3 | P3 | REQ-4, REQ-13, REQ-14, REQ-24, REQ-25 | yes (jest) |
| [[UC-05-ReleasePatch]] | Prepare the patch release | A4 | P6 | REQ-5, REQ-14, REQ-15 | yes, except the publish itself |
| [[UC-06-RunTimingBaseline]] | Record the baseline | A5 | P1, P6 | REQ-6, REQ-16, REQ-17, REQ-26 | timing check and procedure yes; numbers need real phones |
| [[UC-07-PlayFromRustCore]] | Play the sample from a Rust core | A6 | P5 | REQ-7, REQ-18, REQ-27 | no: needs Rust toolchain and phones |
| [[UC-08-SpikeMeasurements]] | Measure the spike | A6 | P5 | REQ-19 | no |
| [[UC-09-GoNoGoReport]] | Write the go/no-go | A7 | P6 | REQ-8, REQ-19 | report skeleton yes; a decision needs spike data |
