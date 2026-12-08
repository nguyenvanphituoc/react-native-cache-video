---
schema_version: 1
feature: rust-core-spike
source: shapeup/rust-core-spike/shaping/shaping.md
---

# Requirements registry — rust-core-spike

Atomic clauses from the committed pitch `shapeup/rust-core-spike/shaping/shaping.md`. Ids are frozen.
A pitch clause `R<n>` keeps `REQ-<n>`. Split parts and go-criteria clauses start at 9, because the
numbers up to 8 are already used by `rust-core-proof`.

| REQ-id | clause (verbatim) | source | status | note |
|---|---|---|---|---|
| REQ-2 | A video held on the device plays and seeks on an iOS simulator | shaping.md R2 (split 1/3) | covered | |
| REQ-9 | A video held on the device plays and seeks on ... an Android emulator | shaping.md R2 (split 2/3) | covered | |
| REQ-10 | served by a Rust core started from the library | shaping.md R2 (split 3/3) | covered | |
| REQ-3 | The size the Rust core adds is recorded for each processor type. | shaping.md R3 | covered | |
| REQ-4 | Results for byte-range answers ... are recorded. | shaping.md R4 (split 1/3) | covered | |
| REQ-11 | Results for ... 16 KB memory pages ... are recorded. | shaping.md R4 (split 2/3) | covered | |
| REQ-12 | Results for ... certificate checking are recorded. | shaping.md R4 (split 3/3) | covered | |
| REQ-5 | A written provisional go/no-go names what still needs a real phone and which result would change the decision. | shaping.md R5 | covered | |
| REQ-13 | R2 passes on both platforms. | shaping.md Go criteria 1 | covered | a go criterion: the report applies it; a failed result is a "no-go", not a missing delivery |
| REQ-14 | The byte-range, 16 KB page and certificate checks all pass. | shaping.md Go criteria 2 | covered | a go criterion, as above |
| REQ-15 | Size added: the growth of the stripped Release app binary for each processor type, compared with the same app without the Rust core; at most 3 MB. | shaping.md Go criteria 3 | covered | a go criterion, as above |
