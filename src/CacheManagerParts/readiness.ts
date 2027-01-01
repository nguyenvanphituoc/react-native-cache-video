import { forgetFiles } from './knownFiles';
import { clearDeliveredNotices } from './notices';
import { resetServing } from './serverShare';

// UC-StartCacheServer S1 — the single server-lifecycle truth. `port` is
// non-null iff status === 'ready' (native start confirmed the bind).
export type ServerStatus = 'idle' | 'starting' | 'ready' | 'failed';
export interface ServerState {
  status: ServerStatus;
  port: number | null;
  /** Only with the Rust core as the engine, and only when it failed: why. */
  error?: { code: string; message: string };
}

// - MARK: Readiness API (UC-ObserveReadiness, issue #6)
// Module-level mirror of S1 — one server per app, so the last transition of
// the active CacheManager is THE readiness truth (INV-02). Query it any time
// with getServerState(); subscribe with subscribeServerState(cb), which
// delivers the current snapshot immediately so late subscribers never miss
// the ready transition (INV-01).
type ServerStateSubscriber = (state: ServerState) => void;

let currentServerState: ServerState = { status: 'idle', port: null };
const serverStateSubscribers = new Set<ServerStateSubscriber>();

export function publishServerState(state: ServerState) {
  currentServerState = state;
  for (const subscriber of Array.from(serverStateSubscribers)) {
    subscriber(state);
  }
}

/** Current server-lifecycle snapshot, synchronously (UC-ObserveReadiness). */
export function getServerState(): ServerState {
  return currentServerState;
}

/**
 * Subscribe to server-lifecycle transitions. `cb` is invoked IMMEDIATELY with
 * the current snapshot (late-subscriber safety, issue #6), then on every
 * subsequent transition. Returns an unsubscribe function.
 */
export function subscribeServerState(cb: ServerStateSubscriber): () => void {
  if (typeof cb !== 'function') {
    // TS-ERR-INVALID_SUBSCRIBER: reject synchronously, register nothing
    throw new TypeError(
      'subscribeServerState: callback must be a function, got ' + typeof cb
    );
  }
  serverStateSubscribers.add(cb);
  cb(currentServerState);
  return () => {
    serverStateSubscribers.delete(cb);
  };
}

// Test-only: restore the module-level readiness store to its pristine state.
// Deliberately NOT re-exported from src/index.tsx (not public surface).
export function __resetServerStateForTests(): void {
  clearDeliveredNotices();
  forgetFiles();
  resetServing();
  serverStateSubscribers.clear();
  currentServerState = { status: 'idle', port: null };
}
// END: Readiness API
