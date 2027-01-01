import { CacheVideoHttpProxy } from '../nativeProxy';
import { isPlainObject, isSize, parseJson } from './guards';
import { coreError, fromNative, type CoreError } from './errors';
import { nativeAnswer, refusal } from './native';

const argument = (name: string, expected: string): CoreError =>
  coreError('INVALID_ARGUMENT', `${name}: expected ${expected}`, {
    field: name,
  });

export function requireText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value === '') {
    throw argument(name, 'a non-empty string');
  }
  return value;
}

// Every file the core stores starts with this; `dump` lists the file name and
// `remove` takes it, so `explainKey` answers with the same spelling.
const CORE_FILE_PREFIX = 'react-native-cache-video-';
export const ownerKeyOf = (key: string): string =>
  key.startsWith(CORE_FILE_PREFIX) ? key : CORE_FILE_PREFIX + key;

export interface CoreExplainedKey {
  key: string;
  /** The first rule that changed the key, or null. */
  rule: string | null;
  applied: { index: number; rule: string }[];
}

export async function explainKeyInCore(
  address: unknown
): Promise<CoreExplainedKey> {
  const text = requireText(address, 'address');
  const answer = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustExplainKey(text)
  );
  if (answer.code === -10) {
    throw argument('address', 'an address that has a cache key');
  }
  if (answer.code !== 0 || typeof answer.key !== 'string') {
    throw refusal(answer);
  }
  return {
    key: ownerKeyOf(answer.key),
    rule: typeof answer.rule === 'string' ? answer.rule : null,
    applied: Array.isArray(answer.applied)
      ? answer.applied.filter(
          (item): item is { index: number; rule: string } =>
            isPlainObject(item) &&
            isSize(item.index) &&
            typeof item.rule === 'string'
        )
      : [],
  };
}

export interface CoreDumpEntry {
  key: string;
  /** bytes */
  size: number;
  files: number;
  count: number;
  lastAccess: number;
  /** A file the previous version wrote that the index did not list. */
  loose: boolean;
}

export async function dumpCore(): Promise<CoreDumpEntry[]> {
  const answer = await nativeAnswer(() => CacheVideoHttpProxy.rustIndexDump());
  if (answer.code !== 0 || !Array.isArray(answer.entries)) {
    throw refusal(answer);
  }
  return answer.entries.filter(
    (entry): entry is CoreDumpEntry =>
      isPlainObject(entry) &&
      typeof entry.key === 'string' &&
      isSize(entry.size) &&
      isSize(entry.files) &&
      isSize(entry.count) &&
      isSize(entry.lastAccess) &&
      typeof entry.loose === 'boolean'
  );
}

/** The policy names the core's index status emits. */
export type CorePolicyName = 'free' | 'lfu' | 'lfu-size';
const CORE_POLICY_NAMES: readonly string[] = ['free', 'lfu', 'lfu-size'];

export interface CoreStatus {
  cache: {
    policy: CorePolicyName;
    capacity: number;
    entries: number;
    files: number;
    bytes: number;
  };
  prefetch: {
    queued: number;
    active: number;
    done: number;
    failed: number;
    paused: boolean;
  };
}

export async function statusOfCore(): Promise<CoreStatus> {
  let cacheText: string;
  try {
    cacheText = await CacheVideoHttpProxy.rustIndexStatus();
  } catch (error) {
    throw fromNative(error);
  }
  const cache = parseJson(cacheText);
  if (
    !isPlainObject(cache) ||
    typeof cache.policy !== 'string' ||
    !CORE_POLICY_NAMES.includes(cache.policy) ||
    !isSize(cache.capacity) ||
    !isSize(cache.entries) ||
    !isSize(cache.files) ||
    !isSize(cache.bytes)
  ) {
    throw coreError(
      'CORE_REFUSED',
      'the Rust core gave a status that is not understood'
    );
  }
  const fetched = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustPrefetchStatus()
  );
  if (
    fetched.code !== 0 ||
    !isSize(fetched.queued) ||
    !isSize(fetched.active) ||
    !isSize(fetched.done) ||
    !isSize(fetched.failed) ||
    typeof fetched.paused !== 'boolean'
  ) {
    throw refusal(fetched);
  }
  return {
    cache: {
      policy: cache.policy as CorePolicyName,
      capacity: cache.capacity,
      entries: cache.entries,
      files: cache.files,
      bytes: cache.bytes,
    },
    prefetch: {
      queued: fetched.queued,
      active: fetched.active,
      done: fetched.done,
      failed: fetched.failed,
      paused: fetched.paused,
    },
  };
}

/** Takes a video, named by its key as `dump` lists it, out of the index; the
 * core deletes its files. `false` for a key the index does not list. */
export async function removeKeyInCore(key: unknown): Promise<boolean> {
  const owner = requireText(key, 'key');
  let text: string;
  try {
    text = await CacheVideoHttpProxy.rustIndexRemove(owner);
  } catch (error) {
    throw fromNative(error);
  }
  const names = parseJson(text);
  if (!Array.isArray(names)) {
    throw coreError(
      'CORE_REFUSED',
      'the Rust core gave a list that is not understood'
    );
  }
  return names.length > 0;
}

/** Deletes every cached video; the number of files deleted. */
export async function clearInCore(): Promise<number> {
  let text: string;
  try {
    text = await CacheVideoHttpProxy.rustIndexClear();
  } catch (error) {
    throw fromNative(error);
  }
  const names = parseJson(text);
  if (!Array.isArray(names)) {
    throw coreError(
      'CORE_REFUSED',
      'the Rust core gave a list that is not understood'
    );
  }
  return names.length;
}

/** Starts the first videos of `addresses` (as many as the window); resolves with
 * how many the core took. An empty list does nothing. */
export async function prefetchInCore(addresses: unknown): Promise<number> {
  if (
    !Array.isArray(addresses) ||
    !addresses.every((address) => typeof address === 'string' && address !== '')
  ) {
    throw argument('addresses', 'a list of non-empty strings');
  }
  if (addresses.length === 0) {
    return 0;
  }
  const answer = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustPrefetch(JSON.stringify(addresses))
  );
  if (answer.code !== 0 || !isSize(answer.accepted)) {
    throw refusal(answer);
  }
  return answer.accepted;
}
