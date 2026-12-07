---
id: te-e1fd52a1
reader: task-executor
kind: guide
when: {}
status: probation
targets: attempt.ge2
---

In a React Native library, a change that runs Android Gradle unit tests (for example ./gradlew testDebugUnitTest) leaves generated HTML/JS test reports under android/build/. The library's yarn lint then lints that generated JavaScript and fails, which reverts a T0 attempt that is otherwise green. When a scope adds or runs Android JVM tests, make sure android/build/ is in the ESLint ignore list (eslintIgnore in package.json or the ESLint ignore file) in the same attempt, and run yarn lint after the Gradle tests, not before.
