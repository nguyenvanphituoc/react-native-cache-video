---
scope_id: native-proxy
topology_type: ICEBERG
use_cases: [UC-01-StartLocalOnly, UC-02-NativeRequestIntake]
covers: [REQ-0, REQ-1, REQ-9, REQ-20, REQ-2, REQ-10, REQ-11, REQ-3, REQ-12, REQ-21, REQ-23]
depends_on: []
allowed_file_substrate:
  - android/src/main/java/com/cachevideo/**
  - android/src/test/**
  - android/build.gradle
  - ios/CacheVideoHttpProxy.mm
  - ios/CacheVideoHttpProxy.h
shared_substrate: []
affordance_manifest: []
e2e_verification_fixtures:
  - "ls android/src/test/java/com/cachevideo/httpServer/*Test.kt && cd example/android && ./gradlew :react-native-cache-video:testReleaseUnitTest"
  - "cd example/ios && xcodebuild -workspace CacheVideoExample.xcworkspace -scheme react-native-cache-video -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' build -quiet"
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Why this slice

The loopback bind (A1) and the request waiters (A2, native half) edit the same three native files
(`Server.kt`, `CacheVideoHttpProxyModule.kt`, `CacheVideoHttpProxy.mm`), so the breadboard's V1 and V2
cannot build apart; one scope owns them. The flow runs from the TurboModule `start`/`respond`/`stop`
calls the library makes down to each HTTP request's answer. ICEBERG: the complexity is native; the JavaScript
side of this flow is untouched here.

Fixtures: a JVM unit test of `Server` on loopback (new, under `android/src/test/`, JUnit fetched by
Gradle) and a simulator compile of the library pod. iOS runtime behaviour (stop answering blocks,
`BindToLocalhost`) has no automated runtime check; the second-device and Local Network prompt
checks (REQ-0, REQ-9) are manual only.

Publishing note: `package.json` `files` ships `android/`; the patch-release scope excludes
`android/src/test` from the package.
