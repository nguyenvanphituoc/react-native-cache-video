import { DeviceEventEmitter } from 'react-native';
import type {
  CacheEntry,
  MemoryCacheDelegate,
  MemoryCacheInterface,
  MemoryCachePolicyInterface,
  PreCacheInterface,
  SessionTaskInterface,
} from '../types/type';
import { FileBucket, type FileSystemManager } from '../Libs/fileSystem';
import type { BridgeServer } from '../Libs/httpProxy';
import type { CacheFileRepository } from '../Libs/verifiedWrite';
import {
  newCorePrefetch,
  type CoreError,
  type CorePrefetch,
  type ParsedCoreConfig,
  type RustIndexPolicy,
} from '../Libs/rustCore';
import { HLS_CACHING_RESTART, KEY_PREFIX } from '../Utils/constants';
import { publishServerState, type ServerState } from './readiness';

/**
 * The one mutable record every collaborator of the cache manager works on.
 * The facade creates it, owns it and hands it to each function that needs it:
 * no collaborator keeps module-level state of its own.
 */
export interface ManagerState {
  sessionTask: SessionTaskInterface;
  storage: FileSystemManager;
  bridgeServer: BridgeServer;
  preCache: PreCacheInterface;
  // TASK-006/007/008: shares this manager's own sessionTask/storage
  // instances (not fresh defaults) — verifyAndPromote/writeTemp must see the
  // SAME mocked/instrumented storage+session objects tests and callers
  // already operate on.
  cacheFileRepo: CacheFileRepository;
  /** The facade itself: the registry's eviction delegate. */
  delegate: MemoryCacheDelegate<any>;
  // S1: single server-lifecycle truth, driven ONLY by the settled native
  // start/stop result (UC-StartCacheServer INV-01).
  serverState: ServerState;
  // Enable-cycle token: results settling for a superseded cycle are ignored
  // (RH4 churn guard — UC-StartCacheServer INV-04).
  enableCycle: number;
  handlersRegistered: boolean;
  // True iff the last disable was the app-backgrounded stop (provider's
  // !isForeground branch) — lets reverseProxyURL name APP_BACKGROUNDED
  // instead of the generic not-started cause (UC-ResolvePlaybackUrl step 3).
  stoppedByBackground: boolean;
  // TASK-004: generic swap — the registry now holds the full CacheEntry
  // (media path OR hls playlist+segments+bytes), not a bare path string.
  memoryCache?: MemoryCacheInterface<CacheEntry>;
  // TASK-008: which HLS asset owns the NEXT segment request (the most
  // recently served playlist).
  lastHlsOwnerKey?: string;
  // TASK-006 (UC-RangedCacheHitContentRange): per-segment total-length side
  // map for `kind: 'hls'` assets — keyed by the exact range-suffixed
  // `absoluteFilePath` string, never on the shared owner CacheEntry.
  segmentTotalLengths: Map<string, number>;
  // The provider's option: the Rust core downloads, saves and serves HLS.
  // Read at each enableBridgeServer.
  rustPlayback: boolean;
  // Which server the last enable chose, so that disable stops that one.
  usingRustCore: boolean;
  // What the proxy address must carry for the server that is ready: the Rust
  // core's secret of this start, nothing for the JavaScript proxy.
  proxySecret?: string;
  rustPollTimer?: ReturnType<typeof setTimeout>;
  // Orders polls and removals: what a poll sent before a removal brings back
  // about that video is out of date. `''` stands for every video.
  rustSequence: number;
  rustRemovedAt: Map<string, number>;
  // Keys marked as downloading because the core is fetching for them.
  rustBusy: Set<string>;
  // The policy the app handed to enableMemoryCache, and whether the app put a
  // delegate of its own on the registry: what the owner of the folder is
  // chosen from (see chooseOwner).
  policy?: MemoryCachePolicyInterface;
  customDelegate: boolean;
  // The core's index owns the folder (chosen at the last start). No JavaScript
  // registry exists then: it does not load, evict or write.
  indexMode: boolean;
  // The index is open: from its start until the server is disabled.
  indexRunning: boolean;
  indexKind?: RustIndexPolicy;
  modeSequence: number;
  // 'core' once a configure passed its checks; undefined when none did, and the
  // older `rustPlayback` option decides as before.
  engine?: 'core';
  // A configuration for the core is on its way: a child of the provider calls
  // before `configure` has set the engine.
  coreExpected: boolean;
  /** The window and the pre-cache addresses, for the core as engine. */
  corePrefetch: CorePrefetch;
  coreConfig?: ParsedCoreConfig;
  // Eviction requests the policy was already given, and the lost-events total
  // already told to onLog.
  handledRequests: number[];
  logLost: number;
  coreIndexFailure?: string;
  // The app's last state, and what the core was last told: the core forgets it
  // at each serve, and a change before the core runs is sent once it does.
  appInBackground: boolean;
  appStateSent?: boolean;
  appStatePushing: boolean;
  // Why the last configure could not load the core: a start fails with it.
  configFailure?: CoreError;
  // PROVIDER_MISSING was said: the default manager says it once.
  providerMissingWarned?: boolean;
}

