package com.cachevideo

import android.util.Log
import com.cachevideo.httpServer.ProxyRequest
import com.cachevideo.httpServer.Server
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.modules.network.OkHttpClientProvider
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Request
import okhttp3.Response
import okio.buffer
import okio.sink
import org.json.JSONObject

@ReactModule(name = CacheVideoHttpProxyModule.NAME)
class CacheVideoHttpProxyModule(private val reactContext: ReactApplicationContext) :
  NativeCacheVideoHttpProxySpec(reactContext), LifecycleEventListener {

  init {
    reactContext.addLifecycleEventListener(this)
  }

  // Matches the codegen spec `void start(double, String, Promise)` — the
  // generated spec class is a plain ReactContextBaseJavaModule, so this same
  // implementation serves both old and new architecture (spike-proven).
  // Resolves with the bound port (NanoHTTPD binds synchronously) or rejects
  // PORT_BIND_FAILED with the IOException reason — never log-and-continue.
  override fun start(port: Double, serviceName: String, promise: Promise) {
    Log.d(NAME, "Initializing server...")

    // Retry choreography: a live instance is stopped first so a repeat start
    // on a fresh port can never silently no-op (issue #8 root).
    stopServer()

    val requestedPort = port.toInt()
    Companion.port = requestedPort
    server = Server(requestedPort) { request -> emitRequest(request) }
    try {
      server?.start()
      promise.resolve(requestedPort)
    } catch (e: IOException) {
      // release the half-started instance; NanoHTTPD.stop() is null-safe
      stopServer()
      promise.reject("PORT_BIND_FAILED", e.message ?: "failed to start server", e)
    }
  }

  private fun emitRequest(request: ProxyRequest) {
    val map = Arguments.createMap()
    map.putString("url", request.url)
    map.putString("type", request.type)
    map.putString("requestId", request.requestId)
    request.headers.forEach { (key, value) -> map.putString(key, value) }
    request.postData?.let { map.putString("postData", it) }
    reactContext.emitDeviceEvent(SERVER_EVENT_ID, map)
  }

  override fun stop() {
    Log.d(NAME, "Stopping server...")

    stopServer()
  }

  // type/body are declared nullable: JS passes the upstream Content-Type header
  // through verbatim, which is null when the origin serves lowercase header names
  // (HTTP/2). The original Java implementation accepted null silently; a non-null
  // Kotlin parameter turns that into an NPE that tears down the React instance.
  override fun respond(
    requestId: String,
    code: Double,
    type: String?,
    body: String?,
    headersJson: String?
  ) {
    server?.respond(requestId, code.toInt(), type, body, headersJson)
  }

  // Opens an OkHttp request for `url` with the forwarded `headersJson`, streams
  // the response body straight to `destPath` via an Okio file sink (constant
  // buffer size regardless of Content-Length — never held whole in memory,
  // INV-02), and resolves a JSON-encoded {status, headers, contentLength,
  // contentRange} string. The `Call` is tracked in `downloads`, keyed by
  // `requestId` (same key-space convention as `Server`'s NanoHTTPD `responses`
  // map, RH3), so `cancelDownload` can find and cancel it.
  //
  // Reuses RN's own shared OkHttpClientProvider singleton rather than building
  // a fresh OkHttpClient — the same choice react-native-blob-util's own
  // ReactNativeBlobUtilImpl already makes for this exact kind of streaming
  // download (`OkHttpClientProvider.getOkHttpClient()`), so this module adds
  // no second connection/thread pool app-wide (discovered-seed.md item 1).
  //
  // Non-2xx origin status still RESOLVES (mirrors blob-util's contract, R3);
  // only a transport/write failure or a concurrent cancelDownload rejects.
  // See shapeup/android-streamed-downloads/spec/contracts/android-download-transport.contract.md#Method-downloadToFile
  override fun downloadToFile(
    url: String,
    headersJson: String,
    destPath: String,
    requestId: String,
    promise: Promise
  ) {
    val call: Call
    try {
      val requestBuilder = Request.Builder().url(url)
      applyHeaders(requestBuilder, headersJson, requestId)
      call = OkHttpClientProvider.getOkHttpClient().newCall(requestBuilder.build())
    } catch (e: Exception) {
      // Never leave the promise unresolved (R10, same discipline as
      // Server.respond's own catch) — a malformed url is the only thing that
      // can throw synchronously here, before any Call exists to track.
      promise.reject("DOWNLOAD_FAILED", e.message ?: "downloadToFile failed for $requestId", e)
      return
    }
    downloads[requestId] = call

    call.enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) {
        downloads.remove(requestId)
        rejectForFailure(promise, call, requestId, e)
      }

      override fun onResponse(call: Call, response: Response) {
        try {
          response.use { res ->
            val body = res.body
              ?: throw IOException("downloadToFile: empty response body for $requestId")
            File(destPath).also { it.parentFile?.mkdirs() }
              .sink()
              .buffer()
              .use { sink -> sink.writeAll(body.source()) }
            promise.resolve(resultJson(res))
          }
        } catch (e: IOException) {
          rejectForFailure(promise, call, requestId, e)
        } finally {
          downloads.remove(requestId)
        }
      }
    })
  }

  // Cancels the tracked Call for `requestId`, aborting its streaming read so
  // `downloadToFile`'s own promise rejects. No tracked Call (already
  // completed/cancelled/never started) → resolves as a no-op, never rejects
  // (matches today's iOS/blob-util cancellation tolerance, R2).
  // See shapeup/android-streamed-downloads/spec/contracts/android-download-transport.contract.md#Method-cancelDownload
  override fun cancelDownload(requestId: String, promise: Promise) {
    downloads.remove(requestId)?.cancel()
    promise.resolve(null)
  }

  override fun rustStart(port: Double, promise: Promise) {
    startRustCore(port, promise) { RustCore.start(it) }
  }

  // The strings of the Rust methods are declared nullable: JavaScript can pass
  // null, and a non-null Kotlin parameter turns that into an NPE that ends the
  // app. A value of another type is refused by React Native before it gets here.
  override fun rustServe(port: Double, cacheFolder: String?, denylist: String?, promise: Promise) {
    if (cacheFolder == null || denylist == null) {
      promise.reject("RUST_START_FAILED", "cacheFolder and denylist must be strings")
      return
    }
    startRustCore(port, promise) { RustCore.serve(it, cacheFolder, denylist) }
  }

  override fun rustSecret(promise: Promise) {
    callRustCore(promise) { RustCore.secret() }
  }

  override fun rustStop() {
    try {
      RustCore.stop()
    } catch (e: LinkageError) {
      Log.w(NAME, "rustStop: the Rust core is not in this build")
    }
  }

  override fun rustPoll(promise: Promise) {
    callRustCore(promise) { RustCore.poll() }
  }

  override fun rustCancel(playlistFile: String?, listed: Boolean, promise: Promise) {
    if (playlistFile == null) {
      promise.reject("RUST_CALL_FAILED", "playlistFile must be a string")
      return
    }
    callRustCore(promise) { RustCore.cancel(playlistFile, listed) }
  }

  override fun rustSaveTotals(cacheFolder: String?, totals: String?) {
    if (cacheFolder == null || totals == null) {
      return
    }
    try {
      RustCore.saveTotals(cacheFolder, totals)
    } catch (e: LinkageError) {
      Log.w(NAME, "rustSaveTotals: the Rust core is not in this build")
    }
  }

  // The cache index. As above, the strings are nullable so that a null from
  // JavaScript is refused here and does not end the app, and a build without
  // the core is a rejection (a call that returns nothing: a log line).
  override fun rustIndexStart(folder: String?, policy: Double, capacity: Double, owned: Boolean, promise: Promise) {
    if (folder == null) {
      promise.reject("RUST_CALL_FAILED", "folder must be a string")
      return
    }
    if (policy % 1.0 != 0.0 || policy < 0 || policy > 2) {
      promise.reject("RUST_CALL_FAILED", "not a policy: $policy")
      return
    }
    callRustCore(promise) { RustCore.indexStart(folder, policy.toInt(), capacity, owned) }
  }

  override fun rustIndexRegister(owner: String?, files: String?, promise: Promise) {
    if (owner == null || files == null) {
      promise.reject("RUST_CALL_FAILED", "owner and files must be strings")
      return
    }
    callRustCoreCode(promise) { RustCore.indexRegister(owner, files) }
  }

  override fun rustIndexMark(owner: String?) {
    if (owner == null) {
      return
    }
    try {
      RustCore.indexMark(owner)
    } catch (e: LinkageError) {
      Log.w(NAME, "rustIndexMark: the Rust core is not in this build")
    }
  }

  override fun rustIndexRelease(owner: String?) {
    if (owner == null) {
      return
    }
    try {
      RustCore.indexRelease(owner)
    } catch (e: LinkageError) {
      Log.w(NAME, "rustIndexRelease: the Rust core is not in this build")
    }
  }

  override fun rustIndexRemove(owner: String?, promise: Promise) {
    if (owner == null) {
      promise.reject("RUST_CALL_FAILED", "owner must be a string")
      return
    }
    callRustCore(promise) { RustCore.indexRemove(owner) }
  }

  override fun rustIndexClear(promise: Promise) {
    callRustCore(promise) { RustCore.indexClear() }
  }

  override fun rustIndexSetLimit(capacity: Double, promise: Promise) {
    callRustCoreCode(promise) { RustCore.indexSetLimit(capacity) }
  }

  override fun rustIndexStatus(promise: Promise) {
    callRustCore(promise) { RustCore.indexStatus() }
  }

  override fun rustIndexStop() {
    try {
      RustCore.indexStop()
    } catch (e: LinkageError) {
      Log.w(NAME, "rustIndexStop: the Rust core is not in this build")
    }
  }

  // Loads the core and starts its certificate verifier. CORE_MISSING for a
  // build without the library, CORE_INIT_FAILED when the start-up failed.
  override fun rustInit(promise: Promise) {
    try {
      if (RustCore.init(reactContext.applicationContext)) {
        promise.resolve(true)
      } else {
        promise.reject("CORE_INIT_FAILED", "the Rust core did not start")
      }
    } catch (e: LinkageError) {
      promise.reject("CORE_MISSING", "the Rust core is not in this build", e)
    }
  }

  // The methods below refuse a null, a missing or a wrong-typed argument with a
  // rejection. React Native turns a value of another type into an error before
  // it gets here; a null string arrives as null, so each string is nullable.
  override fun rustEvictionStart(timeoutMs: Double, promise: Promise) {
    callRustCore(promise) { RustCore.evictionStart(timeoutMs) }
  }

  override fun rustEvictionProtect(keys: String?, promise: Promise) {
    if (keys == null) {
      promise.reject("RUST_CALL_FAILED", "keys must be a string")
      return
    }
    callRustCore(promise) { RustCore.evictionProtect(keys) }
  }

  override fun rustEvictionStop() {
    try {
      RustCore.evictionStop()
    } catch (e: LinkageError) {
      Log.w(NAME, "rustEvictionStop: the Rust core is not in this build")
    }
  }

  override fun rustEvictionReply(requestId: Double, victims: String?, promise: Promise) {
    if (victims == null) {
      promise.reject("RUST_CALL_FAILED", "victims must be a string")
      return
    }
    callRustCore(promise) { RustCore.evictionReply(requestId, victims) }
  }

  override fun rustIndexDump(promise: Promise) {
    callRustCore(promise) { RustCore.indexDump() }
  }

  override fun rustLogConfigure(level: String?, ringSize: Double, promise: Promise) {
    if (level == null) {
      promise.reject("RUST_CALL_FAILED", "level must be a string")
      return
    }
    callRustCore(promise) { RustCore.logConfigure(level, ringSize) }
  }

  override fun rustPrefetchConfigure(window: Double, concurrency: Double, background: Boolean, promise: Promise) {
    callRustCore(promise) {
      RustCore.prefetchConfigure(window, concurrency, if (background) 1 else 0)
    }
  }

  override fun rustPrefetch(addresses: String?, promise: Promise) {
    if (addresses == null) {
      promise.reject("RUST_CALL_FAILED", "addresses must be a string")
      return
    }
    callRustCore(promise) { RustCore.prefetch(addresses) }
  }

  override fun rustPrefetchAppState(background: Boolean, promise: Promise) {
    callRustCore(promise) { RustCore.prefetchAppState(if (background) 1 else 0) }
  }

  override fun rustPrefetchStatus(promise: Promise) {
    callRustCore(promise) { RustCore.prefetchStatus() }
  }

  override fun rustKeyRules(rules: String?, promise: Promise) {
    if (rules == null) {
      promise.reject("RUST_CALL_FAILED", "rules must be a string")
      return
    }
    callRustCore(promise) { RustCore.keyRules(rules) }
  }

  override fun rustExplainKey(address: String?, promise: Promise) {
    if (address == null) {
      promise.reject("RUST_CALL_FAILED", "address must be a string")
      return
    }
    callRustCore(promise) { RustCore.explainKey(address) }
  }

  private fun callRustCoreCode(promise: Promise, call: () -> Int) {
    try {
      promise.resolve(call())
    } catch (e: LinkageError) {
      promise.reject("RUST_CALL_FAILED", "the Rust core is not in this build", e)
    }
  }

  private fun callRustCore(promise: Promise, call: () -> String?) {
    try {
      val answer = call()
      if (answer == null) {
        promise.reject("RUST_CALL_FAILED", "the Rust core did not answer")
      } else {
        promise.resolve(answer)
      }
    } catch (e: LinkageError) {
      promise.reject("RUST_CALL_FAILED", "the Rust core is not in this build", e)
    } catch (e: RuntimeException) {
      // a call that goes wrong inside is a rejection, never the end of the app
      promise.reject("RUST_CALL_FAILED", "the Rust core call failed", e)
    }
  }

  private fun startRustCore(port: Double, promise: Promise, start: (Int) -> Int) {
    if (port % 1.0 != 0.0 || port < 0 || port > 65535) {
      promise.reject("RUST_START_FAILED", "not a port: $port")
      return
    }
    try {
      // A verifier that did not start is reported by each request.
      RustCore.init(reactContext.applicationContext)
      val bound = start(port.toInt())
      if (bound < 0) {
        promise.reject("RUST_START_FAILED", "the Rust server did not start (code $bound)")
      } else {
        promise.resolve(bound)
      }
    } catch (e: LinkageError) {
      promise.reject("RUST_START_FAILED", "the Rust core is not in this build", e)
    }
  }

  private fun applyHeaders(builder: Request.Builder, headersJson: String, requestId: String) {
    if (headersJson.isBlank() || headersJson == "{}") {
      return
    }
    try {
      val json = JSONObject(headersJson)
      json.keys().forEach { key ->
        if (!json.isNull(key)) {
          builder.addHeader(key, json.optString(key))
        }
      }
    } catch (e: Exception) {
      Log.w(NAME, "downloadToFile: ignoring malformed headersJson for $requestId: $e")
    }
  }

  private fun rejectForFailure(promise: Promise, call: Call, requestId: String, e: IOException) {
    if (call.isCanceled()) {
      promise.reject("DOWNLOAD_CANCELLED", "downloadToFile cancelled for $requestId", e)
    } else {
      promise.reject("DOWNLOAD_FAILED", e.message ?: "downloadToFile failed for $requestId", e)
    }
  }

  // Preserves whatever header casing/shape the origin sent — the same
  // casing/shape contract contentLengthOf/contentRangeOf (verifiedWrite.ts /
  // PreCacheProvider.ts) already scan case-insensitively for blob-util's
  // respInfo.headers (discovered-seed.md item 3).
  private fun resultJson(response: Response): String {
    val headers = JSONObject()
    for (name in response.headers.names()) {
      headers.put(name, response.headers[name])
    }
    val result = JSONObject()
    result.put("status", response.code)
    result.put("headers", headers)
    result.put("contentLength", response.header("Content-Length")?.toLongOrNull() ?: JSONObject.NULL)
    result.put("contentRange", response.header("Content-Range") ?: JSONObject.NULL)
    return result.toString()
  }

  override fun onHostResume() {
  }

  override fun onHostPause() {
  }

  override fun onHostDestroy() {
    stopServer()
  }

  private fun stopServer() {
    if (server != null) {
      server?.stop()
      server = null
      port = 0
    }
  }

  companion object {
    const val NAME = "CacheVideoHttpProxy"
    private const val SERVER_EVENT_ID = "httpServerResponseReceived"

    // Shared across instances, matching the original Java static fields
    private var port: Int = 0
    private var server: Server? = null

    // In-flight downloadToFile Calls, keyed by requestId — same key-space
    // convention as Server's NanoHTTPD `responses` map (RH3). Written from the
    // calling thread and read/removed from OkHttp's callback thread, so this
    // must be a thread-safe map.
    private val downloads: MutableMap<String, Call> = ConcurrentHashMap()
  }
}
