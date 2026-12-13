import { CacheVideoHttpProxy } from '../nativeProxy';
import { isCacheFileName, namesIn, parseJson } from './guards';
import { isReport } from './poll';

// - MARK: the cache index of the core
// A video is owned by the name of its main file (the playlist, or the MP4):
// `react-native-cache-video-<hash>.<ext>`. The bridge keeps the order of calls:
// one made before another reaches the core before it.

/** What the core's index decides by; the codes of `rncv_core_index_start`. */
export type RustIndexPolicy = 0 | 1 | 2; // free, count of videos, bytes

/** Something the index tells the app. `id` is unique: take each once. */
export interface RustIndexNotice {
  id: number;
  code: string;
  detail?: string;
}

export type RustIndexStart =
  | { started: true; notices: RustIndexNotice[] }
  | {
      started: false;
      /** `bad-limit`, `unwritable`, `bad-argument`, or `unavailable` when the
       * core cannot be asked. */
      reason: string;
    };

function isNotice(value: unknown): value is RustIndexNotice {
  return isReport({ kind: 'notice', ...(value as object) });
}

/** The name of a file in `cacheFolder`, from a path; `undefined` when the
 * path is not directly in it, or is not a cached file's name. */
export function cacheFileName(
  cacheFolder: string,
  path: string
): string | undefined {
  const name = path.startsWith(cacheFolder)
    ? path.slice(cacheFolder.length)
    : path;
  return isCacheFileName(name) ? name : undefined;
}

/** Opens the index of `cacheFolder`, which then decides what is kept there.
 * Never rejects: a core that cannot be asked, or refuses, is `started: false`
 * and no index runs. */
export async function startRustIndex(
  cacheFolder: string,
  policy: RustIndexPolicy,
  capacity: number
): Promise<RustIndexStart> {
  try {
    const answer = parseJson(
      await CacheVideoHttpProxy.rustIndexStart(
        cacheFolder,
        policy,
        capacity,
        true
      )
    );
    if (answer?.code === 0) {
      return {
        started: true,
        notices: Array.isArray(answer.notices)
          ? answer.notices.filter(isNotice)
          : [],
      };
    }
    return {
      started: false,
      reason: typeof answer?.error === 'string' ? answer.error : 'unavailable',
    };
  } catch (error) {
    return { started: false, reason: 'unavailable' };
  }
}

/** Closes the index; it writes itself once more. Nothing to do without one. */
export function stopRustIndex(): void {
  try {
    CacheVideoHttpProxy.rustIndexStop();
  } catch (error) {
    // a binary without the method never started one
  }
}

/** One file of a video, verified by JavaScript. */
export interface RustIndexFile {
  name: string;
  /** Above zero; the core counts the size on disk. */
  bytes: number;
  /** For a part of a resource: the length of the whole of it. */
  total?: number;
}

/** Lists verified files under `owner`. Resolves with how many the core
 * indexed; `-1` when it cannot be asked. Never rejects. */
export async function registerInRustIndex(
  owner: string,
  files: RustIndexFile[]
): Promise<number> {
  const lines = files
    .filter(
      (file) =>
        isCacheFileName(file.name) &&
        Number.isSafeInteger(file.bytes) &&
        file.bytes > 0
    )
    .map((file) => `${file.bytes}\t${file.total ?? ''}\t${file.name}\n`)
    .join('');
  if (!lines || !isCacheFileName(owner)) {
    return 0;
  }
  try {
    const count: unknown = await CacheVideoHttpProxy.rustIndexRegister(
      owner,
      lines
    );
    return typeof count === 'number' ? count : -1;
  } catch (error) {
    return -1;
  }
}

/** Marks a video as in use (`true`) or ends one mark (`false`). */
export function holdInRustIndex(owner: string, inUse: boolean): void {
  if (!isCacheFileName(owner)) {
    return;
  }
  try {
    if (inUse) {
      CacheVideoHttpProxy.rustIndexMark(owner);
    } else {
      CacheVideoHttpProxy.rustIndexRelease(owner);
    }
  } catch (error) {
    // a binary without the method has no index
  }
}

async function namesOrUndefined(
  call: () => Promise<string>
): Promise<string[] | undefined> {
  try {
    const answer = parseJson(await call());
    return Array.isArray(answer) ? namesIn(answer) : undefined;
  } catch (error) {
    return undefined;
  }
}

/** Takes a video out of the index; the core deletes its files. Resolves with
 * their names, or `undefined` when the core cannot do it (no index runs). */
export function removeFromRustIndex(
  owner: string
): Promise<string[] | undefined> {
  return namesOrUndefined(() => CacheVideoHttpProxy.rustIndexRemove(owner));
}

/** As `removeFromRustIndex`, for every video. */
export function clearRustIndex(): Promise<string[] | undefined> {
  return namesOrUndefined(() => CacheVideoHttpProxy.rustIndexClear());
}

/** Changes the limit of the running index: a count of videos, or bytes, as it
 * started with. `true` when the core took it. */
export async function setRustIndexLimit(capacity: number): Promise<boolean> {
  try {
    return (await CacheVideoHttpProxy.rustIndexSetLimit(capacity)) === 0;
  } catch (error) {
    return false;
  }
}
