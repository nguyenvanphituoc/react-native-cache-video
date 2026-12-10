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

/** Resolves with the bound port; rejects when the core cannot start. */
export async function startRustCore(
  port: number,
  cacheFolder: string
): Promise<number> {
  const denylist =
    getDefaultCacheKeyPolicy()?.denylistParams ?? DEFAULT_DENYLIST_PARAMS;
  // inside an async function: a binary without the method rejects too
  return CacheVideoHttpProxy.rustServe(
    port,
    cacheFolder,
    denylist.map((name) => `${name}\n`).join('')
  );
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
    };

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
