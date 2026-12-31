import { DeviceEventEmitter } from 'react-native';
import type { CoreConfig, MemoryCacheDelegate } from '../types/type';
import {
  MAX_START_RETRIES,
  SERVER_START_FAILED_EVENT,
} from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import {
  answerEviction,
  clearInCore,
  CORE_ERROR_EVENT,
  coreError,
  coreIndexPlan,
  dumpCore,
  explainKeyInCore,
  logWanted,
  parseCoreConfig,
  prefetchInCore,
  probeRustCore,
  removeKeyInCore,
  sendAppStateToCore,
  sendCoreConfig,
  setRustIndexLimit,
  statusOfCore,
  type CoreDumpEntry,
  type CoreError,
  type CoreExplainedKey,
  type CoreLogInput,
  type CoreStatus,
  type ParsedCoreConfig,
  type RustCorePoll,
} from '../Libs/rustCore';
import { setMemoryCacheDelegate } from './indexOwner';
import { setServerState, type ManagerState } from './state';

// - MARK: The core as the engine
/** The state and the event of a core that could not run; returns the error. */
export function failCore(s: ManagerState, cause: unknown): CoreError {
  const failure = cause as { code?: unknown; message?: unknown } | null;
  const error =
    typeof failure?.code === 'string'
      ? (cause as CoreError)
      : coreError(
          'CORE_INIT_FAILED',
          typeof failure?.message === 'string'
            ? failure.message
            : 'the Rust core did not start'
        );
  setServerState(s, {
    status: 'failed',
    port: null,
    error: { code: error.code, message: error.message },
  });
  DeviceEventEmitter.emit(CORE_ERROR_EVENT, {
    code: error.code,
    message: error.message,
  });
  DeviceEventEmitter.emit(SERVER_START_FAILED_EVENT, {
    reason: error.message,
    attempts: MAX_START_RETRIES,
  });
  return error;
}

export async function startCoreSession(s: ManagerState): Promise<void> {
  const config = s.coreConfig;
  if (!config) {
    return;
  }
  s.handledRequests = [];
  s.logLost = 0;
  s.appStateSent = undefined;
  if (config.clearOnStart) {
    await clearInCore();
  }
  await sendCoreConfig(config, { serving: true, indexing: true });
}

function warnLegacy(parsed: ParsedCoreConfig) {
  const message =
    'react-native-cache-video: legacyJsProxy is deprecated; the JavaScript proxy is removed in a later version. See docs/migration-rust-core.md.';
  console.warn(message);
  // the core's log is not running: the warning goes to onLog directly
  try {
    parsed.logging.onLog?.({
      ts: Date.now(),
      level: 'warn',
      event: 'legacy_js_proxy_deprecated',
      module: 'js',
      message,
    });
  } catch (_error) {
    // a handler's fault never stops the library
  }
}

/** What the app handed to `configure`, checked, with the engine it picks. */
export async function configure(
  s: ManagerState,
  config: CoreConfig
): Promise<void> {
  // Nothing is kept until every check has passed.
  const parsed = parseCoreConfig(config);
  const engine = parsed.legacyJsProxy ? 'legacy' : 'core';
  const status = s.serverState.status;
  if (
    s.engine !== undefined &&
    s.engine !== engine &&
    (status === 'starting' || status === 'ready')
  ) {
    throw coreError(
      'ENGINE_CONFLICT',
      `configure: the ${s.engine} engine is running; stop it before choosing the ${engine} engine`,
      { field: 'legacyJsProxy' }
    );
  }
  // from here, before the core is probed, the public calls are the core's
  s.coreExpected = engine === 'core';
  if (engine === 'legacy') {
    s.engine = 'legacy';
    s.configFailure = undefined;
    s.coreConfig = undefined;
    s.rustPlayback = false;
    warnLegacy(parsed);
    const { delegate, urlKeyExtractor } = parsed.legacyOptions;
    if (
      typeof delegate === 'object' &&
      delegate !== null &&
      typeof (delegate as MemoryCacheDelegate<any>).didEvictHandler ===
        'function'
    ) {
      setMemoryCacheDelegate(s, delegate as MemoryCacheDelegate<any>);
    }
    if (typeof urlKeyExtractor === 'function') {
      CacheKeyPolicy.setDefaultCacheKeyPolicy({
        ...CacheKeyPolicy.getDefaultCacheKeyPolicy(),
        urlKeyExtractor: urlKeyExtractor as (url: string) => string,
      });
    }
    return;
  }
  if (CacheKeyPolicy.getDefaultCacheKeyPolicy()?.urlKeyExtractor) {
    throw coreError(
      'OPTION_REMOVED',
      'urlKeyExtractor was removed: the Rust core cannot run it. See docs/migration-rust-core.md for the replacement, or set legacyJsProxy: true (deprecated) to keep the JavaScript proxy.',
      { field: 'urlKeyExtractor', migration: 'docs/migration-rust-core.md' }
    );
  }
  try {
    await probeRustCore();
  } catch (error) {
    const failure = error as CoreError;
    // The engine is chosen all the same: a start now fails with this error
    // and the JavaScript proxy does not take over.
    s.engine = 'core';
    s.coreConfig = undefined;
    s.configFailure = failure;
    DeviceEventEmitter.emit(CORE_ERROR_EVENT, {
      code: failure.code,
      message: failure.message,
    });
    throw error;
  }
  const serving = s.serverState.status === 'ready';
  // The core refuses a value the guards allowed: thrown with its field, and
  // the configuration in force stays the last good one.
  await sendCoreConfig(parsed, {
    serving,
    indexing: serving && s.indexRunning,
  });
  const before = s.coreConfig && coreIndexPlan(s.coreConfig.cache);
  s.configFailure = undefined;
  s.engine = 'core';
  s.coreConfig = parsed;
  s.rustPlayback = true;
  if (serving && s.indexRunning && before) {
    const plan = coreIndexPlan(parsed.cache);
    if (plan.policy !== 0 && plan.policy === before.policy) {
      await setRustIndexLimit(plan.capacity);
    }
  }
}

