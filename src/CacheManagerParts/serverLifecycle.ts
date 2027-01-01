import { MAX_START_RETRIES } from '../Utils/constants';
import { portGenerate } from '../Utils/util';
import {
  coreError,
  startRustCore,
  stopRustCore,
  stopRustIndex,
} from '../Libs/rustCore';
import {
  configure,
  failCore,
  pushAppState,
  startCoreSession,
} from './coreSession';
import { resendConfig, joinConfig } from './configShare';
import { startIndex } from './indexOwner';
import { prefetchOnServerStart } from './preCacheDelegate';
import { publishServerState } from './readiness';
import { unwatchRustCore, watchRustCore } from './rustSync';
import {
  addServing,
  claimStart,
  removeServing,
  othersStarted,
  serverOwner,
  startUnderWay,
} from './serverShare';
import { cacheFolder, setServerState, type ManagerState } from './state';

export function stopServer() {
  try {
    stopRustCore();
  } catch (_error) {
    // a binary without the method never started it either
  }
}

// A start needs a configuration: the one on its way is waited for, and with
// none at all the defaults are used. Resolves with why there is still none.
async function configurationFailure(s: ManagerState): Promise<unknown> {
  await s.configuring;
  if (!s.coreConfig && !s.configFailure) {
    try {
      await configure(s, {});
    } catch (error) {
      return s.configFailure ?? error;
    }
  }
  return s.configFailure;
}

/**
 * Start the core's caching server and reflect the NATIVE truth in serverState:
 * 'ready' only after the native start promise resolved with a bound port,
 * retrying up to MAX_START_RETRIES total attempts on fresh random ports,
 * 'failed' (+ ServerStartFailed notification) after the last rejection
 * (UC-StartCacheServer steps 2-6).
 */
export async function enableBridgeServer(
  s: ManagerState,
  port: number
): Promise<void> {
  const cycle = ++s.enableCycle;
  s.stoppedByBackground = false;
  s.released = false;
  removeServing(s);
  // another manager's server is the app's: its state stays the one told
  if (serverOwner()) {
    s.serverState = { status: 'starting', port: null };
  } else {
    setServerState(s, { status: 'starting', port: null });
  }
  if (!s.coreConfig) {
    const failure = await configurationFailure(s);
    if (cycle !== s.enableCycle) {
      return;
    }
    if (!s.coreConfig) {
      throw failCore(s, failure);
    }
  }
  // not for nothing: a lone manager starts without a turn of the loop
  if (startUnderWay(s)) {
    await othersStarted(s);
    if (cycle !== s.enableCycle) {
      return;
    }
  }
  const owner = serverOwner();
  if (owner) {
    joinServer(s, owner);
    return;
  }
  const started = claimStart(s);
  try {
    await startServer(s, port, cycle);
  } finally {
    started();
  }
}

// The app has one native server: a further manager uses the one that runs.
function joinServer(s: ManagerState, owner: ManagerState) {
  joinConfig(s, owner);
  s.proxySecret = owner.proxySecret;
  s.indexRunning = owner.indexRunning;
  s.appStateSent = owner.appStateSent;
  addServing(s);
  resendConfig(s)
    .catch(() => {})
    .then(() => prefetchOnServerStart(s));
  s.serverState = { ...owner.serverState };
  publishServerState(s.serverState);
  pushAppState(s).catch(() => {});
}

async function startServer(s: ManagerState, port: number, cycle: number) {
  const indexed = await startIndex(s, cycle);
  if (indexed === undefined) {
    return;
  }
  if (!indexed) {
    throw failCore(
      s,
      coreError(
        'CORE_INIT_FAILED',
        `the Rust core's cache index did not start (${
          s.coreIndexFailure ?? 'unknown'
        })`
      )
    );
  }

  const attemptedPorts: number[] = [];
  let attemptPort = port;
  let lastError: unknown;
  let started: { port: number; secret: string } | undefined;

  for (let attempt = 1; attempt <= MAX_START_RETRIES; attempt++) {
    attemptedPorts.push(attemptPort);
    try {
      const server = await startRustCore(attemptPort, cacheFolder());
      if (cycle !== s.enableCycle) {
        // stale success of a cancelled cycle (disable already ran) — ignore
        return;
      }
      started = server;
      break;
    } catch (error) {
      if (cycle !== s.enableCycle) {
        // stale failure of a cancelled cycle — ignore, don't touch state
        return;
      }
      lastError = error;
      // stop any half-started native server before the next attempt
      stopServer();
      if (attempt < MAX_START_RETRIES) {
        // fresh random port (49152-65535), distinct from every failed one
        do {
          attemptPort = portGenerate();
        } while (attemptedPorts.includes(attemptPort));
      }
    }
  }

  if (!started) {
    throw failCore(s, lastError);
  }
  // The core forgets its prefetch settings at each serve: send them all.
  try {
    await startCoreSession(s);
  } catch (error) {
    if (cycle !== s.enableCycle) {
      return;
    }
    stopServer();
    throw failCore(s, error);
  }
  if (cycle !== s.enableCycle) {
    return;
  }
  // before 'ready': a call made by its listeners comes after these
  prefetchOnServerStart(s);
  // before 'ready': its listeners ask for the address at once
  s.proxySecret = started.secret;
  addServing(s);
  setServerState(s, { status: 'ready', port: started.port });
  watchRustCore(s, cycle);
  // a change made before the core ran, and the state the new serve has
  pushAppState(s).catch(() => {});
}

/**
 * Stop the caching server. `cause: 'backgrounded'` is passed by the
 * provider's app-backgrounded branch so the next reverseProxyURL fallback
 * can name APP_BACKGROUNDED; any other stop resets that marker.
 */
export function disableBridgeServer(s: ManagerState, cause?: 'backgrounded') {
  // invalidate any in-flight start: its late result must be ignored (RH4)
  s.enableCycle++;
  s.stoppedByBackground = cause === 'backgrounded';
  s.released = !s.stoppedByBackground;
  const owned = serverOwner() === s;
  removeServing(s);
  unwatchRustCore(s);
  const next = serverOwner();
  if (next) {
    // others use the server and the index: they stay, and one of them polls
    s.serverState = { status: 'idle', port: null };
    s.indexRunning = false;
    if (owned) {
      watchRustCore(next, next.enableCycle);
    }
    resendConfig(next).catch(() => {});
    publishServerState(next.serverState);
    return;
  }
  setServerState(s, { status: 'idle', port: null });
  // not the server another manager is just starting
  if (!startUnderWay(s)) {
    stopServer();
  }
  // The index writes itself once more. Until the next start the folder has
  // no owner that can be asked: a call that needs it says so.
  if (s.indexRunning) {
    s.indexRunning = false;
    stopRustIndex();
  }
}
