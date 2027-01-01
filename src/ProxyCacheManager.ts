import { lookupInCore, type CoreLookup } from './Libs/rustCore';
import type {
  CoreConfig,
  PrefetchWindowChangedPayload,
  SetActiveWindowOpts,
} from './types/type';
import type {
  CoreDumpEntry,
  CoreExplainedKey,
  CoreStatus,
} from './Libs/rustCore';
import * as Core from './CacheManagerParts/coreSession';
import * as Lifecycle from './CacheManagerParts/serverLifecycle';
import * as PreCache from './CacheManagerParts/preCacheDelegate';
import * as Removal from './CacheManagerParts/removal';
import * as RustSync from './CacheManagerParts/rustSync';
import * as State from './CacheManagerParts/state';
import {
  getCachedFileAsync,
  playableUrl,
  playbackUrlFor,
} from './CacheManagerParts/playbackUrl';
import type { ServerState } from './CacheManagerParts/readiness';

// The module's public surface.
export {
  getServerState,
  subscribeServerState,
  __resetServerStateForTests,
  type ServerState,
  type ServerStatus,
} from './CacheManagerParts/readiness';
export {
  CACHE_STATUS_EVENT,
  type CacheStatus,
  CACHE_INDEX_NOTICE_EVENT,
  CACHE_INDEX_UNAVAILABLE,
} from './CacheManagerParts/notices';

/**
 * The facade of the cache: it owns one `ManagerState` and keeps the public
 * methods. Each responsibility lives in its own module of
 * src/CacheManagerParts/ and works on that state, never on the facade.
 */
export class CacheManager {
  protected readonly _state: State.ManagerState = State.createState();
  // True ONLY on the module-default context instance in useProxyCacheProvider:
  // no provider is above the caller, so playback gets the origin address.
  isDefaultContext = false;

  // Neither value is read any more: they named the JavaScript proxy's server.
  constructor(_serverName?: string, _devMode?: boolean) {}

  // Readable S1 (UC-StartCacheServer): consumers observe the server lifecycle
  // through this single state — never through optimistic flags.
  get serverState(): ServerState {
    return this._state.serverState;
  }

  protected setServerState(next: ServerState) {
    State.setServerState(this._state, next);
  }

  get cacheFolder(): string {
    // absolute directory
    return State.cacheFolder();
  }

  // - MARK: CacheManager section
  async getCachedFileAsync(url: string): Promise<string | undefined> {
    return getCachedFileAsync(this._state, url);
  }

  async clearCache(): Promise<void> {
    return Removal.clearCache(this._state);
  }

  async removeCachedVideo(url: string): Promise<void> {
    return Removal.removeCachedVideo(this._state, url);
  }

  // - MARK: PreCache section
  async preCacheForList(urls: string[]) {
    await PreCache.preCacheForList(this._state, urls);
  }

  async preCacheFor(url: string) {
    return await PreCache.preCacheFor(this._state, url);
  }

  // What usePrefetch calls as the list scrolls.
  setActiveWindow(
    urls: string[],
    currentIndex: number,
    opts?: SetActiveWindowOpts
  ): PrefetchWindowChangedPayload | undefined {
    return PreCache.setActiveWindow(this._state, urls, currentIndex, opts);
  }

  // - MARK: The caching server
  async enableBridgeServer(port: number): Promise<void> {
    return Lifecycle.enableBridgeServer(this._state, port);
  }

  disableBridgeServer(cause?: 'backgrounded') {
    Lifecycle.disableBridgeServer(this._state, cause);
  }

  reverseProxyURL(forUrl: string): string {
    return playbackUrlFor(this._state, this.isDefaultContext, forUrl);
  }

  /** What the video hook plays for `url`, after waiting for the server. */
  playableUrlFor(url: string): Promise<string> {
    return playableUrl(this._state, this, url);
  }

  /** Whether the video at `url` is cached, under the key playback gives it. */
  lookup(url: string): Promise<CoreLookup> {
    return lookupInCore(url);
  }

  // - MARK: The core as the engine
  /** What the app handed to `configure`, checked; the Rust core runs it. It is
   * merged over the configuration in force, option by option within each
   * section; `replace`, as the provider's `config` property does, makes it the
   * whole configuration. */
  async configure(config: CoreConfig, replace?: boolean): Promise<void> {
    return Core.configure(this._state, config, replace);
  }

  /** The app went to the background or came back: the core is told. */
  reportAppState(state: 'active' | 'background'): void {
    Core.reportAppState(this._state, state);
  }

  /** The cache key of `url`, and the key rule that shaped it. */
  async explainKey(url: string): Promise<CoreExplainedKey> {
    return Core.explainKey(this._state, url);
  }

  /** Every cached video, the one used longest ago first. */
  async dump(): Promise<CoreDumpEntry[]> {
    return Core.dump(this._state);
  }

  /** The totals of the cache and of the prefetch. */
  async status(): Promise<CoreStatus> {
    return Core.coreStatus(this._state);
  }

  /** Deletes the video with `key`, as `dump` lists it: `false` when unknown. */
  async remove(key: string): Promise<boolean> {
    return Core.remove(this._state, key);
  }

  /** Deletes every cached video; resolves with the number of files. */
  async clear(): Promise<number> {
    return Core.clear(this._state);
  }

  /** Prefetches the first videos of `urls`; how many the core took. */
  async prefetch(urls: string[]): Promise<number> {
    return Core.prefetch(this._state, urls);
  }

  // Asks the Rust core what it did (also the poll's body).
  protected syncRustCore(): Promise<void> {
    return RustSync.syncRustCore(this._state);
  }
}
