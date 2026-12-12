---
id: te-70ecafc0
reader: task-executor
kind: guide
when: {}
status: probation
targets: round.ge2
---

Before writing a native mock or a type guard for a native answer, read what the native code really returns (the Rust or Kotlin emitter) and copy that shape. In rust-only-core the mock returned the index policy as a number while the core sent a name, so status() rejected on every device and every Jest test stayed green; the evaluator found it in round 1 and the run needed another round. A test that uses the mock's own shape cannot show this.
