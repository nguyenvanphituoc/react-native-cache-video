// The host apps' screen for the Rust core as the only engine. It shows the
// server state and port, the live log (`onLog`), the index list (`dump`), the
// buttons Prefetch, Clear, Dump and Explain key, a switch that keeps the
// JavaScript thread busy, and a banner for a refused configuration
// (`CORE_MISSING`, `OPTION_REMOVED`, ...). The cache holds 2 videos and a
// policy function of the app picks the victims.
//
// This file is the same in `example/` and `example-expo/`: both apps pass the
// same `config`. It starts when the app is launched with `-RNCV_CORE_ONLY 1`
// (iOS) or opened with `rncv://core-only` (Android); see
// `scripts/acceptance/rust-only.sh`. Settings (iOS) or query parameters
// (Android):
//
//   step      main (default: plays, evicts, busy, back and forth) | verify
//             (after a kill: the cache is still there and plays again) |
//             roundtrip (an eviction request measured, nothing else)
//   removed   1: `delegate` is passed to `configure`, the banner shows
//             `OPTION_REMOVED`
//   busy      1: the JavaScript thread is kept busy from the start
//
// The run reports what it saw to the test origin of the development machine;
// run by hand, it is the screen of the same name.
import * as React from 'react';
import { MainScreen } from './coreOnly/MainScreen';
import { PerfScreen } from './coreOnly/PerfScreen';
import type { CoreOnlyRun } from './coreOnly/shared';

export { MAX_VIDEOS } from './coreOnly/shared';
export type { CoreOnlyRun } from './coreOnly/shared';
export { coreOnlyRequested } from './coreOnly/request';

export function CoreOnlyScreen({ run }: { run: CoreOnlyRun }) {
  if (run.step === 'perf') {
    return <PerfScreen run={run} />;
  }
  return <MainScreen run={run} />;
}
