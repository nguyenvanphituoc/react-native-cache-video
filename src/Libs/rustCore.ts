// The Rust core behind the `rustPlayback` option: when it serves, the calls
// that start and stop it, and what it exchanges with the cache index. Every
// value from the native side is checked here.
import { CacheVideoHttpProxy } from './httpProxy';
import {
  DEFAULT_DENYLIST_PARAMS,
  getDefaultCacheKeyPolicy,
} from '../Utils/cacheKeyPolicy';
import { KEY_PREFIX } from '../Utils/constants';

/** The core cannot run a consumer's `urlKeyExtractor`, so JavaScript serves
 * an app that has one. */
export function rustCoreCanServe(): boolean {
  return !getDefaultCacheKeyPolicy()?.urlKeyExtractor;
}

// 128 bits as hex, what the core makes.
const isSecret = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

/** Resolves with the bound port and the secret every request to it must
 * carry; rejects when the core cannot start or gives no secret. */
export async function startRustCore(
  port: number,
  cacheFolder: string
): Promise<{ port: number; secret: string }> {
  const denylist =
    getDefaultCacheKeyPolicy()?.denylistParams ?? DEFAULT_DENYLIST_PARAMS;
  // inside an async function: a binary without the method rejects too
  const bound = await CacheVideoHttpProxy.rustServe(
    port,
    cacheFolder,
    denylist.map((name) => `${name}\n`).join('')
  );
  const secret: unknown = await CacheVideoHttpProxy.rustSecret();
  if (!isSecret(secret)) {
    // the value is not quoted: it must not reach a log
    throw new Error('the Rust core gave no secret');
  }
  return { port: bound, secret };
}

export function stopRustCore(): void {
  CacheVideoHttpProxy.rustStop();
}

/** Something the core did. `file` and `owner` are file names in the cache
 * folder; `owner` is the playlist file of the video the file belongs to. */
export type RustCoreReport =
  | {
      kind: 'playlist';
      file: string;
      status: 'MISS' | 'STALE-FALLBACK';
      /** Present when the file is there to be listed. */
      bytes?: number;
    }
  | {
      kind: 'file';
      owner: string;
      file: string;
      bytes: number;
      /** For a part of a resource: the length of the whole of it. */
      total?: number;
    }
  // The index evicted a video: its playlist or main file, and every file it
  // deleted. Only while the core's index runs.
  | { kind: 'evicted'; owner: string; files: string[]; bytes: number }
  // Something the index has to tell, once per `id`.
  | { kind: 'notice'; id: number; code: string; detail?: string };

export interface RustCorePoll {
  /** 0 when the core no longer serves. */
  port: number;
  /** Playlist files of the videos something is being fetched for. */
  busy: string[];
  reports: RustCoreReport[];
}

// A name the core may give: of the cache folder, never a path out of it.
function isCacheFileName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.startsWith(`${KEY_PREFIX}-`) &&
    !/[/\\]/.test(name)
  );
}

const isSize = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function isReport(value: unknown): value is RustCoreReport {
  const report = value as { [key in string]?: unknown } | null;
  if (report?.kind === 'evicted') {
    return (
      isCacheFileName(report.owner) &&
      Array.isArray(report.files) &&
      report.files.every(isCacheFileName) &&
      isSize(report.bytes)
    );
  }
  if (report?.kind === 'notice') {
    return (
      typeof report.code === 'string' &&
      report.code !== '' &&
      isSize(report.id) &&
      (report.detail === undefined || typeof report.detail === 'string')
    );
  }
  if (!report || !isCacheFileName(report.file)) {
    return false;
  }
  if (report.kind === 'playlist') {
    return (
      (report.status === 'MISS' || report.status === 'STALE-FALLBACK') &&
      (report.bytes === undefined || isSize(report.bytes))
    );
  }
  return (
    report.kind === 'file' &&
    isCacheFileName(report.owner) &&
    isSize(report.bytes) &&
    (report.total === undefined || isSize(report.total))
  );
}

function parseJson(json: unknown): any {
  try {
    return typeof json === 'string' ? JSON.parse(json) : undefined;
  } catch (error) {
    return undefined;
  }
}

const namesIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter(isCacheFileName) : [];

/** The cache key of the file called `name`: what `keyFor` gives its url. */
export function cacheKeyOfFile(name: string): string {
  return name.slice(KEY_PREFIX.length + 1).split('.')[0]!;
}

/** What the core did since the last call; `undefined` when it cannot say.
 * Never rejects. A report with a missing or wrong field is left out. */
export async function pollRustCore(): Promise<RustCorePoll | undefined> {
  try {
    const answer = parseJson(await CacheVideoHttpProxy.rustPoll());
    if (!answer || !isSize(answer.port)) {
      return undefined;
    }
    return {
      port: answer.port,
      busy: namesIn(answer.busy),
      reports: Array.isArray(answer.reports)
        ? answer.reports.filter(isReport)
        : [],
    };
  } catch (error) {
    return undefined;
  }
}

/**
 * Stops the core from writing the video whose playlist file is `playlistFile`
 * (`''`: every video), with `listed` also the playlists it lists, and resolves
 * with the names of its files. The native call is made before this returns.
 * Never rejects: a core that cannot be asked names nothing.
 */
export async function cancelInRustCore(
  playlistFile: string,
  listed: boolean
): Promise<string[]> {
  try {
    return namesIn(
      parseJson(await CacheVideoHttpProxy.rustCancel(playlistFile, listed))
    );
  } catch (error) {
    return [];
  }
}

/** Hands the core the totals of the parts the index lists. */
export function saveRustCoreTotals(
  cacheFolder: string,
  totals: ReadonlyMap<string, number>
): void {
  let lines = '';
  totals.forEach((total, path) => {
    const name = path.slice(cacheFolder.length);
    if (
      path.startsWith(cacheFolder) &&
      isCacheFileName(name) &&
      isSize(total)
    ) {
      lines += `${total}\t${name}\n`;
    }
  });
  if (!lines) {
    return;
  }
  try {
    CacheVideoHttpProxy.rustSaveTotals(cacheFolder, lines);
  } catch (error) {
    // a binary without the method cannot start the core either
  }
}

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
