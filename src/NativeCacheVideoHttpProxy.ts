import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  // Resolves with the actually-bound port on successful native bind;
  // rejects (code PORT_BIND_FAILED) with the native failure reason otherwise.
  // See shapeup/fix-core-caching-bugs/spec/contracts/native-start.contract.md
  start(port: number, serviceName: string): Promise<number>;
  stop(): void;
  // `headersJson` (optional, added 0.5.0): a JSON object of additional response
  // headers, e.g. {"Content-Range":"bytes 0-1023/272412"}. Carried as a STRING
  // rather than a codegen object type deliberately — the existing nullable
  // `type`/`body` strings are a proven shape in this module across both
  // platforms, and a string needs no new codegen mapping, so an old JS caller
  // passing four arguments keeps working unchanged.
  respond(
    requestId: string,
    code: number,
    type: string,
    body: string,
    headersJson?: string
  ): void;
  // Streams an OkHttp response for `url` directly to `destPath` via Okio's file
  // sink (constant-size buffer, never held whole in memory). `headersJson` uses
  // the same JSON-encoded-string convention as `respond`'s fifth argument —
  // deliberately not a new codegen object type. Resolves a JSON-encoded string:
  // {status, headers, contentLength, contentRange}. Non-2xx origin status still
  // RESOLVES (mirrors blob-util's existing contract); IOException/socket error
  // mid-stream, a write failure to destPath, or a concurrent cancelDownload for
  // the same requestId all REJECT.
  // See shapeup/android-streamed-downloads/spec/contracts/android-download-transport.contract.md#Method-downloadToFile
  downloadToFile(
    url: string,
    headersJson: string,
    destPath: string,
    requestId: string
  ): Promise<string>;
  // Cancels the tracked OkHttp Call for `requestId`, aborting its streaming
  // read so the corresponding `downloadToFile` promise rejects. Resolves as a
  // no-op (never rejects) when `requestId` has no tracked in-flight Call —
  // already completed, already cancelled, or never started.
  // See shapeup/android-streamed-downloads/spec/contracts/android-download-transport.contract.md#Method-cancelDownload
  cancelDownload(requestId: string): Promise<void>;
  // File system, the same on both platforms (LIBRARY-04). A path is absolute; a
  // leading `file://` is accepted and ignored. A failure rejects with code
  // FS_NOT_FOUND (nothing at the path) or FS_FAILED.
  //
  // The two folders the library keeps files in, as JSON {"cache","document"} (no
  // trailing slash). Synchronous: it is read once, before any file is touched.
  fsDirs(): string;
  // {"type":"file"|"directory","size":N,"path","filename","lastModified":ms}.
  // Rejects FS_NOT_FOUND when nothing is there.
  fsStat(path: string): Promise<string>;
  // The stat objects of a folder's direct children, as a JSON array. Rejects
  // FS_NOT_FOUND when nothing is at the path; FS_FAILED for a file or an
  // unreadable folder.
  fsList(path: string): Promise<string>;
  // Creates the folder and any missing parent; resolves when it already exists.
  fsMkdir(path: string): Promise<void>;
  // Deletes a file, or a folder with all it holds; resolves when nothing is there.
  fsRemove(path: string): Promise<void>;
  // Renames `from` to `to`, replacing what is at `to`, creating its folder. One
  // rename within a volume, so a crash never leaves half a file at `to`.
  fsMove(from: string, to: string): Promise<void>;
  // Copies a file to `to`, replacing what is there. Rejects FS_NOT_FOUND.
  fsCopy(from: string, to: string): Promise<void>;
  // The whole file as `encoding` ("base64" or "utf8"). Rejects FS_NOT_FOUND.
  fsRead(path: string, encoding: string): Promise<string>;
  // Writes `content` (read as `encoding`), creating the folder and replacing the file.
  fsWrite(path: string, content: string, encoding: string): Promise<void>;
  // Starts a Rust core server that keeps nothing on 127.0.0.1:`port` (0 takes
  // any free port), replacing one of that kind, and resolves with the bound
  // port. While the caching server of `rustServe` runs, it stays and its port
  // is resolved. Rejects (code RUST_START_FAILED) for a value that is not a
  // port, when the port cannot be bound, and in an app built without the core.
  // A request names its origin the same way as for the JavaScript proxy and
  // carries the secret of `rustSecret`; see rust/src/server.rs.
  rustStart(port: number): Promise<number>;
  // Starts the Rust core's caching server, replacing any running one, and
  // resolves or rejects as `rustStart` does. `cacheFolder` is an absolute path;
  // `denylist` names the query parameters that are not part of a cache key, one
  // per line, each line ended. That server makes a new secret at each start and
  // answers 403 to a request whose `__rncv_secret` parameter is not it.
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
  // {"port":N,"busy":[…],"reports":[…]} (see src/Libs/rustCore.ts); the port is
  // 0 when it no longer serves. Rejects (code RUST_CALL_FAILED) when the core
  // cannot say, and in an app built without it.
  rustPoll(): Promise<string>;
  // Stops all writing for the video whose playlist file is named `playlistFile`
  // (empty: every video), with `listed` also for the playlists it lists, and
  // resolves with the JSON array of its file names. Nothing more of it is
  // written until its playlist is asked for again. Rejects as `rustPoll` does.
  rustCancel(playlistFile: string, listed: boolean): Promise<string>;
  // Hands the core the length of the whole resource for parts kept earlier in
  // `cacheFolder`: one "<total>\t<file name>\n" per part.
  rustSaveTotals(cacheFolder: string, totals: string): void;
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
  // Lists files JavaScript verified under `owner`: one
  // "<bytes>\t<total or empty>\t<file name>\n" per file. Resolves with how many
  // were indexed, or a negative code (-3: no index runs). Rejects as above.
  rustIndexRegister(owner: string, files: string): Promise<number>;
  // Marks `owner` in use until as many `rustIndexRelease` calls were made.
  rustIndexMark(owner: string): void;
  rustIndexRelease(owner: string): void;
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
