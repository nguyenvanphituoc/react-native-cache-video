import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  // The two folders the library keeps files in, as JSON {"cache","document"} (no
  // trailing slash). Synchronous: it is read before the server starts.
  fsDirs(): string;
  // Starts the Rust core's caching server on 127.0.0.1:`port` (0 takes any free
  // port), replacing any running one, and resolves with the bound port.
  // `cacheFolder` is an absolute path; `denylist` names the query parameters that
  // are not part of a cache key, one per line, each line ended. The server makes
  // a new secret at each start and answers 403 to a request whose
  // `__rncv_secret` parameter is not it. Rejects (code RUST_START_FAILED) for a
  // value that is not a port, when the port cannot be bound, and in an app built
  // without the core.
  rustServe(
    port: number,
    cacheFolder: string,
    denylist: string
  ): Promise<number>;
  // Resolves with the secret of the running Rust core server. Rejects (code
  // RUST_CALL_FAILED) when none runs, and in an app built without the core.
  rustSecret(): Promise<string>;
  // Stops the Rust core's server, if one runs.
  rustStop(): void;
  // What the caching server did since the last call, as the JSON
  // {"port":N,"busy":[…],"reports":[…]} (see src/Libs/rustCore/poll.ts); the port
  // is 0 when it no longer serves. Rejects (code RUST_CALL_FAILED) when the core
  // cannot say, and in an app built without it.
  rustPoll(): Promise<string>;
  // The core's cache index (rust/include/rncv_core.h, "The cache index"). It
  // decides what a cache folder keeps only when the app opens it; a video is
  // owned by the name of its main file. The two platforms answer the same.
  //
  // Opens the index of `folder` (absolute) with a policy (0 free, 1 count of
  // videos, 2 bytes) and its `capacity`, or with `owned` false closes any and
  // makes none. Resolves with the JSON {"code":0,"notices":[…]}, or
  // {"code":<negative>,"error":"<name>"} when no index runs (bad-limit,
  // unwritable, bad-argument). Rejects (code RUST_CALL_FAILED) when the core
  // cannot answer, and in an app built without it.
  rustIndexStart(
    folder: string,
    policy: number,
    capacity: number,
    owned: boolean
  ): Promise<string>;
  // Takes `owner` out of the index and deletes its files; resolves with the
  // JSON array of the names deleted. Rejects (RUST_CALL_FAILED) when no index
  // runs. `rustIndexClear` does so for every video.
  rustIndexRemove(owner: string): Promise<string>;
  rustIndexClear(): Promise<string>;
  // Changes the capacity of the running index. Resolves with 0, or a negative
  // code (-3: no index, -4: not a whole number above zero).
  rustIndexSetLimit(capacity: number): Promise<number>;
  // {"policy":…,"capacity":N,"entries":N,"files":N,"bytes":N}. Rejects when no
  // index runs.
  rustIndexStatus(): Promise<string>;
  // Writes the index once more and closes it.
  rustIndexStop(): void;
  // Loads and starts the core. Resolves true. Rejects with code CORE_MISSING
  // when the app was built without it and CORE_INIT_FAILED when it is there and
  // its start-up failed.
  rustInit(): Promise<boolean>;
  // Eviction by the developer's policy (rncv_core_eviction_*). Every call
  // resolves with the core's JSON ({"code":0,…} or a negative code) and rejects
  // (RUST_CALL_FAILED) for a missing, null or wrong-typed argument, and when the
  // core cannot answer; none ends the app.
  rustEvictionStart(timeoutMs: number): Promise<string>;
  /** `keys` is a JSON array of video keys that are never evicted. */
  rustEvictionProtect(keys: string): Promise<string>;
  rustEvictionStop(): void;
  // `victims` is a JSON array of keys.
  rustEvictionReply(requestId: number, victims: string): Promise<string>;
  // {"code":0,"entries":[{key,size,files,count,lastAccess,loose}]}.
  rustIndexDump(): Promise<string>;
  // `level`: off, error, warn, info or debug; `ringSize` 1 to 10000.
  rustLogConfigure(level: string, ringSize: number): Promise<string>;
  // Prefetch: the window (0 to 1000), the videos at once (1 to 16), and whether
  // it goes on in the background. The core forgets these at each serve.
  rustPrefetchConfigure(
    window: number,
    concurrency: number,
    background: boolean
  ): Promise<string>;
  // `addresses` is a JSON array of strings.
  rustPrefetch(addresses: string): Promise<string>;
  rustPrefetchAppState(background: boolean): Promise<string>;
  rustPrefetchStatus(): Promise<string>;
  // `rules` is a JSON array of key rules; `[]` puts none in force.
  rustKeyRules(rules: string): Promise<string>;
  // `rules` is a JSON array of {host, headers}; `[]` puts none in force.
  rustOriginHeaders(rules: string): Promise<string>;
  rustExplainKey(address: string): Promise<string>;
  // A video by its address (`rncv_core_lookup`, `rncv_core_remove_url`).
  rustLookup(address: string): Promise<string>;
  rustRemoveUrl(address: string): Promise<string>;
  // `addresses` is a JSON array of strings: the window, or videos besides it.
  rustPrefetchWindow(addresses: string): Promise<string>;
  rustPrefetchAdd(addresses: string): Promise<string>;
  // A whole number from 0, as text so that the core can refuse any other.
  rustPrefetchSegmentCount(count: string): Promise<string>;
  // JSON arrays: parameter names left out of every cache key, and the exact
  // hosts that may be asked on a private address.
  rustSigningParams(params: string): Promise<string>;
  rustAllowPrivateHosts(hosts: string): Promise<string>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('CacheVideoHttpProxy');
