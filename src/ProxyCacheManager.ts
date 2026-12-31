import { lookupInCore, type CoreLookup } from './Libs/rustCore';
import type {
  SessionTaskInterface,
  PreCacheDelegate,
  MemoryCacheDelegate,
  PreCacheInterface,
  MemoryCachePolicyInterface,
  CacheEntry,
  CoreConfig,
} from './types/type';
import { FileBucket, FileSystemManager } from './Libs/fileSystem';
import { SimpleSessionProvider } from './Libs/session';
import type { Encoding } from './types/transport';
import { BridgeServer } from './Libs/httpProxy';
import { CacheFileRepository } from './Libs/verifiedWrite';
import type {
  CoreDumpEntry,
  CoreExplainedKey,
  CoreStatus,
} from './Libs/rustCore';
import { PreCacheProvider } from './Provider/PreCacheProvider';
import type {
  SetActiveWindowOpts,
  PrefetchWindowChangedPayload,
} from './Provider/PrefetchWindow';
import * as Core from './CacheManagerParts/coreSession';
import * as Handlers from './CacheManagerParts/requestHandlers';
import * as Index from './CacheManagerParts/indexOwner';
import * as Lifecycle from './CacheManagerParts/serverLifecycle';
import * as PreCacheHooks from './CacheManagerParts/preCacheDelegate';
import * as Registry from './CacheManagerParts/registry';
import * as Removal from './CacheManagerParts/removal';
import * as RustSync from './CacheManagerParts/rustSync';
import * as State from './CacheManagerParts/state';
import { playableUrl, playbackUrlFor } from './CacheManagerParts/playbackUrl';
import { addPlaylistHandler } from './CacheManagerParts/playlistHandler';
import { addSegmentHandler } from './CacheManagerParts/segmentHandler';
import type { ServerState } from './CacheManagerParts/readiness';

// The module's public surface: every name below was exported from this file
// before it was split into src/CacheManagerParts/.
export {
  getServerState,
  subscribeServerState,
  __resetServerStateForTests,
  type ServerState,
  type ServerStatus,
} from './CacheManagerParts/readiness';
export {
  REGISTRY_VERSION,
  REGISTRY_UPGRADED_EVENT,
} from './CacheManagerParts/registry';
export {
  CACHE_STATUS_EVENT,
  type CacheStatus,
} from './CacheManagerParts/hlsRegistry';
export {
  CACHE_INDEX_NOTICE_EVENT,
  CACHE_INDEX_UNAVAILABLE,
} from './CacheManagerParts/notices';
export { indexPlanOf } from './CacheManagerParts/indexOwner';
export { isAbsoluteHttpUrl } from './CacheManagerParts/requestHandlers';

/**
 * The facade of the cache: it owns one `ManagerState` and keeps the public
 * methods. Each responsibility lives in its own module of
 * src/CacheManagerParts/ and works on that state, never on the facade.
 */
