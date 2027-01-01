import { DeviceEventEmitter } from 'react-native';
import {
  cacheDirectory,
  newCorePrefetch,
  type CoreError,
  type CorePrefetch,
  type ParsedCoreConfig,
} from '../Libs/rustCore';
import type { CoreConfig } from '../types/type';
import { HLS_CACHING_RESTART } from '../Utils/constants';
import { publishServerState, type ServerState } from './readiness';

/**
 * The one mutable record every collaborator of the cache manager works on.
 * The facade creates it, owns it and hands it to each function that needs it:
 * no collaborator keeps module-level state of its own.
 */
export interface ManagerState {
  // S1: single server-lifecycle truth, driven ONLY by the settled native
  // start/stop result (UC-StartCacheServer INV-01).
  serverState: ServerState;
  // Enable-cycle token: results settling for a superseded cycle are ignored
  // (RH4 churn guard — UC-StartCacheServer INV-04).
  enableCycle: number;
  // True iff the last disable was the app-backgrounded stop (provider's
  // !isForeground branch) — lets reverseProxyURL name APP_BACKGROUNDED
  // instead of the generic not-started cause (UC-ResolvePlaybackUrl step 3).
  stoppedByBackground: boolean;
  // The owner stopped the server for good: nothing waits for it.
  released?: boolean;
  // What the proxy address must carry for the server that is ready: the Rust
  // core's secret of this start.
  proxySecret?: string;
  rustPollTimer?: ReturnType<typeof setTimeout>;
  // Orders polls and clears: a status a poll sent before a clear brings back is
  // out of date.
  rustSequence: number;
  rustClearedAt: number;
  // The index is open: from its start until the server is disabled.
  indexRunning: boolean;
  /** What the running index counts by: its limit is only set in that unit. */
  indexPolicy?: number;
  modeSequence: number;
  /** The window and the pre-cache addresses, for the core. */
  corePrefetch: CorePrefetch;
  // What the last accepted configure gave; undefined while none was.
  coreConfig?: ParsedCoreConfig;
  // What gave `coreConfig`, as it was written: a `configure` merges over it.
  rawConfig?: CoreConfig;
  // It named options itself, and did not only take another manager's.
  ownConfig?: boolean;
  // The configure that has not settled yet: a start waits for it.
  configuring?: Promise<void>;
  configuresPending: number;
  // Eviction requests the policy was already given, and the lost-events total
  // already told to onLog.
  handledRequests: number[];
  logLost: number;
  coreIndexFailure?: string;
  // The app's last state, and what the core was last told: the core forgets it
  // at each serve, and a change before the core runs is sent once it does.
  appInBackground: boolean;
  appStateSent?: boolean;
  appStatePushing: boolean;
  // Why the last configure could not load the core: a start fails with it.
  configFailure?: CoreError;
  // PROVIDER_MISSING was said: the default manager says it once.
  providerMissingWarned?: boolean;
}

export function createState(): ManagerState {
  return {
    serverState: { status: 'idle', port: null },
    enableCycle: 0,
    stoppedByBackground: false,
    rustSequence: 0,
    rustClearedAt: 0,
    indexRunning: false,
    modeSequence: 0,
    handledRequests: [],
    logLost: 0,
    appInBackground: false,
    appStatePushing: false,
    configuresPending: 0,
    corePrefetch: newCorePrefetch(),
  };
}

/** The core's caching server answers: the calls that live in it can be made. */
export function coreServes(s: ManagerState): boolean {
  return s.serverState.status === 'ready';
}

export function coreMissing(s: ManagerState): boolean {
  return (
    (s.configFailure?.code ?? s.serverState.error?.code) === 'CORE_MISSING'
  );
}

/** The absolute cache directory. */
export function cacheFolder(): string {
  return cacheDirectory();
}

// Single S1 write path: keeps the instance state, the module-level
// readiness store and the legacy DeviceEventEmitter channel in agreement
// (UC-ObserveReadiness INV-02/INV-03). The legacy RNCV_HLS_CACHING_RESTART
// event fires when (and only when) the native start CONFIRMED a bind —
// never from a timer, never on failure.
export function setServerState(s: ManagerState, next: ServerState) {
  s.serverState = next;
  publishServerState(next);
  if (next.status === 'ready') {
    DeviceEventEmitter.emit(HLS_CACHING_RESTART, next.port);
  }
}
