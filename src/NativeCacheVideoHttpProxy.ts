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
  // Starts a Rust core server that keeps nothing on 127.0.0.1:`port` (0 takes
  // any free port), replacing one of that kind, and resolves with the bound
  // port. While the caching server of `rustServe` runs, it stays and its port
  // is resolved. Rejects (code RUST_START_FAILED) for a value that is not a
  // port, when the port cannot be bound, and in an app built without the core.
  // A request names its origin the same way as for the JavaScript proxy; see
  // rust/src/server.rs.
  rustStart(port: number): Promise<number>;
  // Starts the Rust core's caching server, replacing any running one, and
  // resolves or rejects as `rustStart` does. `cacheFolder` is an absolute path;
  // `denylist` names the query parameters that are not part of a cache key, one
  // per line, each line ended.
  rustServe(
    port: number,
    cacheFolder: string,
    denylist: string
  ): Promise<number>;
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
}

export default TurboModuleRegistry.getEnforcing<Spec>('CacheVideoHttpProxy');