export class CacheManager
  implements PreCacheDelegate, MemoryCacheDelegate<any>
{
  private readonly _state: State.ManagerState;
  // N8 provider-missing guard (issue #8, round-ledger D5): true ONLY on the
  // module-default context instance in useProxyCacheProvider — a non-breaking
  // marker (the default manager keeps working for consumers that rely on it),
  // so reverseProxyURL can name PROVIDER_MISSING as the fallback cause.
  isDefaultContext = false;

  constructor(
    serverName: string,
    devMode: boolean,
    _sessionTask: SessionTaskInterface = new SimpleSessionProvider(),
    _storage = new FileSystemManager()
  ) {
    const bridgeServer = new BridgeServer(serverName, devMode);
    const preCache = new PreCacheProvider(
      _storage.getBucketFolder(FileBucket.cache),
      _sessionTask
    );
    preCache.delegate = this;
    this._state = State.createState({
      sessionTask: _sessionTask,
      storage: _storage,
      bridgeServer,
      preCache,
      cacheFileRepo: new CacheFileRepository(_sessionTask, _storage),
      delegate: this,
    });
  }

  // The state the collaborators work on, under the names tests have read.
  protected get _sessionTask() {
    return this._state.sessionTask;
  }
  protected get _storage() {
    return this._state.storage;
  }
  protected get _bridgeServer() {
    return this._state.bridgeServer;
  }
  protected set _bridgeServer(value: BridgeServer) {
    this._state.bridgeServer = value;
  }
  protected get _preCache() {
    return this._state.preCache;
  }
  protected set _preCache(value: PreCacheInterface) {
    this._state.preCache = value;
  }
  protected get _memoryCache() {
    return this._state.memoryCache;
  }
  protected get _segmentTotalLengths() {
    return this._state.segmentTotalLengths;
  }
  protected get _lastHlsOwnerKey() {
    return this._state.lastHlsOwnerKey;
  }
  protected set _lastHlsOwnerKey(value: string | undefined) {
    this._state.lastHlsOwnerKey = value;
  }

  get memoryCache() {
    return this._state.memoryCache;
  }

  get sessionTask() {
    return this._state.sessionTask;
  }

  // The provider's option: the Rust core downloads, saves and serves HLS.
  // Read at each enableBridgeServer.
  get rustPlayback(): boolean {
    return this._state.rustPlayback;
  }

  set rustPlayback(value: boolean) {
    this._state.rustPlayback = value;
  }

  // Set by the provider while it renders: its children call before `configure`.
  set coreExpected(value: boolean) {
    this._state.coreExpected = value;
  }

  // Readable S1 (UC-StartCacheServer): consumers observe the server lifecycle
  // through this single state — never through optimistic flags.
  get serverState(): ServerState {
    return this._state.serverState;
  }

  protected setServerState(next: ServerState) {
    State.setServerState(this._state, next);
  }

  get localFileUrl(): string {
    return State.localFileUrl(this._state);
  }

  get fileEncodingFormat(): Encoding {
    return 'utf8';
  }

  get cacheFolder(): string {
    // absolute directory
    return State.cacheFolder(this._state);
  }

  // - MARK: CacheManager section
  protected putCachedFile(forKey: string, folder: string) {
    Registry.putCachedFile(this._state, forKey, folder);
  }

  getCachedFile(
    forKey: string,
    _folder: string = this.cacheFolder
  ): string | undefined {
    return Registry.getCachedFile(this._state, forKey);
  }

  async getCachedFileAsync(
    url: string,
    folder: string = this.cacheFolder
  ): Promise<string | undefined> {
    return Registry.getCachedFileAsync(this._state, url, folder);
  }

  // - MARK: MemoryCache section
  enableMemoryCache(cachePolicy: MemoryCachePolicyInterface) {
    Index.enableMemoryCache(this._state, cachePolicy);
  }

  disableMemoryCache() {
    Registry.disableMemoryCache(this._state);
  }

  clearMemoryCache(): void {
    this._state.memoryCache?.clear();
  }

  async clearCache(): Promise<void> {
    return Removal.clearCache(this._state);
  }

  async removeCachedVideo(url: string): Promise<void> {
    return Removal.removeCachedVideo(this._state, url);
  }

  setMemoryCacheDelegate(delegate?: MemoryCacheDelegate<any>) {
    Index.setMemoryCacheDelegate(this._state, delegate);
  }

  /** Lists a file JavaScript verified under the video of `ownerUrl`. */
  async registerIndexedFile(
    ownerUrl: string,
    path: string,
    bytes?: number
  ): Promise<void> {
    return Index.registerIndexedFile(this._state, ownerUrl, path, bytes);
  }

  /** Marks the video of `url` in use (or ends one mark) while JavaScript
   * downloads for it, so the index does not evict it. */
  holdIndexed(url: string, inUse: boolean): void {
    Index.holdIndexed(this._state, url, inUse);
  }

  async didEvictHandler(key: string, entry?: CacheEntry) {
    return Removal.didEvictHandler(this._state, key, entry);
  }

  protected loadCacheFromStorage() {
    return Registry.loadCacheFromStorage(this._state);
  }

  protected saveCacheToStorage() {
    return Registry.saveCacheToStorage(this._state);
  }

  // - MARK: PreCache section
  async preCacheForList(urls: string[]) {
    await PreCacheHooks.preCacheForList(this._state, urls);
  }

  async preCacheFor(url: string) {
    return await PreCacheHooks.preCacheFor(this._state, url);
  }

  // What usePrefetch calls as the list scrolls.
  setActiveWindow(
    urls: string[],
    currentIndex: number,
    opts?: SetActiveWindowOpts
  ): PrefetchWindowChangedPayload | undefined {
    return PreCacheHooks.setActiveWindow(this._state, urls, currentIndex, opts);
  }

  // - MARK: PreCacheDelegate
  async onCachingPlaylistSource(forUrl: string, data: any, folder: string) {
    return PreCacheHooks.onCachingPlaylistSource(
      this._state,
      forUrl,
      data,
      folder
    );
  }

  contain(forKey: string) {
    return PreCacheHooks.contain(this._state, forKey);
  }

  existsFile(forKey: string) {
    return this._state.storage.existsFile(forKey);
  }

  // - MARK: BridgeServer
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
  /** What the app handed to `configure`, checked, with the engine it picks. */
  async configure(config: CoreConfig): Promise<void> {
    return Core.configure(this._state, config);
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

  // Asks the Rust core what it wrote and lists it (also the poll's body).
  protected syncRustCore(): Promise<void> {
    return RustSync.syncRustCore(this._state);
  }

  // - MARK: The JavaScript proxy's request handlers (legacy engine)
  protected addRequestHandlers() {
    Handlers.addRequestHandlers(this._state);
  }

  protected async addPlaylistHandler(
    forUrl: string,
    filePath: string,
    headers: any,
    reverseRes: Parameters<typeof addPlaylistHandler>[4]
  ) {
    return addPlaylistHandler(
      this._state,
      forUrl,
      filePath,
      headers,
      reverseRes
    );
  }

  protected async addSegmentHandler(
    forUrl: string,
    filePath: string,
    headers: any,
    reverseRes: Parameters<typeof addSegmentHandler>[4]
  ) {
    return addSegmentHandler(
      this._state,
      forUrl,
      filePath,
      headers,
      reverseRes
    );
  }
}
