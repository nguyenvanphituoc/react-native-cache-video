import { DeviceEventEmitter } from 'react-native';
import type {
  MemoryCacheDelegate,
  MemoryCachePolicyInterface,
} from '../types/type';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { LFUPolicy } from '../Provider/MemoryCacheLFUPolicy';
import { LFUSizePolicy } from '../Provider/MemoryCacheLFUSizePolicy';
import {
  cacheFileName,
  cacheKeyOfFile,
  clearRustIndex,
  coreIndexPlan,
  holdInRustIndex,
  registerInRustIndex,
  removeFromRustIndex,
  rustCoreCanServe,
  setRustIndexLimit,
  startRustIndex,
  stopRustIndex,
  type RustIndexPolicy,
} from '../Libs/rustCore';
import { bumpGeneration } from '../Libs/pinGenerationGuard';
import {
  CACHE_INDEX_NOTICE_EVENT,
  deliverNotice,
  indexUnavailable,
} from './notices';
import { openRegistry } from './registry';
import { cacheFolder, fileNameOf, type ManagerState } from './state';

// - MARK: Who owns the cache folder
// In each start exactly one owner decides what the folder keeps: the Rust
// core's index, or the JavaScript registry. The core's index is chosen only
// with `rustPlayback` on, no `urlKeyExtractor`, a built-in policy and no custom
// delegate; it is chosen in one place, `chooseOwner`.
export interface IndexPlan {
  policy: RustIndexPolicy;
  capacity: number;
}

const numberOr = (value: unknown, otherwise: number): number =>
  typeof value === 'number' ? value : otherwise;

/** The index policy a built-in policy stands for, read from the instance. A
 * subclass, or any other object, is a custom policy: `undefined`. */
export function indexPlanOf(policy: unknown): IndexPlan | undefined {
  const proto =
    policy !== null && typeof policy === 'object'
      ? Object.getPrototypeOf(policy)
      : undefined;
  if (proto === FreePolicy.prototype) {
    return { policy: 0, capacity: 1 };
  }
  const fields = policy as { capacity?: unknown; capacityBytes?: unknown };
  if (proto === LFUPolicy.prototype) {
    return { policy: 1, capacity: numberOr(fields.capacity, NaN) };
  }
  if (proto === LFUSizePolicy.prototype) {
    return { policy: 2, capacity: numberOr(fields.capacityBytes, NaN) };
  }
  return undefined;
}

export function indexPlan(s: ManagerState): IndexPlan | undefined {
  if (s.engine === 'core' && s.coreConfig) {
    return coreIndexPlan(s.coreConfig.cache);
  }
  if (s.engine === 'legacy') {
    return undefined;
  }
  if (!s.rustPlayback || !rustCoreCanServe() || s.customDelegate) {
    return undefined;
  }
  return indexPlanOf(s.policy);
}

// - MARK: MemoryCache section
export function enableMemoryCache(
  s: ManagerState,
  cachePolicy: MemoryCachePolicyInterface
) {
  s.policy = cachePolicy;
  if (s.indexRunning) {
    // The index owns the folder: a new capacity of the same kind applies at
    // once; another kind of policy applies at the next start.
    const plan = indexPlan(s);
    if (plan && plan.policy !== 0 && plan.policy === s.indexKind) {
      setRustIndexLimit(plan.capacity);
    }
    return;
  }
  // With the index to own the folder at the start, no registry is made:
  // building it would load the old file.
  if (!s.memoryCache && !indexPlan(s)) {
    openRegistry(s, cachePolicy, true);
  }
}

export function setMemoryCacheDelegate(
  s: ManagerState,
  delegate?: MemoryCacheDelegate<any>
) {
  // A delegate of the app's own keeps the folder with the JavaScript
  // registry: it is told of every eviction, which the core's index cannot do.
  s.customDelegate = delegate !== undefined && delegate !== s.delegate;
  if (s.customDelegate && s.policy && !s.memoryCache && !s.indexRunning) {
    openRegistry(s, s.policy, true);
  }
  s.memoryCache?.delegate && (s.memoryCache.delegate = delegate);
}

// - MARK: The core's index owns the folder
// Every call below goes to the core; JavaScript deletes nothing itself, and a
// core that cannot be asked changes nothing and says so with a stable code.
export async function clearIndexed(s: ManagerState): Promise<void> {
  // a poll sent before this is out of date about every video
  s.rustRemovedAt.set('', ++s.rustSequence);
  s.sessionTask?.cancelAllTask();
  const names = await clearRustIndex();
  if (!names) {
    throw indexUnavailable();
  }
  s.segmentTotalLengths.clear();
}

