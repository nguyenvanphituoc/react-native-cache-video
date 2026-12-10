---
id: te-e4c165ef
reader: task-executor
kind: guide
when: {}
status: probation
targets: round.ge2
---

Before returning a slice that adds or edits TypeScript, run the project's whole typecheck as well as the slice's tests: Jest does not report type errors. Fix errors in your own files and report any in files outside your slice. Twice a type error in a test file or a demo app turned the round check red after every slice score was green, once costing a whole round.
