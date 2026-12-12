import { DeviceEventEmitter } from 'react-native';
import type {
  SessionTaskInterface,
  PreCacheDelegate,
  MemoryCacheInterface,
  MemoryCacheDelegate,
  RequestInterface,
  ResponseInterface,
  PreCacheInterface,
  MemoryCachePolicyInterface,
  CacheEntry,
  SegmentTotalLengthRecord,
  CoreConfig,
} from './types/type';
import {
  FALLBACK_WARNINGS,
  HLS_CACHING_RESTART,
  HLS_CONTENT_TYPE,
  HLS_VIDEO_TYPE,
  KEY_PREFIX,
  MAX_START_RETRIES,
  SERVER_START_FAILED_EVENT,
  SIGNAL_NOT_DOWNLOAD_ACTION,
  // VIDEO_EXTENSIONS,
} from './Utils/constants';
import type { FallbackReason } from './Utils/constants';

// UC-StartCacheServer S1 — the single server-lifecycle truth. `port` is
// non-null iff status === 'ready' (native start confirmed the bind).
export type ServerStatus = 'idle' | 'starting' | 'ready' | 'failed';
export interface ServerState {
  status: ServerStatus;
  port: number | null;
  /** Only with the Rust core as the engine, and only when it failed: why. */
  error?: { code: string; message: string };
}

// - MARK: Readiness API (UC-ObserveReadiness, issue #6)
// Module-level mirror of S1 — one server per app, so the last transition of
// the active CacheManager is THE readiness truth (INV-02). Query it any time
// with getServerState(); subscribe with subscribeServerState(cb), which
// delivers the current snapshot immediately so late subscribers never miss
// the ready transition (INV-01).
type ServerStateSubscriber = (state: ServerState) => void;

let currentServerState: ServerState = { status: 'idle', port: null };
const serverStateSubscribers = new Set<ServerStateSubscriber>();

function publishServerState(state: ServerState) {
  currentServerState = state;
  for (const subscriber of Array.from(serverStateSubscribers)) {
    subscriber(state);
  }
}

/** Current server-lifecycle snapshot, synchronously (UC-ObserveReadiness). */
export function getServerState(): ServerState {
  return currentServerState;
}

/**
 * Subscribe to server-lifecycle transitions. `cb` is invoked IMMEDIATELY with
 * the current snapshot (late-subscriber safety, issue #6), then on every
 * subsequent transition. Returns an unsubscribe function.
 */
export function subscribeServerState(cb: ServerStateSubscriber): () => void {
  if (typeof cb !== 'function') {
    // TS-ERR-INVALID_SUBSCRIBER: reject synchronously, register nothing
    throw new TypeError(
      'subscribeServerState: callback must be a function, got ' + typeof cb
    );
  }
  serverStateSubscribers.add(cb);
  cb(currentServerState);
  return () => {
    serverStateSubscribers.delete(cb);
  };
}

// Test-only: restore the module-level readiness store to its pristine state.
// Deliberately NOT re-exported from src/index.tsx (not public surface).
export function __resetServerStateForTests(): void {
  deliveredNoticeIds.clear();
  serverStateSubscribers.clear();
  currentServerState = { status: 'idle', port: null };
}
// END: Readiness API

// HTTP/2 origins deliver lowercase header names; a bare ['Content-Type'] lookup
// sends undefined over the bridge as the respond() type param (INV-08).
function contentTypeOf(
  headers: { [key: string]: string } | undefined,
  fallback: string
): string {
  if (headers) {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'content-type') {
        return headers[key] ?? fallback;
      }
    }
  }
  return fallback;
}

// TASK-005 (UC-RangedCacheHitContentRange step 1): the total resource length
// observed on an origin MISS — ranged fetch prefers the parsed
// `Content-Range`'s own total (the format's authoritative value, e.g.
// "bytes 0-99/1000" -> 1000; "bytes 0-99/*" has no known total, falls
// through), otherwise `Content-Length` (unranged fetch). `null`/absent
// Content-Length is "not observed" -> `undefined` (not 0, not skipped —
// `Content-Length: 0` itself is a valid, falsy-but-real total, TASK-005
// boundary AC).
function totalLengthFromWriteTemp(
  contentLength: number | null,
  contentRange?: string
): number | undefined {
  if (contentRange) {
    const match = /\/(\d+)\s*$/.exec(contentRange);
    if (match) {
      return Number(match[1]);
    }
  }
  return contentLength === null ? undefined : contentLength;
}

// TASK-007 (UC-RangedCacheHitContentRange step 3a): parse the CURRENT
// request's own Range header — same `bytes=(\d+)-(\d+)` shape
// `absoluteFilePath` (Utils/util.ts) already derives the lookup path from.
// util.ts is outside this scope's write substrate, so the pattern is
// re-declared here rather than shared; `absoluteFilePath` itself is not
// reused for this purpose because it returns a rewritten PATH, not the
// parsed offset/end pair the Content-Range response header needs. A
// malformed/missing Range value returns `undefined` -> caller falls back to
// today's plain `200` (R3, no crash).
function parseCurrentRangeHeader(
  headers: { [key in string]?: string } | undefined
): { offset: number; end: number } | undefined {
  const range = headers?.Range || headers?.range || headers?.RANGE;
  if (!range) {
    return undefined;
  }
  const result = CLOSED_RANGE.exec(range);
  const offset = result?.[1];
  const end = result?.[2];
  if (offset === undefined || end === undefined) {
    return undefined;
  }
  return { offset: Number(offset), end: Number(end) };
}

import {
  FileBucket,
  FileSystemManager,
  isTempCachePath,
  tempCachePathFor,
} from './Libs/fileSystem';
import { SimpleSessionProvider, type Encoding } from './Libs/session';
import {
  absoluteFilePath,
  CLOSED_RANGE,
  hasUnnamedRange,
  getOriginURL,
  isHLSUrl,
  portGenerate,
  reverseProxyPlaylist,
  reverseProxyURL,
} from './Utils/util';
import * as CacheKeyPolicy from './Utils/cacheKeyPolicy';