export async function removeIndexed(
  s: ManagerState,
  url: string,
  key: string
): Promise<void> {
  // the same order as ever: a download running for this video is dropped
  // before its files are
  bumpGeneration(key);
  s.sessionTask?.cancelTask(url);
  const owner = indexOwnerOf(s, url);
  s.rustRemovedAt.set(cacheKeyOfFile(owner), ++s.rustSequence);
  const names = await removeFromRustIndex(owner);
  if (!names) {
    throw indexUnavailable();
  }
  names.forEach((name) => s.segmentTotalLengths.delete(cacheFolder(s) + name));
}

/** The owner of a video in the index: the name of its main file. */
export function indexOwnerOf(s: ManagerState, url: string): string {
  return fileNameOf(
    CacheKeyPolicy.filePathFor(url, cacheFolder(s), KEY_PREFIX)
  );
}

/**
 * Lists a file JavaScript verified under the video of `ownerUrl`. A call
 * with no index running does nothing: the file stays on the disk and is
 * adopted by name at the next start. Not for the JavaScript registry.
 */
export async function registerIndexedFile(
  s: ManagerState,
  ownerUrl: string,
  path: string,
  bytes?: number
): Promise<void> {
  const name = cacheFileName(cacheFolder(s), path);
  if (!s.indexMode || !name) {
    return;
  }
  let size = bytes;
  if (size === undefined || !(size > 0)) {
    try {
      size = Number((await s.storage.getStatistic(path))?.size);
    } catch (_error) {
      return;
    }
  }
  await registerInRustIndex(indexOwnerOf(s, ownerUrl), [{ name, bytes: size }]);
}

/** Marks the video of `url` in use (or ends one mark) while JavaScript
 * downloads for it, so the index does not evict it. */
export function holdIndexed(s: ManagerState, url: string, inUse: boolean) {
  if (s.indexMode) {
    holdInRustIndex(indexOwnerOf(s, url), inUse);
  }
}

function announceOwner(
  s: ManagerState,
  detail: 'core-index' | 'js-registry',
  reason?: string
) {
  DeviceEventEmitter.emit(CACHE_INDEX_NOTICE_EVENT, {
    id: `mode-${++s.modeSequence}`,
    code: 'index-mode',
    detail,
    reason,
  });
}

// The one place the owner of the cache folder is chosen, once per start:
// the core's index when `indexPlan` says so and the core opens it, else the
// JavaScript registry, and never both. `true` when the index owns the
// folder; `undefined` when a newer start or a stop has replaced this one.
// Answers at once unless the core's index is asked to start.
export function chooseOwner(
  s: ManagerState,
  cycle: number,
  useRustCore: boolean
): boolean | Promise<boolean | undefined> {
  const plan = useRustCore ? indexPlan(s) : undefined;
  if (!plan) {
    return keepRegistry(
      s,
      useRustCore ? 'no built-in policy' : 'rustPlayback is off'
    );
  }
  return startIndex(s, cycle, plan);
}

async function startIndex(
  s: ManagerState,
  cycle: number,
  plan: IndexPlan
): Promise<boolean | undefined> {
  const started = await startRustIndex(
    cacheFolder(s),
    plan.policy,
    plan.capacity
  );
  if (cycle !== s.enableCycle) {
    return undefined;
  }
  if (!started.started && s.engine === 'core') {
    // no fallback to the JavaScript registry: the caller reports it
    s.indexMode = false;
    s.indexRunning = false;
    s.coreIndexFailure = started.reason;
    return false;
  }
  if (!started.started) {
    console.warn(
      `react-native-cache-video: the Rust core's cache index did not start (${started.reason}); the JavaScript registry keeps this cache folder for this start.`
    );
    return keepRegistry(s, `the index did not start: ${started.reason}`);
  }
  s.indexMode = true;
  s.indexRunning = true;
  s.indexKind = plan.policy;
  // JavaScript's registry steps down without a save: the old file stays
  s.memoryCache?.delegate && (s.memoryCache.delegate = undefined);
  s.memoryCache = undefined;
  announceOwner(s, 'core-index');
  started.notices.forEach((notice) => deliverNotice(notice));
  return true;
}

// The JavaScript registry owns the folder for this start (loaded by it).
function keepRegistry(s: ManagerState, reason: string): false {
  if (s.indexRunning) {
    stopRustIndex();
  }
  s.indexMode = false;
  s.indexRunning = false;
  if (s.policy && !s.memoryCache) {
    openRegistry(s, s.policy, false);
  }
  announceOwner(s, 'js-registry', reason);
  return false;
}
