import { DeviceEventEmitter } from 'react-native';
import {
  MAX_START_RETRIES,
  SERVER_START_FAILED_EVENT,
} from '../Utils/constants';
import { portGenerate } from '../Utils/util';
import {
  coreError,
  rustCoreCanServe,
  saveRustCoreTotals,
  startRustCore,
  stopRustCore,
  stopRustIndex,
} from '../Libs/rustCore';
import { failCore, pushAppState, startCoreSession } from './coreSession';
import { chooseOwner } from './indexOwner';
import { prefetchOnServerStart } from './preCacheDelegate';
import { loadCacheFromStorage, saveCacheToStorage } from './registry';
import { addRequestHandlers } from './requestHandlers';
import { syncRustCore, unwatchRustCore, watchRustCore } from './rustSync';
import { cacheFolder, setServerState, type ManagerState } from './state';

export function stopServer(s: ManagerState) {
  if (!s.usingRustCore) {
    s.bridgeServer?.stop();
    return;
  }
  try {
    stopRustCore();
  } catch (_error) {
    // a binary without the method never started it either
  }
}

/**
 * Start the bridge server and reflect the NATIVE truth in serverState:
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
  setServerState(s, { status: 'starting', port: null });
  const core = s.engine === 'core';
  const useRustCore =
    core || (s.engine === undefined && s.rustPlayback && rustCoreCanServe());
  if (core && s.configFailure) {
    throw failCore(s, s.configFailure);
  }
  // one server at a time: the choice may differ from the last enable
  if (useRustCore !== s.usingRustCore) {
    stopServer(s);
    s.usingRustCore = useRustCore;
  }
  // Once per manager: the bridge server keeps its callbacks across stop, so
  // registering on every enable would handle each request once more per
  // foreground.
  if (!useRustCore && !s.handlersRegistered) {
    s.handlersRegistered = true;
    addRequestHandlers(s);
  }
  // Who decides what the folder keeps, for this start: the core's index, or
  // the JavaScript registry.
  let indexed = chooseOwner(s, cycle, useRustCore);
  if (typeof indexed !== 'boolean') {
    const chosen = await indexed;
    if (chosen === undefined) {
      return;
    }
    indexed = chosen;
  }
  // A missing cache-registry file must not kill server start (read side
  // degrades to an empty registry). The index loads nothing of it.
  const loading = indexed
    ? Promise.resolve()
    : loadCacheFromStorage(s).catch(() => {});
  if (core && !indexed) {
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
  if (useRustCore && !indexed) {
    // The core needs the index's totals before it serves a kept part.
    await loading;
    if (cycle !== s.enableCycle) {
      return;
    }
    saveRustCoreTotals(cacheFolder(s), s.segmentTotalLengths);
  }

  const attemptedPorts: number[] = [];
  let attemptPort = port;
  let lastError: unknown;
  let started: { port: number; secret?: string } | undefined;

  for (let attempt = 1; attempt <= MAX_START_RETRIES; attempt++) {
    attemptedPorts.push(attemptPort);
    try {
      const server: { port: number; secret?: string } = useRustCore
        ? await startRustCore(attemptPort, cacheFolder(s))
        : { port: await s.bridgeServer.listen(attemptPort) };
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
      stopServer(s);
      if (attempt < MAX_START_RETRIES) {
        // fresh random port (49152-65535), distinct from every failed one
        do {
          attemptPort = portGenerate();
        } while (attemptedPorts.includes(attemptPort));
      }
    }
  }

  if (started) {
    if (core) {
      // The core forgets its prefetch settings at each serve: send them all.
      try {
        await startCoreSession(s);
      } catch (error) {
        if (cycle !== s.enableCycle) {
          return;
        }
        stopServer(s);
        throw failCore(s, error);
      }
      if (cycle !== s.enableCycle) {
        return;
      }
      // before 'ready': a call made by its listeners comes after these
      prefetchOnServerStart(s);
    }
    // before 'ready': its listeners ask for the address at once
    s.proxySecret = started.secret;
    setServerState(s, { status: 'ready', port: started.port });
    if (useRustCore) {
      watchRustCore(s, cycle);
    }
    if (core) {
      // a change made before the core ran, and the state the new serve has
      pushAppState(s).catch(() => {});
    }
    return;
  }

  if (core) {
    throw failCore(s, lastError);
  }
  setServerState(s, { status: 'failed', port: null });
  DeviceEventEmitter.emit(SERVER_START_FAILED_EVENT, {
    reason: lastError instanceof Error ? lastError.message : `${lastError}`,
    attempts: MAX_START_RETRIES,
  });
  throw lastError;
}

/**
 * Stop the bridge server. `cause: 'backgrounded'` is passed by the
 * provider's app-backgrounded branch so the next reverseProxyURL fallback
 * can name APP_BACKGROUNDED; any other stop resets that marker.
 */
export function disableBridgeServer(s: ManagerState, cause?: 'backgrounded') {
  // invalidate any in-flight start: its late result must be ignored (RH4)
  s.enableCycle++;
  s.stoppedByBackground = cause === 'backgrounded';
  setServerState(s, { status: 'idle', port: null });
  stopServer(s);
  //
  s.preCache?.cancelCachingList();
  s.sessionTask?.cancelAllTask();
  //
  saveCacheToStorage(s);
  unwatchRustCore(s);
  // The index writes itself once more. Until the next start the folder has
  // no owner that can be asked: a call that needs it says so.
  if (s.indexRunning) {
    s.indexRunning = false;
    stopRustIndex();
  }
  // What the core wrote last is listed and saved too. With no index here the
  // reports stay in the core for the next manager.
  if (s.usingRustCore && s.memoryCache) {
    syncRustCore(s)
      .then(() => saveCacheToStorage(s))
      .catch(() => {});
  }
}
