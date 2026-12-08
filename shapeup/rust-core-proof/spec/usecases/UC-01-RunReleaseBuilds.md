---
type: usecase
feature: rust-core-proof
id: UC-01-RunReleaseBuilds
actor: Admin
depends_on: ["[[domain-model]]", "[[ux-behavior]]"]
status: draft
---

# Use Case: RunReleaseBuilds

## Summary
The maintainer builds both host apps in Release, runs each on iOS and Android, and records what was seen.

## Preconditions
- Xcode with an iOS simulator, an Android emulator image and Java 17 are installed.

## Input

```typescript
interface RunReleaseBuildsInput {
  cell: 'cli-ios' | 'cli-android' | 'expo-ios' | 'expo-android';
}
```

## Steps

```
1. Build the cell's app in Release (the Expo app after a fresh prebuild)
2. Install and launch it on the simulator or emulator
3. Observe for at least 30 seconds: process alive, two screenshots, device log
4. Exit 0 only when every mechanical channel holds
5. Look at the screenshots and write the cell's line in the release report
```

## Output

```typescript
interface RunReleaseBuildsOutput {
  verdict: 'pass' | 'not accepted';
  evidence: string[];
}
```

## System Flow

```
[Terminal: scripts/acceptance/release-cells.sh <cell>]
  → [Gradle or xcodebuild, Release]
    → [adb or simctl: install, launch, observe]
      → [artifacts/acceptance/ evidence, release report line]
```

## Invariants
- [INV-01] The Release build of `example/` on Android permits cleartext traffic to `127.0.0.1` and `localhost` only, never to all hosts.
- [INV-02] A cell that was not run or did not pass never reads `pass` in the report.

## Error Cases

| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `BUILD_FAILED` | the Release build fails | — | script exits non-zero naming the cell |
| `APP_NOT_ALIVE` | the process is gone or crashed within 30 seconds | — | script exits non-zero |
| `LOOPBACK_BLOCKED` | the log shows a blocked or refused request to `127.0.0.1` | — | script exits non-zero |

## Test Surface

| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | test | read the Android Release network security configuration of `example/` | only `127.0.0.1` and `localhost` permit cleartext; no `usesCleartextTraffic` for all hosts in Release | D1: INV-01 |
| TS-INV-02 | process | compare the report's `pass` lines with the evidence of the run | every `pass` has evidence; anything else reads `not accepted` | D1: INV-02 |
| TS-ERR-BUILD_FAILED | process | run `release-cells.sh` for each cell | exit 0 for each of the four cells | D2 |
| TS-ERR-APP_NOT_ALIVE | process | same run, process check after 30 seconds | the app is running, no crash in the log | D2 |
| TS-ERR-LOOPBACK_BLOCKED | process | same run, log check; open the screenshots | no blocked loopback request; video frames visible | D2 |
| TS-REQ-cell-type | process | run `release-cells.sh nonsense` | non-zero exit with a usage line, nothing built | D3 |