// A plain video the Rust core serves from its own path: `.mp4` or `.m4v`,
// whatever the case, judged on the text before the query and the fragment. The
// string is tested, not `URL.pathname`: bare React Native's URL appends a slash
// to an address with no query, so `/v.mp4` becomes `/v.mp4/`.
const isCorePlainVideoUrl = (url: string): boolean =>
  /\.(mp4|m4v)$/i.test(url.replace(/[?#].*$/, ''));

import { MemoryCacheProvider } from './Provider/MemoryCacheProvider';
import { FreePolicy } from './Provider/MemoryCacheFreePolicy';
import { LFUPolicy } from './Provider/MemoryCacheLFUPolicy';
import { LFUSizePolicy } from './Provider/MemoryCacheLFUSizePolicy';
import { BridgeServer } from './Libs/httpProxy';
import {
  answerEviction,
  cacheFileName,
  cacheKeyOfFile,
  cancelInRustCore,
  clearInCore,
  clearRustIndex,
  CORE_ERROR_EVENT,
  coreError,
  coreIndexPlan,
  dumpCore,
  explainKeyInCore,
  holdInRustIndex,
  logWanted,
  parseCoreConfig,
  pollRustCore,
  prefetchInCore,
  probeRustCore,
  removeKeyInCore,
  sendAppStateToCore,
  sendCoreConfig,
  statusOfCore,
  registerInRustIndex,
  removeFromRustIndex,
  rustCoreCanServe,
  saveRustCoreTotals,
  setRustIndexLimit,
  startRustCore,
  startRustIndex,
  stopRustCore,
  stopRustIndex,
  type CoreDumpEntry,
  type CoreError,
  type CoreLogInput,
  type CoreExplainedKey,
  type CoreStatus,
  type ParsedCoreConfig,
  type RustCorePoll,
  type RustCoreReport,
  type RustIndexNotice,
  type RustIndexPolicy,
} from './Libs/rustCore';
import { PreCacheProvider } from './Provider/PreCacheProvider';
import type {
  SetActiveWindowOpts,
  PrefetchWindowChangedPayload,
} from './Provider/PrefetchWindow';
import {
  bumpGeneration,
  getGeneration,
  setDownloading,
} from './Libs/pinGenerationGuard';
// TASK-007/008 (round-ledger D4): CacheFileRepository (TASK-006,
// pin-generation-guard scope substrate) is now import-ready — the
// writeTemp/verifyAndPromote seams below are no longer BLOCKED.
import {
  CacheFileRepository,
  isSuccessStatus,
  OriginStatusRejectedError,
} from './Libs/verifiedWrite';

// - MARK: Asset registry v2 (TASK-004, UC-IngestHlsPlaylist/UC-EvictCacheAsset)
// `version: 2` is the first version-tagged persisted-registry format — any
// prior (untagged, today's real on-disk shape) document is discarded
// wholesale, never migrated (R6/RH5). Written at the single point the final
// on-disk document is assembled (saveCacheToStorage) rather than duplicated
// inside MemoryCacheProvider.export(), so there is exactly one source of
// truth for what "the persisted document" contains.
export const REGISTRY_VERSION = 2;

// RNCV_* DeviceEventEmitter convention (matches CACHE_ENTRY_DISCARDED_EVENT /
// HLS_CACHING_RESTART / SERVER_START_FAILED_EVENT in Utils/constants.ts).
// Defined locally: Utils/constants.ts is outside this scope's substrate —
// see the r1-a1 WorkResult deviations for the note to fold these into that
// file's shared catalogue once the substrate allows it.
export const REGISTRY_UPGRADED_EVENT = 'RNCV_REGISTRY_UPGRADED';
// Diagnostic, non-authoritative signal for UC-IngestHlsPlaylist's HIT/MISS/
// STALE-FALLBACK outcome (proxy-request-gateway.contract's `X-Cache` field).
// ResponseInterface.send(code, type, body) (src/types/type.d.ts) and the
// native respond bridge (src/Libs/httpProxy.ts) carry no headers dict, and
// extending them is outside this scope's substrate — this event is the
// test/diagnostics-only substitute (contract explicitly scopes X-Cache as
// "test/diagnostics only", never player-consumed).
export const CACHE_STATUS_EVENT = 'RNCV_CACHE_STATUS';
export type CacheStatus = 'HIT' | 'MISS' | 'STALE-FALLBACK';

// How often the Rust core is asked what it wrote.
const RUST_POLL_MS = 500;

// - MARK: Who owns the cache folder
// In each start exactly one owner decides what the folder keeps: the Rust
// core's index, or the JavaScript registry. The core's index is chosen only
// with `rustPlayback` on, no `urlKeyExtractor`, a built-in policy and no custom
// delegate; it is chosen in one place, `CacheManager.chooseOwner`.
//
// Notice channel (DeviceEventEmitter, as REGISTRY_UPGRADED_EVENT): which owner
// a start chose (`code: 'index-mode'`, `detail: 'core-index' | 'js-registry'`,
// with a `reason` when the index could not start), and what the index tells
// (`index-damaged`, `index-empty`, …), each once.
export const CACHE_INDEX_NOTICE_EVENT = 'RNCV_CACHE_INDEX_NOTICE';
// `error.code` of a call that needs the core's index when none runs.
export const CACHE_INDEX_UNAVAILABLE = 'CACHE_INDEX_UNAVAILABLE';

const deliveredNoticeIds = new Set<number>();

interface IndexPlan {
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

function indexUnavailable(): Error {
  const error = new Error(
    'the Rust core has no cache index running: nothing was changed'
  ) as Error & { code: string };
  error.code = CACHE_INDEX_UNAVAILABLE;
  return error;
}

/**
 * True only for a well-formed absolute http(s) URL — what every transport in
 * this library assumes it is given. Deliberately strict and total: it never
 * throws, so it is safe as the very first gate on an attacker-or-typo-supplied
 * `__hls_origin_url` value.
 */
export function isAbsoluteHttpUrl(candidate: string): boolean {
  try {
    // the polyfill, matching Utils/cacheKeyPolicy — not the ambient global,
    // whose availability differs across RN versions and platforms
    const { URL: PolyfilledURL } = require('react-native-url-polyfill');
    const parsed = new PolyfilledURL(candidate);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export class CacheManager
  implements PreCacheDelegate, MemoryCacheDelegate<any>
{
  //
  private _sessionTask: SessionTaskInterface;
  private _storage: FileSystemManager;
  private _bridgeServer: BridgeServer;
  private _preCache: PreCacheInterface;
  // TASK-006/007/008: shares this manager's own _sessionTask/_storage
  // instances (not fresh defaults) — verifyAndPromote/writeTemp must see the
  // SAME mocked/instrumented storage+session objects tests and callers
  // already operate on.
  private _cacheFileRepo: CacheFileRepository;
  //
  // S1: single server-lifecycle truth, driven ONLY by the settled native
  // start/stop result (UC-StartCacheServer INV-01).
  private _serverState: ServerState = { status: 'idle', port: null };
  // Enable-cycle token: results settling for a superseded cycle are ignored
  // (RH4 churn guard — UC-StartCacheServer INV-04).
  private _enableCycle = 0;
  private _handlersRegistered = false;
  // True iff the last disable was the app-backgrounded stop (provider's
  // !isForeground branch) — lets reverseProxyURL name APP_BACKGROUNDED
  // instead of the generic not-started cause (UC-ResolvePlaybackUrl step 3).
  private _stoppedByBackground = false;
  // TASK-004: generic swap — the registry now holds the full CacheEntry
  // (media path OR hls playlist+segments+bytes), not a bare path string.
  private _memoryCache?: MemoryCacheInterface<CacheEntry>;
  // TASK-008: which HLS asset owns the NEXT segment request. This library
  // proxies one active track at a time (see FileSystemManager's own "support
  // only one track" note) — segment requests always follow the playlist
  // request for the stream currently playing, so "most recently served
  // playlist" is the owner a bare segment URL (no owner hint in the request
  // itself — see proxy-request-gateway.contract's handleSegmentRequest
  // Request table) resolves against.
  private _lastHlsOwnerKey?: string;

  // TASK-006 (UC-RangedCacheHitContentRange): per-segment total-length side
  // map for `kind: 'hls'` assets — keyed by the exact range-suffixed
  // `absoluteFilePath` string, never on the shared owner CacheEntry (two
  // segments of the same playlist hold two distinct totals). Persisted as
  // its own top-level registry JSON section alongside loadCacheFromStorage/
  // saveCacheToStorage; an old document with no such section hydrates an
  // empty map, so a lookup on it is `undefined` (R3), never a throw.
  private _segmentTotalLengths: Map<string, number> = new Map();

  // N8 provider-missing guard (issue #8, round-ledger D5): true ONLY on the
  // module-default context instance in useProxyCacheProvider — a non-breaking
  // marker (the default manager keeps working for consumers that rely on it),
  // so reverseProxyURL can name PROVIDER_MISSING as the fallback cause.
  isDefaultContext = false;
  // The provider's option: the Rust core downloads, saves and serves HLS.
  // Read at each enableBridgeServer.
  rustPlayback = false;
  // Which server the last enable chose, so that disable stops that one.
  private _usingRustCore = false;
  // What the proxy address must carry for the server that is ready: the Rust
  // core's secret of this start, nothing for the JavaScript proxy. Kept out of
  // serverState, which apps show and log.
  private _proxySecret?: string;
  private _rustPollTimer?: ReturnType<typeof setTimeout>;
  // Orders polls and removals: what a poll sent before a removal brings back
  // about that video is out of date. `''` stands for every video.
  private _rustSequence = 0;
  private _rustRemovedAt = new Map<string, number>();
  // Keys marked as downloading because the core is fetching for them.
  private _rustBusy = new Set<string>();
  // The policy the app handed to enableMemoryCache, and whether the app put a
  // delegate of its own on the registry: what the owner of the folder is
  // chosen from (see chooseOwner).
  private _policy?: MemoryCachePolicyInterface;
  private _customDelegate = false;
  // The core's index owns the folder (chosen at the last start). No JavaScript
  // registry exists then: it does not load, evict or write.
  private _indexMode = false;
  // The index is open: from its start until the server is disabled.
  private _indexRunning = false;
  private _indexKind?: RustIndexPolicy;
  private _modeSequence = 0;
  // - MARK: The one configuration (configure)
  // Which engine the last configure chose; undefined when none was made, and the
  // older `rustPlayback` option decides as before.
  private _engine?: 'core' | 'legacy';
  private _coreConfig?: ParsedCoreConfig;
  // Eviction requests the policy was already given, and the lost-events total
  // already told to onLog.
  private _handledRequests: number[] = [];
  private _logLost = 0;
  private _coreIndexFailure?: string;
  // The app's last state, and what the core was last told: the core forgets it
  // at each serve, and a change before the core runs is sent once it does.
  private _appInBackground = false;
  private _appStateSent?: boolean;
  private _appStatePushing = false;
  // Why the last configure could not load the core: a start fails with it.
  private _configFailure?: CoreError;
  //
  constructor(
    serverName: string,
    devMode: boolean,
    _sessionTask: SessionTaskInterface = new SimpleSessionProvider(),
    _storage = new FileSystemManager()
  ) {
    //
    this._sessionTask = _sessionTask;
    this._storage = _storage;
    this._bridgeServer = new BridgeServer(serverName, devMode);
    this._preCache = new PreCacheProvider(this.cacheFolder, this._sessionTask);
    this._preCache.delegate = this;
    this._cacheFileRepo = new CacheFileRepository(
      this._sessionTask,
      this._storage
    );
  }

  get memoryCache() {
    return this._memoryCache;
  }

  get sessionTask() {
    return this._sessionTask;
  }

  // Readable S1 (UC-StartCacheServer): consumers observe the server lifecycle
  // through this single state — never through optimistic flags.
  get serverState(): ServerState {
    return this._serverState;
  }

  // Single S1 write path: keeps the instance state, the module-level
  // readiness store and the legacy DeviceEventEmitter channel in agreement
  // (UC-ObserveReadiness INV-02/INV-03). The legacy RNCV_HLS_CACHING_RESTART
  // event fires when (and only when) the native start CONFIRMED a bind —
  // never from a timer, never on failure.
  private setServerState(next: ServerState) {
    this._serverState = next;
    publishServerState(next);
    if (next.status === 'ready') {
      DeviceEventEmitter.emit(HLS_CACHING_RESTART, next.port);
    }
  }

  // Derived from S1: defined iff the native start confirmed the bind, so it
  // can never be non-null outside 'ready'.
  private get runningPort(): number | undefined {
    return this._serverState.status === 'ready'
      ? this._serverState.port ?? undefined
      : undefined;
  }

  get localFileUrl(): string {
    const localFileUrl = `${this.cacheFolder}${KEY_PREFIX}`;

    return localFileUrl;
  }

  get fileEncodingFormat(): Encoding {
    return 'utf8';
  }

  get cacheFolder(): string {
    // absolute directory
    return this._storage.getBucketFolder(FileBucket.cache);
  }
  // - MARK: CacheManager section
  // UC-NormalizeCacheKey: `key` (the memory-cache identity) and `cacheKeyStr`
  // (the disk path) both now derive from CacheKeyPolicy — a CDN re-sign of
  // `forKey` folds to the SAME `key`, fixing the old `originURL.href` (full
  // signed URL) identity bug.
  // TASK-004: builds/refreshes a `media`-kind CacheEntry for `forKey` — bytes
  // for a media asset are not verified-write-accounted yet (that gap closes
  // with TASK-006, out of this scope's substrate); existing bytes/generation/
  // pinCount are preserved across a re-put of the same key.
  private toMediaEntry(path: string, existing?: CacheEntry): CacheEntry {
    return {
      kind: 'media',
      path,
      bytes: existing?.bytes ?? 0,
      generation: existing?.generation ?? 0,
      pinCount: existing?.pinCount ?? 0,
    };
  }

  // Public accessor contract is unchanged (string | undefined — every
  // existing caller, including useAsyncCache, expects a playable local
  // path): the registry's internal value is now the full CacheEntry, this
  // projects the primary on-disk path back out of it.
  private static entryPath(entry: CacheEntry): string {
    return entry.kind === 'hls' ? entry.playlistPath : entry.path;
  }

  private putCachedFile(forKey: string, folder: string) {
    //
    const key = CacheKeyPolicy.keyFor(forKey);
    const cacheKeyStr = CacheKeyPolicy.filePathFor(forKey, folder, KEY_PREFIX);
    const existing = this._memoryCache?.get(key);

    this._memoryCache?.put(key, this.toMediaEntry(cacheKeyStr, existing));
  }

  getCachedFile(
    forKey: string,
    _folder: string = this.cacheFolder
  ): string | undefined {
    const key = CacheKeyPolicy.keyFor(forKey);
    const entry = this._memoryCache?.get(key);
    return entry ? CacheManager.entryPath(entry) : undefined;
  }

  // Serve-guard (issue #5 read side): only VERIFIED entries are ever served.
  // Registration implies verified (UC-CacheLargeFile INV-01); on-disk files
  // carrying the temp/unverified suffix are deleted, never resurrected.
  // `undefined` is the documented "cache miss — play the origin URL" signal
  // consumed by useAsyncCache; a dangling local path is never returned.
  async getCachedFileAsync(
    url: string,
    folder: string = this.cacheFolder
  ): Promise<string | undefined> {
    // no url → defined no-op: caller keeps its (missing) origin source
    if (!url) {
      return undefined;
    }

    const key = CacheKeyPolicy.keyFor(url);
    const cacheKeyStr = CacheKeyPolicy.filePathFor(url, folder, KEY_PREFIX);

    // Check memory cache first
    const cachedKey = this.getCachedFile(url);
    if (cachedKey) {
      // Verify file still exists
      if (await this._storage.existsFile(cachedKey)) {
        return cachedKey;
      } else {
        // STALE_ENTRY: registered but file gone — evict, degrade to origin
        this._memoryCache?.syncCache(key);
        return undefined;
      }
    }

    // Filesystem fallback — registry lost (e.g. app restart). Only files at
    // the FINAL cache path were verified in a previous session and may be
    // re-registered; a temp-convention path is never served.
    if (!isTempCachePath(cacheKeyStr)) {
      if (await this._storage.existsFile(cacheKeyStr)) {
        this._memoryCache?.syncCache(key, this.toMediaEntry(cacheKeyStr));
        this.getCachedFile(url);
        return cacheKeyStr;
      }
    }

    // UNVERIFIED_ENTRY: an orphaned temp-suffix partial (killed session) is
    // deleted so it can never be resurrected — request degrades to origin
    const orphanTempPath = isTempCachePath(cacheKeyStr)
      ? cacheKeyStr
      : tempCachePathFor(cacheKeyStr);
    if (await this._storage.existsFile(orphanTempPath)) {
      await this._storage.unlinkFile(orphanTempPath);
    }

    // remove reference if need
    this._memoryCache?.syncCache(key);

    return undefined;
  }
  // END: CacheManager section

  // - MARK: MemoryCache section
  enableMemoryCache(cachePolicy: MemoryCachePolicyInterface) {
    this._policy = cachePolicy;
    if (this._indexRunning) {
      // The index owns the folder: a new capacity of the same kind applies at
      // once; another kind of policy applies at the next start.
      const plan = this.indexPlan();
      if (plan && plan.policy !== 0 && plan.policy === this._indexKind) {
        setRustIndexLimit(plan.capacity);
      }
      return;
    }
    // With the index to own the folder at the start, no registry is made:
    // building it would load the old file.
    if (!this._memoryCache && !this.indexPlan()) {
      this.openRegistry(cachePolicy, true);
    }
  }

  private openRegistry(cachePolicy: MemoryCachePolicyInterface, load: boolean) {
    // TASK-004: generic swap — CacheEntry in place of a bare path string.
    this._memoryCache = new MemoryCacheProvider<CacheEntry>(cachePolicy);
    this._memoryCache.delegate = this;
    if (load) {
      this.loadCacheFromStorage();
    }
  }

  disableMemoryCache() {
    //
    this.saveCacheToStorage();
    this._memoryCache?.delegate && (this._memoryCache.delegate = undefined);
    this._memoryCache = undefined;
    this._policy = undefined;
  }

  clearMemoryCache(): void {
    if (this._memoryCache) {
      this._memoryCache?.clear();
    }
  }

  // TASK-010 (UC-RemoveCacheAsset step 2): registry keys currently held —
  // read via export() (no cachePolicy onAccess/onEvict side effects, unlike
  // get()) so enumerating keys to cancel/bump never itself triggers eviction.
  private registryKeys(): string[] {
    return (this._memoryCache?.export().lruCachedLocalFiles ?? []).map(
      ([key]) => key
    );
  }

  async clearCache(): Promise<void> {
    if (this._indexMode) {
      return this.clearIndexed();
    }
    // Sent first: the core stops writing before anything is deleted.
    const cancelled = this._usingRustCore
      ? this.cancelRustWrites('', true)
      : undefined;
    // TASK-010 (UC-RemoveCacheAsset step 2): bump every registered key's
    // generation and cancel every in-flight download BEFORE the existing
    // full-directory wipe — repeats step 1's bumpGeneration+cancel for every
    // key currently in the registry. `disableBridgeServer`'s own
    // full-teardown cancelAllTask (:637-638) is unchanged; this ADDS
    // per-clear cancellation, it does not replace it.
    this.registryKeys().forEach((key) => bumpGeneration(key));
    this._sessionTask?.cancelAllTask();

    // Clear memory cache and policy
    this.clearMemoryCache();

    if (cancelled) {
      await cancelled;
    }

    // Clear all files from cache directory
    const cacheDir = this._storage.getBucketFolder(FileBucket.cache);
    await this._storage.clearDirectory(cacheDir);
  }

  async removeCachedVideo(url: string): Promise<void> {
    // UC-NormalizeCacheKey consistency: `_memoryCache` is keyed by
    // CacheKeyPolicy.keyFor(url) (matches putCachedFile/getCachedFile) — the
    // old `originURL.href` derivation here would silently miss the entry
    // once the keying scheme changed.
    const key = CacheKeyPolicy.keyFor(url);

    if (this._indexMode) {
      return this.removeIndexed(url, key);
    }

    // TASK-010 (UC-RemoveCacheAsset step 1b-c): bump generation THEN cancel
    // any in-flight download for this key BEFORE unlinking/unregistering —
    // closes README:216's cancel gap. Runs unconditionally (even for a key
    // with no registry entry yet, e.g. an in-flight download that hasn't
    // verified/registered — a download can be pinned/downloading before its
    // asset is registered): bumpGeneration on an unseen key just starts its
    // generation counter, and cancelTask on a URL with no in-flight task is
    // already a documented no-op (session.ts:53-62) — this is what closes
    // the no-resurrection race even when the download raced registration.
    bumpGeneration(key);
    this._sessionTask?.cancelTask(url);

    // The core stops writing this video before any of its files is deleted.
    const named = this._usingRustCore
      ? await this.cancelRustWrites(
          this.fileNameOf(
            CacheKeyPolicy.filePathFor(url, this.cacheFolder, KEY_PREFIX)
          ),
          true
        )
      : [];

    if (!this._memoryCache) {
      await this.deleteRustFiles(named);
      return;
    }

    // First get the cached file path
    const cachedPath = await this.getCachedFileAsync(url);
    // TASK-009 retargeted didEvictHandler from a bare filePath string to the
    // full CacheEntry (kind-branching) — captured BEFORE syncCache removes
    // it below.
    const entry = this._memoryCache.get(key);

    // Clean up memory cache/policy regardless of file existence
    this._memoryCache.syncCache(key);

    // If we had a cached path, try to delete the file(s).
    if (cachedPath && entry) {
      try {
        await this.didEvictHandler(key, entry);
      } catch (error) {
        // Still succeeded in cleaning cache/policy even if file deletion failed
      }
    }

    if (named.length) {
      await this.deleteRustFiles(named);
    }
  }

  setMemoryCacheDelegate(delegate?: MemoryCacheDelegate<any>) {
    // A delegate of the app's own keeps the folder with the JavaScript
    // registry: it is told of every eviction, which the core's index cannot do.
    this._customDelegate = delegate !== undefined && delegate !== this;
    if (
      this._customDelegate &&
      this._policy &&
      !this._memoryCache &&
      !this._indexRunning
    ) {
      this.openRegistry(this._policy, true);
    }
    this._memoryCache?.delegate && (this._memoryCache.delegate = delegate);
  }

  // - MARK: The core's index owns the folder
  // Every call below goes to the core; JavaScript deletes nothing itself, and a
  // core that cannot be asked changes nothing and says so with a stable code.
  private async clearIndexed(): Promise<void> {
    // a poll sent before this is out of date about every video
    this._rustRemovedAt.set('', ++this._rustSequence);
    this._sessionTask?.cancelAllTask();
    const names = await clearRustIndex();
    if (!names) {
      throw indexUnavailable();
    }
    this._segmentTotalLengths.clear();
  }

  private async removeIndexed(url: string, key: string): Promise<void> {
    // the same order as ever: a download running for this video is dropped
    // before its files are
    bumpGeneration(key);
    this._sessionTask?.cancelTask(url);
    const owner = this.indexOwnerOf(url);
    this._rustRemovedAt.set(cacheKeyOfFile(owner), ++this._rustSequence);
    const names = await removeFromRustIndex(owner);
    if (!names) {
      throw indexUnavailable();
    }
    names.forEach((name) =>
      this._segmentTotalLengths.delete(this.cacheFolder + name)
    );
  }

  /** The owner of a video in the index: the name of its main file. */
  private indexOwnerOf(url: string): string {
    return this.fileNameOf(
      CacheKeyPolicy.filePathFor(url, this.cacheFolder, KEY_PREFIX)
    );
  }

  /**
   * Lists a file JavaScript verified under the video of `ownerUrl`. A call
   * with no index running does nothing: the file stays on the disk and is
   * adopted by name at the next start. Not for the JavaScript registry.
   */
  async registerIndexedFile(
    ownerUrl: string,
    path: string,
    bytes?: number
  ): Promise<void> {
    const name = cacheFileName(this.cacheFolder, path);
    if (!this._indexMode || !name) {
      return;
    }
    let size = bytes;
    if (size === undefined || !(size > 0)) {
      try {
        size = Number((await this._storage.getStatistic(path))?.size);
      } catch (_error) {
        return;
      }
    }
    await registerInRustIndex(this.indexOwnerOf(ownerUrl), [
      { name, bytes: size },
    ]);
  }

  /** Marks the video of `url` in use (or ends one mark) while JavaScript
   * downloads for it, so the index does not evict it. */
  holdIndexed(url: string, inUse: boolean): void {
    if (this._indexMode) {
      holdInRustIndex(this.indexOwnerOf(url), inUse);
    }
  }

  private indexPlan(): IndexPlan | undefined {
    if (this._engine === 'core' && this._coreConfig) {
      return coreIndexPlan(this._coreConfig.cache);
    }
    if (this._engine === 'legacy') {
      return undefined;
    }
    if (!this.rustPlayback || !rustCoreCanServe() || this._customDelegate) {
      return undefined;
    }
    return indexPlanOf(this._policy);
  }

  private deliverNotice(notice: RustIndexNotice) {
    if (deliveredNoticeIds.has(notice.id)) {
      return;
    }
    deliveredNoticeIds.add(notice.id);
    DeviceEventEmitter.emit(CACHE_INDEX_NOTICE_EVENT, {
      id: notice.id,
      code: notice.code,
      detail: notice.detail,
    });
  }

  private announceOwner(detail: 'core-index' | 'js-registry', reason?: string) {
    DeviceEventEmitter.emit(CACHE_INDEX_NOTICE_EVENT, {
      id: `mode-${++this._modeSequence}`,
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
  private chooseOwner(
    cycle: number,
    useRustCore: boolean
  ): boolean | Promise<boolean | undefined> {
    const plan = useRustCore ? this.indexPlan() : undefined;
    if (!plan) {
      return this.keepRegistry(
        useRustCore ? 'no built-in policy' : 'rustPlayback is off'
      );
    }
    return this.startIndex(cycle, plan);
  }

  private async startIndex(
    cycle: number,
    plan: IndexPlan
  ): Promise<boolean | undefined> {
    const started = await startRustIndex(
      this.cacheFolder,
      plan.policy,
      plan.capacity
    );
    if (cycle !== this._enableCycle) {
      return undefined;
    }
    if (!started.started && this._engine === 'core') {
      // no fallback to the JavaScript registry: the caller reports it
      this._indexMode = false;
      this._indexRunning = false;
      this._coreIndexFailure = started.reason;
      return false;
    }
    if (!started.started) {
      console.warn(
        `react-native-cache-video: the Rust core's cache index did not start (${started.reason}); the JavaScript registry keeps this cache folder for this start.`
      );
      return this.keepRegistry(`the index did not start: ${started.reason}`);
    }
    this._indexMode = true;
    this._indexRunning = true;
    this._indexKind = plan.policy;
    // JavaScript's registry steps down without a save: the old file stays
    this._memoryCache?.delegate && (this._memoryCache.delegate = undefined);
    this._memoryCache = undefined;
    this.announceOwner('core-index');
    started.notices.forEach((notice) => this.deliverNotice(notice));
    return true;
  }

  // The JavaScript registry owns the folder for this start (loaded by it).
  private keepRegistry(reason: string): false {
    if (this._indexRunning) {
      stopRustIndex();
    }
    this._indexMode = false;
    this._indexRunning = false;
    if (this._policy && !this._memoryCache) {
      this.openRegistry(this._policy, false);
    }
    this.announceOwner('js-registry', reason);
    return false;
  }

  // TASK-009 (UC-EvictCacheAsset step 4): branches on `entry.kind`, not the
  // old `isHLSUrl(key)` string sniff — `key` here is a normalized
  // CacheKeyPolicy hash, not a URL, so the old check silently never matched.
  // `media`: unlink the one file (today's shape, retargeted from a bare
  // `filePath` string to `entry.path`). `hls`: unlink the playlist AND every
  // segment together — the whole asset leaves in one eviction pass, never
  // partially (INV-01).
  //
  // UNBLOCKED (round-ledger D4): isEvictable(key)/bumpGeneration(key)
  // (TASK-005) now gate/precede eviction from the POLICY side
  // (MemoryCacheLFUSizePolicy.onEvict) — by the time didEvictHandler runs,
  // the candidate has already been confirmed evictable and its generation
  // already bumped (closing the eviction half of the no-resurrection
  // guard); this handler only unlinks whatever the policy already selected.
  async didEvictHandler(key: string, entry?: CacheEntry) {
    if (!key || !entry) {
      return;
    }

    if (entry.kind === 'hls') {
      // The core stops writing it first, and names what the index may not
      // list yet.
      const named = this._usingRustCore
        ? await this.cancelRustWrites(
            this.fileNameOf(entry.playlistPath),
            false
          )
        : [];
      await Promise.all([
        this._storage.unlinkFile(entry.playlistPath),
        ...entry.segmentPaths.map((segmentPath) =>
          this._storage.unlinkFile(segmentPath)
        ),
      ]);
      // TASK-006 (UC-RangedCacheHitContentRange step 6, INV-05): the GC
      // tie-in — every segment path this eviction removes from disk also
      // loses its SegmentTotalLengthRecord entry, so the side map never
      // accumulates stale per-segment totals for files that no longer
      // exist. A path with no recorded total is a no-op Map#delete, not a
      // crash (TASK-006 empty-state AC).
      entry.segmentPaths.forEach((segmentPath) => {
        this._segmentTotalLengths.delete(segmentPath);
      });
      if (named.length) {
        await this.unlinkIfThere(named.map((name) => this.cacheFolder + name));
      }
    } else {
      await this._storage.unlinkFile(entry.path);
    }
  }

  // TASK-004 (AssetRegistryRepository#load): version-gated read — an
  // absent file, a parse error, AND a present-but-wrong/missing `version`
  // field all resolve to an empty registry, NEVER a throw (contract Error
  // Cases table). Only the last of those three (a real, parsed document
  // whose version isn't the current one — including today's v1 shape, which
  // has no `version` field at all) is a genuine "upgrade": it fires
  // RegistryUpgraded and sweeps the now-orphaned files under the cache
  // bucket root once. A missing file or corrupt JSON is just a cold start —
  // nothing was ever validly persisted, so there is nothing to sweep.
  private async loadCacheFromStorage(): Promise<{
    version: number;
    entries: Map<string, CacheEntry>;
  }> {
    const jsonStr = await this._storage.read(
      this.localFileUrl,
      this.fileEncodingFormat
    );

    if (!jsonStr) {
      // file missing (first run) — never throws
      this._segmentTotalLengths = new Map();
      return { version: 0, entries: new Map() };
    }

    let parsed: any;
    try {
      parsed = JSON.parse(jsonStr);
    } catch (error) {
      // corrupt/unparsable JSON — never throws, never repaired-in-place
      this._segmentTotalLengths = new Map();
      return { version: 0, entries: new Map() };
    }

    if (!parsed || parsed.version !== REGISTRY_VERSION) {
      // v1 (untagged) or any other non-current version — discard wholesale,
      // one-time prefix-scoped orphan sweep (RH5: not a full-disk scan).
      const swept = await this._storage.sweepOrphans(this.cacheFolder);
      DeviceEventEmitter.emit(REGISTRY_UPGRADED_EVENT, {
        sweptCount: swept.swept.length,
        bytesReclaimed: swept.bytesReclaimed,
      });
      // TASK-006: an old/untagged document has no side-map section — hydrate
      // empty, exactly like the discarded entries above.
      this._segmentTotalLengths = new Map();
      return { version: 0, entries: new Map() };
    }

    // version === 2 — hydrate the in-memory registry normally.
    this._memoryCache?.load(jsonStr);
    const entries = new Map<string, CacheEntry>(
      (this._memoryCache?.export().lruCachedLocalFiles ?? []) as Array<
        [string, CacheEntry]
      >
    );
    // TASK-006: hydrate the side map from its own top-level section — a v2
    // document written before this task simply has no `segmentTotalLengths`
    // key, so this yields an empty map (side-map lookups on it are
    // `undefined`, never a throw).
    this._segmentTotalLengths = new Map(
      Object.entries(
        (parsed.segmentTotalLengths ?? {}) as SegmentTotalLengthRecord
      )
    );
    return { version: REGISTRY_VERSION, entries };
  }

  // TASK-004 (AssetRegistryRepository#save): the on-disk document always
  // carries `version: 2` — today's `Object.assign(memoryCache, {})` wrote no
  // version tag at all (the confirmed gap this closes).
  private saveCacheToStorage() {
    if (this._memoryCache) {
      //
      const memoryCache = this._memoryCache.export();
      // TASK-006: side-map section, sibling to `entries`/`lruCachedLocalFiles`
      // — additive, no REGISTRY_VERSION bump.
      const segmentTotalLengths: SegmentTotalLengthRecord = Object.fromEntries(
        this._segmentTotalLengths
      );
      const jsonObj = Object.assign(memoryCache, {
        version: REGISTRY_VERSION,
        segmentTotalLengths,
      });
      const jsonStr = JSON.stringify(jsonObj);

      return this._storage.write(
        this.localFileUrl,
        jsonStr,
        this.fileEncodingFormat
      );
    }

    return Promise.resolve();
  }

  // END: MemoryCache section

  // - MARK: PreCache section
  async preCacheForList(urls: string[]) {
    await this._preCache?.preCacheForList(urls);
  }

  async preCacheFor(url: string) {
    return await this._preCache?.preCacheFor(url);
  }

  // Round-ledger D7: thin public passthrough to TASK-011/012's
  // PrefetchWindow.setActiveWindow, making usePrefetch's already-wired,
  // already-tested call (src/Hooks/usePrefetch.ts, TASK-013) LIVE against
  // the real CacheManager instead of degrading to its documented
  // feature-detected no-op. `_preCache` stays typed to the narrower
  // `PreCacheInterface` (no `prefetchWindow` member) — the concrete
  // instance is always a `PreCacheProvider` (see the constructor above), so
  // the cast here is safe; `?.` keeps this a no-op if it's ever swapped for
  // a `PreCacheInterface` implementation without a `prefetchWindow`.
  setActiveWindow(
    urls: string[],
    currentIndex: number,
    opts?: SetActiveWindowOpts
  ): PrefetchWindowChangedPayload | undefined {
    return (
      this._preCache as PreCacheProvider
    )?.prefetchWindow?.setActiveWindow(urls, currentIndex, opts);
  }
  // END: PreCache section

  // - MARK: PreCacheDelegate
  async onCachingPlaylistSource(forUrl: string, data: any, folder: string) {
    const key = CacheKeyPolicy.keyFor(forUrl);
    const cacheKeyStr = CacheKeyPolicy.filePathFor(forUrl, folder, KEY_PREFIX);

    if (this._indexMode) {
      // verified and on the disk (or to be written): the index lists it
      if (data && data !== SIGNAL_NOT_DOWNLOAD_ACTION) {
        await this._storage.write(cacheKeyStr, data);
      }
      await this.registerIndexedFile(forUrl, cacheKeyStr);
      return;
    }

    if (data === SIGNAL_NOT_DOWNLOAD_ACTION) {
      // this fetch from exist check
      // silently save to cache
      // because it pre-cache
      this._memoryCache?.syncCache(key, this.toMediaEntry(cacheKeyStr));
    } else {
      // this download and need manually save
      // new file downloaded
      if (data) {
        await this._storage.write(cacheKeyStr, data);
      }

      this.putCachedFile(forUrl, this.cacheFolder);
    }
  }

  // Consistency note: `_memoryCache` is now keyed by `CacheKeyPolicy.keyFor`
  // (not the raw url), matching putCachedFile/getCachedFile — `contain` must
  // hash `forKey` the same way or membership checks silently mismatch.
  contain(forKey: string) {
    const key = CacheKeyPolicy.keyFor(forKey);
    return this._memoryCache ? this._memoryCache?.has(key) : false;
  }

  existsFile(forKey: string) {
    return this._storage.existsFile(forKey);
  }
  // END: PreCacheDelegate

  // - MARK: BridgeServer
  /**
   * Start the bridge server and reflect the NATIVE truth in serverState:
   * 'ready' only after the native start promise resolved with a bound port,
   * retrying up to MAX_START_RETRIES total attempts on fresh random ports,
   * 'failed' (+ ServerStartFailed notification) after the last rejection
   * (UC-StartCacheServer steps 2-6).
   */
  async enableBridgeServer(port: number): Promise<void> {
    const cycle = ++this._enableCycle;
    this._stoppedByBackground = false;
    this.setServerState({ status: 'starting', port: null });
    const core = this._engine === 'core';
    const useRustCore =
      core ||
      (this._engine === undefined && this.rustPlayback && rustCoreCanServe());
    if (core && this._configFailure) {
      throw this.failCore(this._configFailure);
    }
    // one server at a time: the choice may differ from the last enable
    if (useRustCore !== this._usingRustCore) {
      this.stopServer();
      this._usingRustCore = useRustCore;
    }
    // Once per manager: the bridge server keeps its callbacks across stop, so
    // registering on every enable would handle each request once more per
    // foreground.
    if (!useRustCore && !this._handlersRegistered) {
      this._handlersRegistered = true;
      this.addRequestHandlers();
    }
    // Who decides what the folder keeps, for this start: the core's index, or
    // the JavaScript registry.
    let indexed = this.chooseOwner(cycle, useRustCore);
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
      : this.loadCacheFromStorage().catch(() => {});
    if (core && !indexed) {
      throw this.failCore(
        coreError(
          'CORE_INIT_FAILED',
          `the Rust core's cache index did not start (${
            this._coreIndexFailure ?? 'unknown'
          })`
        )
      );
    }
    if (useRustCore && !indexed) {
      // The core needs the index's totals before it serves a kept part.
      await loading;
      if (cycle !== this._enableCycle) {
        return;
      }
      saveRustCoreTotals(this.cacheFolder, this._segmentTotalLengths);
    }

    const attemptedPorts: number[] = [];
    let attemptPort = port;
    let lastError: unknown;
    let started: { port: number; secret?: string } | undefined;

    for (let attempt = 1; attempt <= MAX_START_RETRIES; attempt++) {
      attemptedPorts.push(attemptPort);
      try {
        const server: { port: number; secret?: string } = useRustCore
          ? await startRustCore(attemptPort, this.cacheFolder)
          : { port: await this._bridgeServer.listen(attemptPort) };
        if (cycle !== this._enableCycle) {
          // stale success of a cancelled cycle (disable already ran) — ignore
          return;
        }
        started = server;
        break;
      } catch (error) {
        if (cycle !== this._enableCycle) {
          // stale failure of a cancelled cycle — ignore, don't touch state
          return;
        }
        lastError = error;
        // stop any half-started native server before the next attempt
        this.stopServer();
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
          await this.startCoreSession();
        } catch (error) {
          if (cycle !== this._enableCycle) {
            return;
          }
          this.stopServer();
          throw this.failCore(error);
        }
        if (cycle !== this._enableCycle) {
          return;
        }
      }
      // before 'ready': its listeners ask for the address at once
      this._proxySecret = started.secret;
      this.setServerState({ status: 'ready', port: started.port });
      if (useRustCore) {
        this.watchRustCore(cycle);
      }
      if (core) {
        // a change made before the core ran, and the state the new serve has
        this.pushAppState().catch(() => {});
      }
      return;
    }

    if (core) {
      throw this.failCore(lastError);
    }
    this.setServerState({ status: 'failed', port: null });
    DeviceEventEmitter.emit(SERVER_START_FAILED_EVENT, {
      reason: lastError instanceof Error ? lastError.message : `${lastError}`,
      attempts: MAX_START_RETRIES,
    });
    throw lastError;
  }

  // - MARK: The core as the engine
  /** The state and the event of a core that could not run; returns the error. */
  private failCore(cause: unknown): CoreError {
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
    this.setServerState({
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

  private async startCoreSession(): Promise<void> {
    const config = this._coreConfig;
    if (!config) {
      return;
    }
    this._handledRequests = [];
    this._logLost = 0;
    this._appStateSent = undefined;
    if (config.clearOnStart) {
      await clearInCore();
    }
    await sendCoreConfig(config, { serving: true, indexing: true });
  }

  /** What the app handed to `configure`, checked, with the engine it picks. */
  async configure(config: CoreConfig): Promise<void> {
    // Nothing is kept until every check has passed.
    const parsed = parseCoreConfig(config);
    const engine = parsed.legacyJsProxy ? 'legacy' : 'core';
    const status = this._serverState.status;
    if (
      this._engine !== undefined &&
      this._engine !== engine &&
      (status === 'starting' || status === 'ready')
    ) {
      throw coreError(
        'ENGINE_CONFLICT',
        `configure: the ${this._engine} engine is running; stop it before choosing the ${engine} engine`,
        { field: 'legacyJsProxy' }
      );
    }
    if (engine === 'legacy') {
      this._engine = 'legacy';
      this._configFailure = undefined;
      this._coreConfig = undefined;
      this.rustPlayback = false;
      this.warnLegacy(parsed);
      const { delegate, urlKeyExtractor } = parsed.legacyOptions;
      if (
        typeof delegate === 'object' &&
        delegate !== null &&
        typeof (delegate as MemoryCacheDelegate<any>).didEvictHandler ===
          'function'
      ) {
        this.setMemoryCacheDelegate(delegate as MemoryCacheDelegate<any>);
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
      this._engine = 'core';
      this._coreConfig = undefined;
      this._configFailure = failure;
      DeviceEventEmitter.emit(CORE_ERROR_EVENT, {
        code: failure.code,
        message: failure.message,
      });
      throw error;
    }
    const serving = this._serverState.status === 'ready';
    // The core refuses a value the guards allowed: thrown with its field, and
    // the configuration in force stays the last good one.
    await sendCoreConfig(parsed, {
      serving,
      indexing: serving && this._indexRunning,
    });
    const before = this._coreConfig && coreIndexPlan(this._coreConfig.cache);
    this._configFailure = undefined;
    this._engine = 'core';
    this._coreConfig = parsed;
    this.rustPlayback = true;
    if (serving && this._indexRunning && before) {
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
  reportAppState(state: 'active' | 'background'): void {
    this._appInBackground = state === 'background';
    this.pushAppState().catch(() => {});
  }

  private async pushAppState(): Promise<void> {
    if (this._appStatePushing) {
      return;
    }
    this._appStatePushing = true;
    try {
      while (
        this._engine === 'core' &&
        this._coreConfig &&
        this._serverState.status === 'ready' &&
        this._appStateSent !== this._appInBackground
      ) {
        const wanted = this._appInBackground;
        try {
          await sendAppStateToCore(wanted);
          this._appStateSent = wanted;
        } catch (error) {
          this.emitCoreLog({
            level: 'warn',
            event: 'app_state_failed',
            background: wanted,
            message: (error as Error).message,
          });
          return;
        }
      }
    } finally {
      this._appStatePushing = false;
    }
  }

  private warnLegacy(parsed: ParsedCoreConfig) {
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

  private emitCoreLog(event: CoreLogInput) {
    const logging = this._coreConfig?.logging;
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
  private async handleCorePoll(poll: RustCorePoll): Promise<void> {
    const config = this._coreConfig;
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
      if (poll.log.lost > this._logLost) {
        this._logLost = poll.log.lost;
        this.emitCoreLog({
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
        this.emitCoreLog({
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
      !this._handledRequests.includes(request.id)
    ) {
      this._handledRequests = [...this._handledRequests.slice(-49), request.id];
      // Not awaited: a policy that is slow, or never answers, must not stop the
      // next poll. The core gives up on it after `evictionTimeoutMs`, and a
      // late answer is refused and logged as `eviction_reply_dropped`.
      answerEviction(request, config.cache.chooseVictims, (event) =>
        this.emitCoreLog(event)
      ).catch(() => {});
    }
  }

  private requireCore(): void {
    if (this._engine !== 'core' || !this._coreConfig) {
      throw coreError(
        'NOT_CONFIGURED',
        'the Rust core is not configured: call configure() first'
      );
    }
  }

  /** The cache key of `url`, and the key rule that shaped it. */
  async explainKey(url: string): Promise<CoreExplainedKey> {
    this.requireCore();
    return explainKeyInCore(url);
  }

  /** Every cached video, the one used longest ago first. */
  async dump(): Promise<CoreDumpEntry[]> {
    this.requireCore();
    return dumpCore();
  }

  /** The totals of the cache and of the prefetch. */
  async status(): Promise<CoreStatus> {
    this.requireCore();
    return statusOfCore();
  }

  /** Deletes the video with `key`, as `dump` lists it: `false` when unknown. */
  async remove(key: string): Promise<boolean> {
    this.requireCore();
    return removeKeyInCore(key);
  }

  /** Deletes every cached video; resolves with the number of files. */
  async clear(): Promise<number> {
    this.requireCore();
    return clearInCore();
  }

  /** Prefetches the first videos of `urls`; how many the core took. */
  async prefetch(urls: string[]): Promise<number> {
    this.requireCore();
    return prefetchInCore(urls);
  }

  /**
   * Stop the bridge server. `cause: 'backgrounded'` is passed by the
   * provider's app-backgrounded branch so the next reverseProxyURL fallback
   * can name APP_BACKGROUNDED; any other stop resets that marker.
   */
  disableBridgeServer(cause?: 'backgrounded') {
    // invalidate any in-flight start: its late result must be ignored (RH4)
    this._enableCycle++;
    this._stoppedByBackground = cause === 'backgrounded';
    this.setServerState({ status: 'idle', port: null });
    this.stopServer();
    //
    this._preCache?.cancelCachingList();
    this._sessionTask?.cancelAllTask();
    //
    this.saveCacheToStorage();
    this.unwatchRustCore();
    // The index writes itself once more. Until the next start the folder has
    // no owner that can be asked: a call that needs it says so.
    if (this._indexRunning) {
      this._indexRunning = false;
      stopRustIndex();
    }
    // What the core wrote last is listed and saved too. With no index here the
    // reports stay in the core for the next manager.
    if (this._usingRustCore && this._memoryCache) {
      this.syncRustCore()
        .then(() => this.saveCacheToStorage())
        .catch(() => {});
    }
  }

  // - MARK: Rust core bookkeeping: the core writes, this index lists.
  private watchRustCore(cycle: number) {
    clearTimeout(this._rustPollTimer);
    const timer = setTimeout(async () => {
      await this.syncRustCore().catch(() => {});
      if (cycle === this._enableCycle && this._serverState.status === 'ready') {
        this.watchRustCore(cycle);
      }
    }, RUST_POLL_MS);
    // under Node a waiting poll must not keep the process alive
    (timer as { unref?: () => void }).unref?.();
    this._rustPollTimer = timer;
  }

  private unwatchRustCore() {
    clearTimeout(this._rustPollTimer);
    this.holdRustDownloads([]);
  }

  private async syncRustCore(): Promise<void> {
    const cycle = this._enableCycle;
    const sent = ++this._rustSequence;
    const poll = await pollRustCore();
    if (!poll) {
      return;
    }
    const current =
      cycle === this._enableCycle && this._serverState.status === 'ready';
    // before the reports: listing one must not evict a video being fetched
    if (current) {
      this.holdRustDownloads(poll.busy.map(cacheKeyOfFile));
    }
    poll.reports.forEach((report) => this.applyRustReport(report, sent));
    if (current && this._engine === 'core') {
      await this.handleCorePoll(poll);
    }
    // the core stopped without being told to
    if (current && poll.port !== this._serverState.port) {
      this.unwatchRustCore();
      this.setServerState({ status: 'failed', port: null });
    }
  }

  private holdRustDownloads(keys: string[]) {
    const busy = new Set(keys);
    busy.forEach((key) => {
      if (!this._rustBusy.has(key)) {
        setDownloading(key, true);
      }
    });
    this._rustBusy.forEach((key) => {
      if (!busy.has(key)) {
        setDownloading(key, false);
      }
    });
    this._rustBusy = busy;
  }

  private applyRustReport(report: RustCoreReport, sent: number) {
    if (report.kind === 'notice') {
      this.deliverNotice(report);
      return;
    }
    if (report.kind === 'evicted') {
      // the index took the video out and deleted its files: a download of it
      // that is still running must not list it again
      bumpGeneration(cacheKeyOfFile(report.owner));
      report.files.forEach((name) =>
        this._segmentTotalLengths.delete(this.cacheFolder + name)
      );
      return;
    }
    const key = cacheKeyOfFile(
      report.kind === 'playlist' ? report.file : report.owner
    );
    const removedAt = Math.max(
      this._rustRemovedAt.get(key) ?? 0,
      this._rustRemovedAt.get('') ?? 0
    );
    if (removedAt > sent) {
      return;
    }
    const path = this.cacheFolder + report.file;
    if (this._indexMode) {
      // The core lists what it wrote: the status is all JavaScript takes.
      if (report.kind === 'playlist') {
        this.emitCacheStatus(key, report.status);
      }
      return;
    }
    if (report.kind === 'playlist') {
      this.emitCacheStatus(key, report.status);
      if (report.bytes !== undefined) {
        this.registerHlsOwner(key, path, report.bytes);
      }
      return;
    }
    this.registerSegmentUnderOwner(key, path, report.bytes);
    if (report.total !== undefined) {
      this._segmentTotalLengths.set(path, report.total);
    }
  }

  // The native call is made before this returns, so every later poll is
  // answered after the core has dropped the video.
  private cancelRustWrites(
    playlistFile: string,
    listed: boolean
  ): Promise<string[]> {
    this._rustRemovedAt.set(
      playlistFile && cacheKeyOfFile(playlistFile),
      ++this._rustSequence
    );
    return cancelInRustCore(playlistFile, listed);
  }

  private fileNameOf(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
  }

  private async unlinkIfThere(paths: string[]): Promise<void> {
    await Promise.all(
      paths.map(async (path) => {
        this._segmentTotalLengths.delete(path);
        try {
          await this._storage.unlinkFile(path);
        } catch (_error) {
          // named, but never written or already deleted
        }
      })
    );
  }

  // The files the core named for a removed video, and the entries of the
  // playlists among them (the variants of a removed master).
  private async deleteRustFiles(names: string[]): Promise<void> {
    for (const name of names) {
      const key = cacheKeyOfFile(name);
      if (!name.endsWith('.m3u8') || !this.registryKeys().includes(key)) {
        continue;
      }
      const entry = this._memoryCache?.get(key);
      if (entry?.kind === 'hls') {
        this._memoryCache?.syncCache(key);
        await this.unlinkIfThere(entry.segmentPaths);
      }
    }
    await this.unlinkIfThere(names.map((name) => this.cacheFolder + name));
  }
  // END: Rust core bookkeeping

  private stopServer() {
    if (!this._usingRustCore) {
      this._bridgeServer?.stop();
      return;
    }
    try {
      stopRustCore();
    } catch (_error) {
      // a binary without the method never started it either
    }
  }

  /**
   * UC-ResolvePlaybackUrl (issue #8): ALWAYS returns a playable string — the
   * cache-proxied URL when the server is ready and the URL is a proxyable HLS
   * playlist, otherwise the ORIGINAL url plus exactly ONE console warning
   * naming the actual cause (INV-01/INV-02; the generic "invalid url or
   * port" is retired). Never throws, never returns null.
   */
  reverseProxyURL(forUrl: string): string {
    // 1. N8 guard: reached through the module-default context — no
    //    <CacheManagerProvider> is mounted above the caller.
    if (this.isDefaultContext) {
      return this.fallbackToOrigin(forUrl, 'PROVIDER_MISSING');
    }
    // 2. Only http(s) URLs can be proxied (non-string input degrades to the
    //    same defined fallback — TS-REQ-url-missing, no crash).
    if (typeof forUrl !== 'string' || !/^https?:\/\//i.test(forUrl)) {
      return this.fallbackToOrigin(forUrl, 'INVALID_URL');
    }
    // 3. S1 read — every non-ready status names its cause.
    const { status, port } = this._serverState;
    if (status === 'failed') {
      return this.fallbackToOrigin(forUrl, 'SERVER_START_FAILED');
    }
    if (status !== 'ready') {
      return this.fallbackToOrigin(
        forUrl,
        this._stoppedByBackground ? 'APP_BACKGROUNDED' : 'SERVER_NOT_STARTED'
      );
    }
    // 4/5. ready: proxy HLS playlists; anything else — including an
    //      http-prefixed string the URL parser rejects — still returns the
    //      original url (INV-01: playback never breaks).
    try {
      if (!isHLSUrl(forUrl)) {
        // The Rust core also serves a plain MP4 file (REQ-26): the fragment
        // stays on the player's side, the query goes to the origin.
        if (this._engine === 'core' && isCorePlainVideoUrl(forUrl)) {
          return reverseProxyURL(
            forUrl.replace(/#.*$/, ''),
            port!,
            this._proxySecret
          );
        }
        return this.fallbackToOrigin(forUrl, 'UNSUPPORTED_URL');
      }
      return reverseProxyURL(forUrl, port!, this._proxySecret);
    } catch (_error) {
      return this.fallbackToOrigin(forUrl, 'INVALID_URL');
    }
  }

  // Every fallback is observable (ConsoleSurface RULE-07): exactly one
  // reasoned warning per fallback event, then the original url unchanged —
  // no code path returns the origin URL silently (INV-02).
  private fallbackToOrigin(forUrl: string, reason: FallbackReason): string {
    console.warn(FALLBACK_WARNINGS[reason]);
    return forUrl;
  }
  // ======= playlist parser
  private addRequestHandlers() {
    this._bridgeServer &&
      this._bridgeServer.get(
        '*',
        async (req: RequestInterface, res: ResponseInterface) => {
          const urlStr = getOriginURL(req.url, this.runningPort!);

          if (!urlStr) {
            return res.send(400, 'text/plain', 'Bad Request');
          }

          // R1/R10 — reject a malformed origin HERE, before any transport
          // touches it. Measured on an iOS simulator: `__hls_origin_url=%` and
          // `__hls_origin_url=not-a-url` both reached react-native-blob-util,
          // whose promise then NEVER SETTLED — so no handler ever called
          // respond(), the GCDWebServer completion block never fired, and the
          // request hung until the client timed out (8s+, no bytes). A hang is
          // worse than an error: the player has no way to recover. Every other
          // error path already answers fast (missing param 400, CDN 404,
          // unreachable host 500) — this closes the one that did not.
          if (!isAbsoluteHttpUrl(urlStr)) {
            return res.send(400, 'text/plain', 'Bad Request');
          }

          // KEY_NOT_DERIVED: no cache key → nothing fetched, nothing written.
          if (CacheKeyPolicy.normalizeCacheKey(urlStr).usedFailSafe) {
            return res.send(400, 'text/plain', 'Bad Request');
          }

          const filePath = CacheKeyPolicy.filePathFor(
            urlStr,
            this.cacheFolder,
            KEY_PREFIX
          );
          //
          const defaultHeaders = Object.assign({}, req?.headers ?? {});
          // eslint-disable-next-line dot-notation
          delete defaultHeaders['Host'];
          // android
          delete defaultHeaders.host;
          delete defaultHeaders['http-client-ip'];
          delete defaultHeaders['remote-addr'];
          //
          // console.log('====== addRequestHandlers: ', urlStr, defaultHeaders);
          //
          if (isHLSUrl(urlStr)) {
            this.addPlaylistHandler(urlStr, filePath, defaultHeaders, res);
            //
          } else {
            //
            this.addSegmentHandler(urlStr, filePath, defaultHeaders, res);
          }
        }
      );
  }

  // TASK-007 helpers (UC-IngestHlsPlaylist)
  private emitCacheStatus(key: string, status: CacheStatus) {
    DeviceEventEmitter.emit(CACHE_STATUS_EVENT, { key, status });
  }

  private static byteLengthOfBase64(base64Str: string): number {
    // matches util.ts#reverseProxyPlaylist's own inline `require('buffer')`
    // convention (avoids a top-level Buffer polyfill-timing dependency).
    const Buffer = require('buffer').Buffer;
    return Buffer.byteLength(base64Str, 'base64');
  }

  // Creates (or refreshes) the `hls` owner entry `addSegmentHandler` appends
  // to. `segmentPaths` starts empty and is left untouched on a re-ingest
  // (live playlists are polled repeatedly — re-adding the playlist's own
  // byte count on every poll would inflate `bytes` without bound), only
  // `playlistPath` is refreshed.
  private registerHlsOwner(
    key: string,
    playlistPath: string,
    playlistBytes: number
  ): void {
    const existing = this._memoryCache?.get(key);
    if (existing && existing.kind === 'hls') {
      this._memoryCache?.put(key, { ...existing, playlistPath });
      return;
    }

    const entry: CacheEntry = {
      kind: 'hls',
      playlistPath,
      segmentPaths: [],
      bytes: playlistBytes,
      generation: 0,
      pinCount: 0,
    };
    this._memoryCache?.put(key, entry);
  }

  // R9 offline fallback: serves the last verified playlist body for `key`
  // when the origin gave no usable playlist; otherwise `originStatus` when the
  // origin answered with a non-2xx one, else 502 ORIGIN_UNREACHABLE_NO_CACHE.
  // Always terminates the request (R10) — this is itself one of the
  // always-respond branches, never throws past this point.
  //
  // BUG-4 fix (r3-a2, DW-7/R9): the file on disk holds the RAW, un-rewritten
  // origin playlist text — by design, port-independent, since the bridge
  // server's port is ephemeral per session (BUG-1, r1-a2 port-range fix) and
  // `PrefetchWindow.registerPrefetchedPlaylist` (out of this scope's
  // substrate) writes to this IDENTICAL final path
  // (`CacheKeyPolicy.filePathFor`) in that same raw form. `addPlaylistHandler`
  // below now stores the same raw form for a played asset too, so this is
  // the ONE shared serve path for both cases: rewrite segment URIs to the
  // CURRENT running port via `reverseProxyPlaylist` — the exact transform
  // `addPlaylistHandler` runs on a fresh origin fetch — before ever sending
  // a cached-fallback body. Byte-equivalent to a fresh rewritten playlist
  // (same raw text + same port -> same output).
  private async respondWithCachedPlaylistOrError(
    key: string,
    forUrl: string,
    reverseRes: ResponseInterface,
    originStatus?: number
  ): Promise<void> {
    const entry = this._memoryCache?.get(key);

    if (entry && entry.kind === 'hls' && entry.playlistPath) {
      const exists = await this._storage.existsFile(entry.playlistPath);
      if (exists) {
        const rawText = await this._storage.read(entry.playlistPath, 'utf8');
        const Buffer = require('buffer').Buffer;
        const rawBase64 = Buffer.from(rawText, 'utf8').toString('base64');
        const port = this.runningPort!;
        const cachedBody = reverseProxyPlaylist(rawBase64, forUrl, port);
        this._lastHlsOwnerKey = key;
        this.emitCacheStatus(key, 'STALE-FALLBACK');
        reverseRes.sendRaw(200, HLS_CONTENT_TYPE, cachedBody);
        return;
      }
    }

    this.emitCacheStatus(key, 'MISS');
    if (originStatus !== undefined) {
      reverseRes.send(originStatus, 'text/plain', 'ORIGIN_ERROR');
      return;
    }
    reverseRes.send(502, 'text/plain', 'ORIGIN_UNREACHABLE_NO_CACHE');
  }

  // TASK-007 (UC-IngestHlsPlaylist): fetch → verified write (temp → verify →
  // atomic promote) → v2 registration → respond, OR offline fallback, OR a
  // mapped error — every path ends in reverseRes.send/json/html (R10;
  // closes the confirmed bare `throw error` gap with no response ever
  // sent).
  //
  // UNBLOCKED (round-ledger D4): CacheFileRepository.verifyAndPromote
  // (TASK-006) closes the temp-then-atomic-promote gap. `writeTemp` itself
  // is NOT used here — it downloads origin bytes STRAIGHT to disk with no
  // transform hook, and the fetch stays in-memory (unchanged) so only the
  // temp-write is new. The temp file is written as plain utf8 text so
  // `contentLength` — a self-computed value, not the origin's Content-Length
  // (which would describe a differently-encoded body) — matches
  // `stat(tempPath).size` exactly on a real device (utf8 byte count of ASCII
  // m3u8 text) AND under this repo's jest mock (which measures stored-string
  // length). `verifyAndPromote` still closes the no-resurrection guard (R4)
  // via the generation captured before the fetch started.
  //
  // BUG-4 fix (r3-a2, DW-7/R9): the persisted body is the RAW origin
  // playlist text, NOT the proxy-rewritten form — segment URIs are only
  // rewritten (`reverseProxyPlaylist`) transiently, for THIS response
  // (`playlistStr` below) and again at serve time for any later
  // cached-fallback serve (`respondWithCachedPlaylistOrError`). Storing raw
  // text keeps the cached file port-independent (the bridge server's port is
  // ephemeral per session) and matches
  // `PrefetchWindow.registerPrefetchedPlaylist`'s already-established raw
  // convention at the identical final path — one format on disk, one shared
  // rewrite-at-serve-time path, for both a played and a prefetch-only asset.
  private async addPlaylistHandler(
    forUrl: string,
    filePath: string,
    headers: any,
    reverseRes: ResponseInterface
  ) {
    const key = CacheKeyPolicy.keyFor(forUrl);
    // TASK-005: generation captured BEFORE the fetch starts — a promote that
    // lands after a concurrent evict/remove bumped `key`'s generation is
    // rejected by verifyAndPromote's checkPromote guard (no-resurrection).
    const generation = getGeneration(key);
    // Marked until this request settles: evicting `key` now would bump its
    // generation and discard the body being fetched.
    setDownloading(key, true);

    try {
      let fetchResult;
      try {
        fetchResult = await this._sessionTask.dataTask(forUrl, { headers });
      } catch (fetchError) {
        // origin fetch threw (network/timeout) — same as an explicit `error`
        return await this.respondWithCachedPlaylistOrError(
          key,
          forUrl,
          reverseRes
        );
      }

      const { data, error, ...response } = fetchResult;
      if (error) {
        return await this.respondWithCachedPlaylistOrError(
          key,
          forUrl,
          reverseRes
        );
      }

      // dataTask resolves for any HTTP status. A non-2xx body is an error
      // page, not a playlist: it is never written, so a good cached copy
      // stays as it was (UC-OriginErrorRejection INV-01).
      const originStatus = response.respInfo?.status ?? 200;
      if (!isSuccessStatus(originStatus)) {
        return await this.respondWithCachedPlaylistOrError(
          key,
          forUrl,
          reverseRes,
          originStatus
        );
      }

      const port = this.runningPort!;
      const playlistStr = reverseProxyPlaylist(data, forUrl, port);
      const Buffer = require('buffer').Buffer;
      // BUG-4 fix (r3-a2): store the RAW origin text on disk, not the
      // rewritten form — `data` is the origin's own base64 body, decoded
      // verbatim. Port-independent by design (matches
      // `PrefetchWindow.registerPrefetchedPlaylist`'s already-established
      // raw-text convention at this SAME final path); the rewrite for THIS
      // response still happens above (`playlistStr`), and the rewrite for
      // any future cached-fallback serve happens at serve time in
      // `respondWithCachedPlaylistOrError`.
      const originText = Buffer.from(data, 'base64').toString('utf8');
      const contentLength = CacheManager.byteLengthOfBase64(data);
      const tempPath = tempCachePathFor(filePath);

      let finalPath: string | null;
      try {
        await this._storage.write(tempPath, originText, 'utf8');
        const promoteResult = await this._cacheFileRepo.verifyAndPromote(
          tempPath,
          contentLength,
          key,
          generation
        );
        finalPath = promoteResult.finalPath;
      } catch (writeError) {
        return reverseRes.send(500, 'text/plain', 'WRITE_FAILED');
      }

      if (finalPath === null) {
        // AssetDiscarded (size mismatch / stale generation) — DO NOT
        // register, fall through to the offline-fallback check (UC step
        // 4d/5): a previously cached playlist if one exists, else a mapped
        // error. Never a silent 200 with an unverified body.
        return await this.respondWithCachedPlaylistOrError(
          key,
          forUrl,
          reverseRes
        );
      }

      this._lastHlsOwnerKey = key;
      this.registerHlsOwner(key, finalPath, contentLength);
      this.emitCacheStatus(key, 'MISS');

      return reverseRes.sendRaw(
        originStatus,
        contentTypeOf(response.respInfo?.headers, HLS_CONTENT_TYPE),
        playlistStr
      );
    } catch (unexpectedError) {
      // R10: ANY other internal error still ends in a response — falls back
      // to a previously cached playlist when one exists, else a mapped error.
      if (reverseRes.closed !== true) {
        try {
          await this.respondWithCachedPlaylistOrError(key, forUrl, reverseRes);
        } catch (_fallbackError) {
          // last-resort guard: the fallback itself failed before sending —
          // still never leave the request hanging.
          reverseRes.send(500, 'text/plain', 'WRITE_FAILED');
        }
      }
    } finally {
      setDownloading(key, false);
    }
  }

  // TASK-008 (UC-IngestHlsSegment): owner lookup → verified write (temp →
  // verify → atomic promote) → append under the owner's CacheEntry
  // .segmentPaths/bytes → respond. Always ends in reverseRes.send (R10) —
  // the readStream callback runs its own try/catch since the outer try only
  // wraps its synchronous invocation.
  //
  // UNBLOCKED (round-ledger D4): segments need no URL-rewrite transform
  // (unlike the playlist), so this now uses `writeTemp` literally — a
  // native direct-to-disk download (no JS-side base64 round-trip), matching
  // `PreCacheProvider.prepareSourceMedia`'s already-proven pattern. The
  // temp file is read back as base64 (`systemStorage.read(path, 'base64')`)
  // BEFORE verifyAndPromote settles — TASK-008's own implementation note:
  // on a discard (size mismatch / stale generation), the player still gets
  // its bytes for THIS request, only the registration is skipped.
  private async addSegmentHandler(
    forUrl: string,
    filePath: string,
    headers: any,
    reverseRes: ResponseInterface
  ) {
    const systemStorage = this._storage;
    const absFilePath = absoluteFilePath(filePath, headers);
    const ownerKey = this._lastHlsOwnerKey;

    try {
      systemStorage.readStream(absFilePath, async (streamData, streamError) => {
        try {
          if (!streamError) {
            // BUG-2 fix (r2-a1): already on disk, but not necessarily
            // REGISTERED — a prefetched segment lands on disk without ever
            // going through this handler's registration branch below. If an
            // owner asset exists, register this path under it now (idempotent
            // — registerSegmentUnderOwner no-ops on an already-listed path,
            // so a genuine repeat request still does not double-count).
            if (ownerKey) {
              this.registerSegmentUnderOwner(
                ownerKey,
                absFilePath,
                CacheManager.byteLengthOfBase64(streamData)
              );
            }

            // TASK-007 (UC-RangedCacheHitContentRange steps 3-5): a total is
            // looked up the SAME way regardless of ownerKey/kind — undefined
            // whenever there is no owner, no recorded total, or the owner is
            // an `hls` entry with nothing on record for THIS segment's own
            // path (R3 fallback is what "undefined" already means, not a
            // separate branch). Only 206 + Content-Range when the CURRENT
            // request also carries a parseable Range header; a non-ranged
            // request or a malformed one never gets a fabricated 206.
            const recordedTotal = this.resolveRecordedTotal(
              ownerKey,
              absFilePath
            );
            const currentRange = parseCurrentRangeHeader(headers);
            if (recordedTotal !== undefined && currentRange) {
              return reverseRes.sendRaw(206, HLS_VIDEO_TYPE, streamData, {
                'Content-Range': `bytes ${currentRange.offset}-${currentRange.end}/${recordedTotal}`,
              });
            }
            return reverseRes.sendRaw(200, HLS_VIDEO_TYPE, streamData);
          }

          const owner = ownerKey ? this._memoryCache?.get(ownerKey) : undefined;
          if (!ownerKey || !owner) {
            // OWNER_ASSET_MISSING (defensive): a segment requested before
            // its playlist was ever ingested.
            return reverseRes.send(404, 'text/plain', 'OWNER_ASSET_MISSING');
          }

          // TASK-005: generation captured from the OWNER key (segments have
          // no registry entry of their own — a whole-asset eviction bumps
          // the owner's generation) BEFORE the download starts.
          //
          // BUG-1 fix (r2-a1): the promote-time CHECK must also key off
          // `ownerKey`, not a segment-local key — a segment's own generation
          // counter is never bumped anywhere (only owner-level keys are
          // bumped, by removeCachedVideo/eviction), so comparing against it
          // could never detect a removal that happened mid-download. Both
          // `writeTemp`'s downloading-mark and `verifyAndPromote`'s
          // checkPromote guard now use `ownerKey` throughout this
          // temp-write/verify window, so a remove/evict that bumps the
          // owner's generation while this segment is in flight is correctly
          // observed and the promote is discarded (no-resurrection, R4).
          const generation = getGeneration(ownerKey);

          let tempPath: string;
          let contentLength: number | null;
          let rawBody: string;
          let originStatus: number;
          let originContentRange: string | undefined;
          try {
            // TASK-003 (UC-RangedSegmentCacheWrite): forward the request
            // headers (Range in particular) so writeTemp derives the same
            // range-suffixed path the read path already uses (INV-01), and
            // capture the origin's real status for the response below.
            const tempResult = await this._cacheFileRepo.writeTemp(
              forUrl,
              ownerKey,
              { headers }
            );
            tempPath = tempResult.tempPath;
            contentLength = tempResult.contentLength;
            originStatus = tempResult.status;
            originContentRange = tempResult.contentRange;
            rawBody = await systemStorage
              .read(tempPath, 'base64')
              .catch((readError: unknown) => {
                // verifyAndPromote will not run to release writeTemp's mark
                this._cacheFileRepo.releaseMark(tempResult.tempPath, ownerKey);
                throw readError;
              });
          } catch (fetchError) {
            return reverseRes.send(500, 'text/plain', 'SEGMENT_WRITE_FAILED');
          }

          // A partial answer to a range that names no part file (`bytes=0-`,
          // `bytes=-500`, several ranges, an unreadable one) is passed to the
          // player and nothing of it is kept: under the whole file's name it
          // would be taken for the file. A 200 to such a range is the whole
          // file and goes on as before.
          if (originStatus === 206 && hasUnnamedRange(headers)) {
            this._cacheFileRepo.releaseMark(tempPath, ownerKey);
            await systemStorage.unlinkFile(tempPath).catch(() => {});
            return reverseRes.sendRaw(
              originStatus,
              HLS_VIDEO_TYPE,
              rawBody,
              originContentRange
                ? { 'Content-Range': originContentRange }
                : undefined
            );
          }

          let promoteResult;
          try {
            // TASK-003 (UC-OriginErrorRejection): pass the origin's real
            // status so a non-2xx body (TASK-002's gate) is rejected before
            // it can be mistaken for verified media.
            promoteResult = await this._cacheFileRepo.verifyAndPromote(
              tempPath,
              contentLength,
              ownerKey,
              generation,
              originStatus
            );
          } catch (originError) {
            if (originError instanceof OriginStatusRejectedError) {
              // Non-2xx origin response passed through with its real
              // status, not synthesized as 500 — nothing was promoted.
              return reverseRes.send(
                originError.status,
                'text/plain',
                'ORIGIN_ERROR'
              );
            }
            return reverseRes.send(500, 'text/plain', 'SEGMENT_WRITE_FAILED');
          }

          // UC-RangedSegmentCacheWrite Step 7 (0.5.0): thread the origin's
          // Content-Range back to the player alongside its status. Without it
          // a 206 is unusable — a player that asked for a range and gets a 206
          // with no Content-Range cannot place the bytes, so seeking breaks.
          // Only sent when the origin actually supplied one (i.e. a genuine
          // ranged response); a plain 200 keeps exactly its pre-0.5.0 headers.
          const rangeHeaders = originContentRange
            ? { 'Content-Range': originContentRange }
            : undefined;

          if (promoteResult.finalPath === null) {
            // AssetDiscarded — the player still needs its bytes for THIS
            // request now; only the registration under the owner is
            // skipped (per TASK-008's implementation note).
            return reverseRes.sendRaw(
              originStatus,
              HLS_VIDEO_TYPE,
              rawBody,
              rangeHeaders
            );
          }

          this.registerSegmentUnderOwner(
            ownerKey,
            promoteResult.finalPath,
            CacheManager.byteLengthOfBase64(rawBody)
          );

          // TASK-005/TASK-006 (UC-RangedCacheHitContentRange steps 1-2): a
          // ranged or unranged origin MISS just promoted successfully — stop
          // discarding the total it observed. `kind: 'media'` persists
          // directly on the owning entry (unambiguous, one entry per URL);
          // `kind: 'hls'` persists in the per-segment side map, keyed by
          // THIS segment's own `absFilePath` — never on the shared owner
          // entry (two segments of one playlist hold two different totals).
          const observedTotal = totalLengthFromWriteTemp(
            contentLength,
            originContentRange
          );
          if (observedTotal !== undefined) {
            if (owner.kind === 'media') {
              this._memoryCache?.put(ownerKey, {
                ...owner,
                totalLength: observedTotal,
              });
            } else {
              this._segmentTotalLengths.set(absFilePath, observedTotal);
            }
          }

          return reverseRes.sendRaw(
            originStatus,
            HLS_VIDEO_TYPE,
            rawBody,
            rangeHeaders
          );
        } catch (innerError) {
          if (reverseRes.closed !== true) {
            reverseRes.send(500, 'text/plain', 'SEGMENT_WRITE_FAILED');
          }
        }
      });
    } catch (error) {
      if (reverseRes.closed !== true) {
        reverseRes.send(500, 'text/plain', 'SEGMENT_WRITE_FAILED');
      }
    }
  }

  // TASK-007 (UC-RangedCacheHitContentRange step 3b): one lookup, both
  // kinds — `undefined` for a missing owner (including no ownerKey at all,
  // TS-INV-04/R3), `CacheEntry.totalLength` for `kind: 'media'`, or the
  // per-segment side map keyed by `absFilePath` for `kind: 'hls'`. Never
  // branches on ownerKey PRESENCE as a separate code path — the hit branch
  // above calls this unconditionally and falls back to 200 uniformly
  // whenever it resolves undefined.
  private resolveRecordedTotal(
    ownerKey: string | undefined,
    absFilePath: string
  ): number | undefined {
    if (!ownerKey) {
      return undefined;
    }
    const owner = this._memoryCache?.get(ownerKey);
    if (!owner) {
      return undefined;
    }
    return owner.kind === 'media'
      ? owner.totalLength
      : this._segmentTotalLengths.get(absFilePath);
  }

  // Appends `segmentPath` to the owner's segmentPaths and accumulates its
  // bytes — skipped (no double count) if this exact path is already
  // registered under the owner (boundary AC).
  private registerSegmentUnderOwner(
    ownerKey: string,
    segmentPath: string,
    bytes: number
  ): void {
    const owner = this._memoryCache?.get(ownerKey);
    if (!owner || owner.kind !== 'hls') {
      return;
    }
    if (owner.segmentPaths.includes(segmentPath)) {
      return;
    }

    const updated: CacheEntry = {
      ...owner,
      segmentPaths: [...owner.segmentPaths, segmentPath],
      bytes: owner.bytes + bytes,
    };
    this._memoryCache?.put(ownerKey, updated);
  }
}
