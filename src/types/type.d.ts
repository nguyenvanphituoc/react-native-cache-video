import type { DownloadResponse, StatefulPromise } from './transport';

//
export interface RequestInterface {
  requestId: string;
  postData: string;
  type: string;
  url: string;
  data: any;
  headers: {
    [key in string]: string;
  };
}

export interface ResponseInterface {
  requestId: string;
  closed: boolean;
  /** Body is PLAIN TEXT; it is base64-encoded for the native bridge. */
  send(
    code: number,
    type: string,
    body: string,
    headers?: { [key in string]: string }
  ): void;
  /** Body is ALREADY base64 (media off disk, reverseProxyPlaylist output). */
  sendRaw(
    code: number,
    type: string,
    base64Body: string,
    headers?: { [key in string]: string }
  ): void;
  json(obj: any, code?: number): void;
  html(html: string, code?: number): void;
}

export type CallBackHandler = (
  request: RequestInterface,
  response: ResponseInterface
) => Promise<object | void>;

export interface HttpServer {
  start(port: number, serviceName: string): void;
  stop(): void;
  respond(requestId: string, code: number, type: string, body: string): void;
}

export interface BridgeServerInterface {
  serviceName: string;
  get: (url: string, callback: CallBackHandler) => void;
  post: (url: string, callback: CallBackHandler) => void;
  put: (url: string, callback: CallBackHandler) => void;
  delete: (url: string, callback: CallBackHandler) => void;
  patch: (url: string, callback: CallBackHandler) => void;
  use: (callback: CallBackHandler) => void;
  listen: (port: number) => void;
  stop: () => void;
}
//
export interface MemoryCacheDelegate<Value> {
  didEvictHandler(key: string, value?: Value): Promise<void>;
}

export interface MemoryCachePolicyInterface {
  // cache policy
  onAccess(cache: Map<string, any>, key: string): void;
  onEvict(
    cache: Map<string, any>,
    delegate?: MemoryCacheDelegate<any>,
    triggerKey?: string
  ): void;
  clear(): void;
  removeEntry(key: string): void;
  //
  get dataSource(): any;
  set dataSource(data: any);
}

export interface MemoryCacheInterface<Value> {
  delegate: MemoryCacheDelegate<Value> | undefined;
  //
  export: () => {
    lruCachedLocalFiles: [string, Value][];
    referenceBit: any;
  };
  load: (jsonStr: string) => void;
  clear: () => void;
  //
  put: (key: string, value: Value) => void;
  get: (key: string) => Value | undefined;
  has: (key: string) => boolean;
  //
  syncCache: (key: string, value?: Value) => void;
}
//
export interface FileInterface {
  read: (forKey: string) => Promise<string>;
  write: (forKey: string, object: string) => Promise<void>;
}

//
export interface PreCacheInterface {
  // pre-caching mechanism
  preCacheForList: (listUrl: string[]) => Promise<void>;
  preCacheFor: (url: string) => Promise<string>;
  cancelCachingList: () => void;
  //
  delegate?: PreCacheDelegate;
  cacheFolder: string;
}

export interface PreCacheDelegate {
  onCachingPlaylistSource: (forKey: string, data: any, folder: string) => void;
  contain: (forKey: string) => boolean;
  existsFile: (forKey: string) => Promise<boolean>;
}

export type SessionTaskOptionsType = {
  overwrite?: boolean;
  fileCache?: boolean;
  path?: string;
  wifiOnly?: boolean;
  responseEncoding?: 'base64' | 'utf8';
  headers?: { [key in string]: string };
};
//
export interface SessionTaskInterface {
  dataTask: (
    url: string,
    options: SessionTaskOptionsType,
    callback?: (data: any, res: any, error?: Error) => void
  ) => StatefulPromise<DownloadResponse>;
  cancelTask: (url: string) => void;
  cancelAllTask: () => void;
}

//
// The Rust core as the default engine: the one configuration object, and what
// the core hands to the developer's functions.
export type CoreErrorCode =
  | 'CORE_MISSING'
  | 'CORE_INIT_FAILED'
  | 'OPTION_REMOVED'
  | 'CONFIG_INVALID'
  | 'ENGINE_CONFLICT'
  | 'NOT_CONFIGURED'
  | 'INVALID_ARGUMENT'
  | 'CORE_REFUSED';

export interface CoreOriginHeaderRule {
  host: string;
  headers: { [name: string]: string };
}

