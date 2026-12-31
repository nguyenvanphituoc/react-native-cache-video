---
id: te-0dce4c96
reader: task-executor
kind: guide
when: {}
status: probation
targets: eval.fail.tdd-surface
---

Before calling a case proven by a test command, find in that test the assertion for the case's given, each half of an 'or' included; where there is none, add one and see it fail with the behaviour taken out. A green command that never exercises the given proves nothing. In rust-proxy-mvc-3tier round 1, three cases (zero readers, a refused argument, an https to http downgrade) passed their commands and failed the evaluation, which was part of why a second round was needed.
