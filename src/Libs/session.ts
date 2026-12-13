import type { DownloadResponse, StatefulPromise } from '../types/transport';
import type {
  SessionTaskInterface,
  SessionTaskOptionsType,
} from '../types/type';
import { FileSystemManager } from './fileSystem';
import { CacheVideoHttpProxy } from './nativeProxy';

// Every download goes through the native `downloadToFile` (OkHttp/Okio on
// Android, NSURLSession on iOS), which streams the body to a file. Before 0.8
// iOS used react-native-blob-util, and Android used it for in-memory bodies.
//
// requestId uniqueness mirrors Server.kt's own NanoHTTPD `requestId`
// convention (`"$millis:$rand"`): cheap collision-avoidance for concurrent
// calls without a new dependency.
function generateRequestId(): string {
  return `${Date.now()}:${Math.floor(Math.random() * 1_000_000)}`;
}

// A body wanted in memory (a playlist) is downloaded to this file, read as
// base64 and deleted. It sits in the cache folder, outside the library's own
// bucket, so no sweep or eviction counts it.
function memoryPathFor(requestId: string): string {
  const name = requestId.replace(/[^0-9a-z]/gi, '-');
  return `${FileSystemManager.shared.getBucketFolder()}rncv-mem-${name}`;
}

// Adapts the native downloadToFile result ({status, headers, contentLength,
// contentRange} JSON string) into the shape every dataTask caller reads:
// `.respInfo.status`, `.respInfo.headers` (contentLengthOf/contentRangeOf scan
// them case-insensitively) and, for an in-memory body, `.data` as base64.
function toResponse(
  raw: string,
  requestId: string,
  path: string | undefined,
  body?: string
): DownloadResponse {
  const parsed = JSON.parse(raw) as {
    status: number;
    headers: Record<string, string>;
  };
  return {
    taskId: requestId,
    type: path ? 'path' : 'base64',
    data: path ?? body ?? '',
    path: () => path,
    respInfo: { status: parsed.status, headers: parsed.headers },
  };
}

// TASK-012 (D3/isBusy, [[domain-model#Repository-Interfaces]]): the
// playback-priority signal composes from THIS session layer's own per-URL
// in-flight bookkeeping (`downloadingList` below, the same set `cancelTask`
// already reads) tagged by call-site — prefetch fetches self-identify via
// `markPrefetch` before/after their own `dataTask` call; everything else
// currently in-flight (the player's own playback fetches, routed through
// `ProxyCacheManager`'s proxy handlers, which use this SAME sessionTask
// instance) counts toward `isBusy()`. Declared as an ADDITIONAL interface
// (not a change to `SessionTaskInterface`, `src/types/type.d.ts` — outside
// this scope's substrate) so existing `SessionTaskInterface`-typed call
// sites are unaffected; callers that want the busy-gate feature-detect via
// `Partial<PrefetchAwareSessionTask>`.
export interface PrefetchAwareSessionTask extends SessionTaskInterface {
  /** True while any in-flight download NOT marked as prefetch (i.e. a
   *  playback-driven fetch) is outstanding. */
  isBusy(): boolean;
  /** Tag `url`'s in-flight window as prefetch-originated (active=true) or
   *  clear the tag (active=false) — called around a prefetch-side
   *  `dataTask`/`writeTemp` call so `isBusy()` never counts prefetch's own
   *  traffic as "the player is busy". */
  markPrefetch(url: string, active: boolean): void;
}

export class SimpleSessionProvider implements PrefetchAwareSessionTask {
  // current caching m3u8 playlist
  // any are session task object
  private downloadingList: {
    [key in string]?: StatefulPromise<DownloadResponse>;
  } = {};
  // TASK-012: URLs currently in-flight because of a PREFETCH-tagged call
  // (see markPrefetch) — excluded from isBusy()'s reckoning.
  private prefetchUrls = new Set<string>();

  markPrefetch = (url: string, active: boolean): void => {
    if (active) {
      this.prefetchUrls.add(url);
    } else {
      this.prefetchUrls.delete(url);
    }
  };

  isBusy = (): boolean => {
    return Object.keys(this.downloadingList).some(
      (url) => !this.prefetchUrls.has(url)
    );
  };

  // `.cancel()` maps to native `cancelDownload(requestId)`; the underlying
  // `downloadToFile` promise rejects once native processes the cancel, so
  // `task` rejects on its own — no manual reject needed here. Non-2xx origin
  // status still RESOLVES (the status is in `respInfo`); only a transport or
  // write failure, or a cancel, rejects.
  private nativeDataTask = (
    url: string,
    options: SessionTaskOptionsType
  ): StatefulPromise<DownloadResponse> => {
    const requestId = generateRequestId();
    const toDisk = Boolean(options.fileCache && options.path);
    const path = toDisk ? options.path! : memoryPathFor(requestId);

    const task = (async () => {
      try {
        const raw = await CacheVideoHttpProxy.downloadToFile(
          url,
          JSON.stringify(options.headers ?? {}),
          path,
          requestId
        );
        if (toDisk) {
          return toResponse(raw, requestId, path);
        }
        const body = await FileSystemManager.shared.read(path, 'base64');
        return toResponse(raw, requestId, undefined, body);
      } finally {
        if (!toDisk) {
          FileSystemManager.shared.unlinkFile(path).catch(() => {});
        }
      }
    })() as StatefulPromise<DownloadResponse>;

    task.cancel = (cb?: (reason: any) => void) => {
      CacheVideoHttpProxy.cancelDownload(requestId).then(
        () => cb && cb(undefined)
      );
      return task;
    };

    return task;
  };

  dataTask = (
    url: string,
    options: SessionTaskOptionsType,
    callback?: (data: any, res: any, error?: Error) => void
  ): StatefulPromise<DownloadResponse> => {
    const downloadTask = this.nativeDataTask(url, options);
    // mark it as downloading
    this.downloadingList[url] = downloadTask;
    // listen response download
    downloadTask
      .then((res) => {
        // res.respInfo?.headers && console.log(res.respInfo?.headers);
        callback && callback(res.data, res, undefined);
      })
      .catch((error) => {
        callback && callback(null, null, error);
      })
      .finally(() => {
        delete this.downloadingList[url];
      });
    //
    return downloadTask;
  };

  cancelTask = (url: string) => {
    const downloadTask = this.downloadingList[url];
    if (!downloadTask) {
      return;
    }

    downloadTask.cancel();

    delete this.downloadingList[url];
    this.prefetchUrls.delete(url);
  };

  cancelAllTask = () => {
    Object.entries(this.downloadingList).forEach(([url, downloadTask]) => {
      url && downloadTask?.cancel();
    });

    this.downloadingList = {};
    this.prefetchUrls.clear();
  };
}