export type CoreKeyRule =
  | { rule: 'dropParams' | 'keepParams'; params: string[] }
  | { rule: 'dropHost'; hosts?: string[] }
  | { rule: 'keepHost'; hosts: string[] }
  | { rule: 'replacePathPart'; pattern: string; with: string };

/** A video the core would drop, the one used longest ago first. */
export interface CoreCandidate {
  key: string;
  /** bytes */
  size: number;
  count: number;
  /** the core's own clock, milliseconds */
  lastAccess: number;
}

export interface CoreEvictionRequest {
  id: number;
  policy: string;
  capacity: number;
  entries: number;
  bytes: number;
  candidates: CoreCandidate[];
  /** never chosen: just read or added, in use, or downloading */
  protected: string[];
}

export interface CoreAccessBatchItem {
  key: string;
  count: number;
}

export interface CoreLogEvent {
  ts: number | string;
  level: 'error' | 'warn' | 'info' | 'debug';
  event: string;
  module: string;
  [field: string]: unknown;
}

export type CoreLogLevel = 'off' | 'error' | 'warn' | 'info' | 'debug';

export interface CoreConfig {
  /** Deprecated: serve with the JavaScript proxy. Removed in a later version. */
  legacyJsProxy?: boolean;
  cache?: {
    /** bytes, a whole number from 1; not together with `maxVideos` */
    maxBytes?: number;
    /** a whole number of videos from 1 */
    maxVideos?: number;
    /** Picks the videos to drop; sync or a promise. Gets the candidates. */
    chooseVictims?: (
      candidates: CoreCandidate[],
      request: CoreEvictionRequest
    ) => string[] | Promise<string[]>;
    onAccessBatch?: (batch: CoreAccessBatchItem[]) => void;
    /**
     * Keys (as `dump` lists them) the core never evicts: not a candidate, not
     * deleted by a reply or by the built-in policy. A key that is not cached
     * is ignored; when every cached video is protected nothing is evicted and
     * the log says so. At most 10000 keys; a later `configure` replaces the list.
     */
    protect?: string[];
  };
  prefetch?: {
    /** videos, 0 to 1000; default 3 */
    window?: number;
    /** videos downloading at once, 1 to 16; default 1 */
    concurrency?: number;
    /** default true. Has no effect while the provider stops the server in the background. */
    runInBackground?: boolean;
    /** segments fetched of each video, from 0; default 3 */
    segmentCount?: number;
  };
  keyRules?: CoreKeyRule[];
  /** Query parameters left out of every cache key; empty or absent: the defaults. */
  signingParams?: string[];
  /** What the core sends to origin servers. Rust core only. */
  origin?: {
    /**
     * Headers by host, applied in the order written; a later rule wins for the
     * same header name. Nothing is sent to a host no rule names. `host` is a
     * name written in full (`cdn.example.com`) or `*.` and a name for every name
     * under it (`*.example.com`, not `example.com` itself). A header the core
     * sets itself (`Range`, `Host`, `Content-Length`, `Connection`,
     * `Accept-Encoding`, ...) is refused. At most 100 rules of 1 to 32 headers.
     * A later `configure` replaces the list; `[]` removes it.
     *
     * Redirects are followed by the core, and the rules are read again for the
     * host of each hop: a header is sent only to a host a rule names.
     */
    headers?: CoreOriginHeaderRule[];
    /** Hosts, each written in full, that may be asked on a private address. */
    allowPrivateHosts?: string[];
  };
  logging?: {
    /** default `off` */
    level?: CoreLogLevel;
    /** events kept between polls, 1 to 10000; default 256 */
    ringSize?: number;
    /** milliseconds the core waits for `chooseVictims`, 1 to 60000; default 2000 */
    evictionTimeoutMs?: number;
    onLog?: (event: CoreLogEvent) => void;
  };
  clear?: {
    /** Empty the cache when the core starts. Default false. */
    onStart?: boolean;
  };
  // Removed: refused with OPTION_REMOVED unless `legacyJsProxy` is true.
  delegate?: unknown;
  urlKeyExtractor?: unknown;
  onAccess?: unknown;
  onEvict?: unknown;
}

//
// Shared cache-asset types (CacheEntry, AssetKind, AssetStatus, Generation, PinCount,
// PrefetchDistance, PrefetchWindow, PrefetchItem) — canonical definitions in ./cacheAsset.
export type * from './cacheAsset';