/**
 * The app went to the background or came back: the core is told, so
 * `prefetch.runInBackground` decides whether downloads pause. The last state
 * wins; one given before the core runs is sent when it does; a call the core
 * rejects is a log event and nothing else. `prefetch.runInBackground` has no
 * effect while the provider stops the server in the background.
 */
export function reportAppState(
  s: ManagerState,
  state: 'active' | 'background'
): void {
  s.appInBackground = state === 'background';
  pushAppState(s).catch(() => {});
}

export async function pushAppState(s: ManagerState): Promise<void> {
  if (s.appStatePushing) {
    return;
  }
  s.appStatePushing = true;
  try {
    while (
      s.engine === 'core' &&
      s.coreConfig &&
      s.serverState.status === 'ready' &&
      s.appStateSent !== s.appInBackground
    ) {
      const wanted = s.appInBackground;
      try {
        await sendAppStateToCore(wanted);
        s.appStateSent = wanted;
      } catch (error) {
        emitCoreLog(s, {
          level: 'warn',
          event: 'app_state_failed',
          background: wanted,
          message: (error as Error).message,
        });
        return;
      }
    }
  } finally {
    s.appStatePushing = false;
  }
}

function emitCoreLog(s: ManagerState, event: CoreLogInput) {
  const logging = s.coreConfig?.logging;
  if (!logging?.onLog || !logWanted(logging.level, event.level)) {
    return;
  }
  try {
    logging.onLog({ ts: Date.now(), module: 'js', ...event });
  } catch (_error) {
    // a handler's fault never stops the library
  }
}

// What the poll brought for the developer: log events, access batches and a
// request for the eviction policy. A handler that throws is a log event.
export async function handleCorePoll(
  s: ManagerState,
  poll: RustCorePoll
): Promise<void> {
  const config = s.coreConfig;
  if (!config) {
    return;
  }
  const { onLog } = config.logging;
  if (poll.log) {
    if (onLog) {
      poll.log.events.forEach((event) => {
        try {
          onLog(event);
        } catch (_error) {
          // a handler's fault never stops the library
        }
      });
    }
    if (poll.log.lost > s.logLost) {
      s.logLost = poll.log.lost;
      emitCoreLog(s, {
        level: 'warn',
        event: 'log_lost',
        lost: poll.log.lost,
      });
    }
  }
  if (poll.accessBatch?.length && config.cache.onAccessBatch) {
    try {
      config.cache.onAccessBatch(poll.accessBatch);
    } catch (error) {
      emitCoreLog(s, {
        level: 'warn',
        event: 'access_batch_handler_threw',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const request = poll.evictionRequest;
  if (
    request &&
    config.cache.chooseVictims &&
    !s.handledRequests.includes(request.id)
  ) {
    s.handledRequests = [...s.handledRequests.slice(-49), request.id];
    // Not awaited: a policy that is slow, or never answers, must not stop the
    // next poll. The core gives up on it after `evictionTimeoutMs`, and a
    // late answer is refused and logged as `eviction_reply_dropped`.
    answerEviction(request, config.cache.chooseVictims, (event) =>
      emitCoreLog(s, event)
    ).catch(() => {});
  }
}

function requireCore(s: ManagerState): void {
  if (s.engine !== 'core' || !s.coreConfig) {
    throw coreError(
      'NOT_CONFIGURED',
      'the Rust core is not configured: call configure() first'
    );
  }
}

/** The cache key of `url`, and the key rule that shaped it. */
export async function explainKey(
  s: ManagerState,
  url: string
): Promise<CoreExplainedKey> {
  requireCore(s);
  return explainKeyInCore(url);
}

/** Every cached video, the one used longest ago first. */
export async function dump(s: ManagerState): Promise<CoreDumpEntry[]> {
  requireCore(s);
  return dumpCore();
}

/** The totals of the cache and of the prefetch. */
export async function coreStatus(s: ManagerState): Promise<CoreStatus> {
  requireCore(s);
  return statusOfCore();
}

/** Deletes the video with `key`, as `dump` lists it: `false` when unknown. */
export async function remove(s: ManagerState, key: string): Promise<boolean> {
  requireCore(s);
  return removeKeyInCore(key);
}

/** Deletes every cached video; resolves with the number of files. */
export async function clear(s: ManagerState): Promise<number> {
  requireCore(s);
  return clearInCore();
}

/** Prefetches the first videos of `urls`; how many the core took. */
export async function prefetch(s: ManagerState, urls: string[]) {
  requireCore(s);
  // the window the core holds is this one now, not the hooks' one
  s.corePrefetch.sent = undefined;
  return prefetchInCore(urls);
}
