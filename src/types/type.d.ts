// The prefetch window `usePrefetch` moves as a list scrolls.
export interface SetActiveWindowOpts {
  /** videos after the visible one, and before it */
  ahead?: number;
  behind?: number;
  /** segments fetched of each video */
  segmentCount?: number;
}

/** What one move of the window changed. */
export interface PrefetchWindowChangedPayload {
  enqueued: string[];
  cancelled: string[];
}

// The Rust core: the one configuration object, and what the core hands to the
// developer's functions.
export type CoreErrorCode =
  | 'CORE_MISSING'
  | 'CORE_INIT_FAILED'
  | 'OPTION_REMOVED'
  | 'CONFIG_INVALID'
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
}