export type ManagerParts = Pick<
  ManagerState,
  | 'sessionTask'
  | 'storage'
  | 'bridgeServer'
  | 'preCache'
  | 'cacheFileRepo'
  | 'delegate'
>;

export function createState(parts: ManagerParts): ManagerState {
  return {
    ...parts,
    serverState: { status: 'idle', port: null },
    enableCycle: 0,
    handlersRegistered: false,
    stoppedByBackground: false,
    segmentTotalLengths: new Map(),
    rustPlayback: false,
    usingRustCore: false,
    rustSequence: 0,
    rustRemovedAt: new Map(),
    rustBusy: new Set(),
    customDelegate: false,
    indexMode: false,
    indexRunning: false,
    modeSequence: 0,
    handledRequests: [],
    logLost: 0,
    appInBackground: false,
    appStatePushing: false,
    coreExpected: false,
    corePrefetch: newCorePrefetch(),
  };
}

/** The Rust core is the engine, or is about to be: every public call is its. */
export function usesCore(s: ManagerState): boolean {
  return s.engine === 'core' || (s.engine === undefined && s.coreExpected);
}

/** The core's caching server answers: the calls that live in it can be made. */
export function coreServes(s: ManagerState): boolean {
  return s.usingRustCore && s.serverState.status === 'ready';
}

export function coreMissing(s: ManagerState): boolean {
  return (
    (s.configFailure?.code ?? s.serverState.error?.code) === 'CORE_MISSING'
  );
}

/** The absolute cache directory. */
export function cacheFolder(s: ManagerState): string {
  return s.storage.getBucketFolder(FileBucket.cache);
}

/** Where the registry document lives. */
export function localFileUrl(s: ManagerState): string {
  return `${cacheFolder(s)}${KEY_PREFIX}`;
}

// Derived from S1: defined iff the native start confirmed the bind, so it
// can never be non-null outside 'ready'.
export function runningPort(s: ManagerState): number | undefined {
  return s.serverState.status === 'ready'
    ? s.serverState.port ?? undefined
    : undefined;
}

// Single S1 write path: keeps the instance state, the module-level
// readiness store and the legacy DeviceEventEmitter channel in agreement
// (UC-ObserveReadiness INV-02/INV-03). The legacy RNCV_HLS_CACHING_RESTART
// event fires when (and only when) the native start CONFIRMED a bind —
// never from a timer, never on failure.
export function setServerState(s: ManagerState, next: ServerState) {
  s.serverState = next;
  publishServerState(next);
  if (next.status === 'ready') {
    DeviceEventEmitter.emit(HLS_CACHING_RESTART, next.port);
  }
}

export function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}
