package com.cachevideo

import android.util.Log
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule

// One thin entry per native method. The work sits in sibling files:
// ProxyServerHost (server and its request event), DownloadTransport (streamed
// downloads), RustCalls (how a Rust-core call settles its promise).
@ReactModule(name = CacheVideoHttpProxyModule.NAME)
class CacheVideoHttpProxyModule(private val reactContext: ReactApplicationContext) :
  NativeCacheVideoHttpProxySpec(reactContext), LifecycleEventListener {

  private val rust = RustCalls(reactContext.applicationContext)

  init {
    reactContext.addLifecycleEventListener(this)
  }

  // Matches the codegen spec `void start(double, String, Promise)` — the
  // generated spec class is a plain ReactContextBaseJavaModule, so this same
  // implementation serves both old and new architecture (spike-proven).
  override fun start(port: Double, serviceName: String, promise: Promise) {
    Log.d(NAME, "Initializing server...")
    ProxyServerHost.start(reactContext, port, promise)
  }

  override fun stop() {
    Log.d(NAME, "Stopping server...")

    ProxyServerHost.stop()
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
    ProxyServerHost.respond(requestId, code.toInt(), type, body, headersJson)
  }

  // See DownloadTransport. Contract:
  // shapeup/android-streamed-downloads/spec/contracts/android-download-transport.contract.md#Method-downloadToFile
  override fun downloadToFile(
    url: String,
    headersJson: String,
    destPath: String,
    requestId: String,
    promise: Promise
  ) {
    DownloadTransport.download(url, headersJson, destPath, requestId, promise)
  }

  override fun cancelDownload(requestId: String, promise: Promise) {
    DownloadTransport.cancel(requestId, promise)
  }

  // See FileSystemOps.
  override fun fsDirs(): String = FileSystemOps.dirs(reactContext)

  override fun fsStat(path: String, promise: Promise) = FileSystemOps.stat(path, promise)

  override fun fsList(path: String, promise: Promise) = FileSystemOps.list(path, promise)

  override fun fsMkdir(path: String, promise: Promise) = FileSystemOps.mkdir(path, promise)

  override fun fsRemove(path: String, promise: Promise) = FileSystemOps.remove(path, promise)

  override fun fsMove(from: String, to: String, promise: Promise) = FileSystemOps.move(from, to, promise)

  override fun fsCopy(from: String, to: String, promise: Promise) = FileSystemOps.copy(from, to, promise)

  override fun fsRead(path: String, encoding: String, promise: Promise) =
    FileSystemOps.read(path, encoding, promise)

  override fun fsWrite(path: String, content: String, encoding: String, promise: Promise) =
    FileSystemOps.write(path, content, encoding, promise)

  override fun rustStart(port: Double, promise: Promise) {
    rust.start(port, promise) { RustCore.start(it) }
  }

  // The strings of the Rust methods are declared nullable: JavaScript can pass
  // null, and a non-null Kotlin parameter turns that into an NPE that ends the
  // app. A value of another type is refused by React Native before it gets here.
  override fun rustServe(port: Double, cacheFolder: String?, denylist: String?, promise: Promise) {
    if (cacheFolder == null || denylist == null) {
      promise.reject("RUST_START_FAILED", "cacheFolder and denylist must be strings")
      return
    }
    rust.start(port, promise) { RustCore.serve(it, cacheFolder, denylist) }
  }

  override fun rustSecret(promise: Promise) {
    rust.call(promise) { RustCore.secret() }
  }

  override fun rustStop() {
    try {
      RustCore.stop()
    } catch (e: LinkageError) {
      Log.w(NAME, "rustStop: the Rust core is not in this build")
    }
  }

  override fun rustPoll(promise: Promise) {
    rust.call(promise) { RustCore.poll() }
  }

  override fun rustCancel(playlistFile: String?, listed: Boolean, promise: Promise) {
    if (playlistFile == null) {
      promise.reject("RUST_CALL_FAILED", "playlistFile must be a string")
      return
    }
    rust.call(promise) { RustCore.cancel(playlistFile, listed) }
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
    rust.call(promise) { RustCore.indexStart(folder, policy.toInt(), capacity, owned) }
  }

  override fun rustIndexRegister(owner: String?, files: String?, promise: Promise) {
    if (owner == null || files == null) {
      promise.reject("RUST_CALL_FAILED", "owner and files must be strings")
      return
    }
    rust.callCode(promise) { RustCore.indexRegister(owner, files) }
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
    rust.call(promise) { RustCore.indexRemove(owner) }
  }

  override fun rustIndexClear(promise: Promise) {
    rust.call(promise) { RustCore.indexClear() }
  }

  override fun rustIndexSetLimit(capacity: Double, promise: Promise) {
    rust.callCode(promise) { RustCore.indexSetLimit(capacity) }
  }

  override fun rustIndexStatus(promise: Promise) {
    rust.call(promise) { RustCore.indexStatus() }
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
    rust.init(promise)
  }

  // The methods below refuse a null, a missing or a wrong-typed argument with a
  // rejection. React Native turns a value of another type into an error before
  // it gets here; a null string arrives as null, so each string is nullable.
  override fun rustEvictionStart(timeoutMs: Double, promise: Promise) {
    rust.call(promise) { RustCore.evictionStart(timeoutMs) }
  }

  override fun rustEvictionProtect(keys: String?, promise: Promise) {
    if (keys == null) {
      promise.reject("RUST_CALL_FAILED", "keys must be a string")
      return
    }
    rust.call(promise) { RustCore.evictionProtect(keys) }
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
    rust.call(promise) { RustCore.evictionReply(requestId, victims) }
  }

  override fun rustIndexDump(promise: Promise) {
    rust.call(promise) { RustCore.indexDump() }
  }

  override fun rustLogConfigure(level: String?, ringSize: Double, promise: Promise) {
    if (level == null) {
      promise.reject("RUST_CALL_FAILED", "level must be a string")
      return
    }
    rust.call(promise) { RustCore.logConfigure(level, ringSize) }
  }

  override fun rustPrefetchConfigure(window: Double, concurrency: Double, background: Boolean, promise: Promise) {
    rust.call(promise) {
      RustCore.prefetchConfigure(window, concurrency, if (background) 1 else 0)
    }
  }

  override fun rustPrefetch(addresses: String?, promise: Promise) {
    if (addresses == null) {
      promise.reject("RUST_CALL_FAILED", "addresses must be a string")
      return
    }
    rust.call(promise) { RustCore.prefetch(addresses) }
  }

  override fun rustPrefetchAppState(background: Boolean, promise: Promise) {
    rust.call(promise) { RustCore.prefetchAppState(if (background) 1 else 0) }
  }

  override fun rustPrefetchStatus(promise: Promise) {
    rust.call(promise) { RustCore.prefetchStatus() }
  }

  override fun rustKeyRules(rules: String?, promise: Promise) {
    if (rules == null) {
      promise.reject("RUST_CALL_FAILED", "rules must be a string")
      return
    }
    rust.call(promise) { RustCore.keyRules(rules) }
  }

  override fun rustOriginHeaders(rules: String?, promise: Promise) {
    if (rules == null) {
      promise.reject("RUST_CALL_FAILED", "rules must be a string")
      return
    }
    rust.call(promise) { RustCore.originHeaders(rules) }
  }

  override fun rustExplainKey(address: String?, promise: Promise) {
    if (address == null) {
      promise.reject("RUST_CALL_FAILED", "address must be a string")
      return
    }
    rust.call(promise) { RustCore.explainKey(address) }
  }

  // Lambdas, not method references: the library is loaded inside the call, so
  // an app built without the core gets a rejection.
  override fun rustLookup(address: String?, promise: Promise) {
    rust.callWithText(address, "address", promise) { RustCore.lookup(it) }
  }

  override fun rustRemoveUrl(address: String?, promise: Promise) {
    rust.callWithText(address, "address", promise) { RustCore.removeUrl(it) }
  }

  override fun rustPrefetchWindow(addresses: String?, promise: Promise) {
    rust.callWithText(addresses, "addresses", promise) { RustCore.prefetchWindow(it) }
  }

  override fun rustPrefetchAdd(addresses: String?, promise: Promise) {
    rust.callWithText(addresses, "addresses", promise) { RustCore.prefetchAdd(it) }
  }

  override fun rustPrefetchSegmentCount(count: String?, promise: Promise) {
    rust.callWithText(count, "count", promise) { RustCore.prefetchSegmentCount(it) }
  }

  override fun rustSigningParams(params: String?, promise: Promise) {
    rust.callWithText(params, "params", promise) { RustCore.signingParams(it) }
  }

  override fun rustAllowPrivateHosts(hosts: String?, promise: Promise) {
    rust.callWithText(hosts, "hosts", promise) { RustCore.allowPrivateHosts(it) }
  }

  override fun onHostResume() {
  }

  override fun onHostPause() {
  }

  override fun onHostDestroy() {
    ProxyServerHost.stop()
  }

  companion object {
    const val NAME = "CacheVideoHttpProxy"
  }
}
