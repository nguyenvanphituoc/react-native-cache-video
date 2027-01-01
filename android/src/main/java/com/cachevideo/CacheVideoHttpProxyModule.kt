package com.cachevideo

import android.util.Log
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import org.json.JSONObject

// One thin entry per native method. The work sits in the Rust core; RustCalls
// is how a call of it settles its promise.
@ReactModule(name = CacheVideoHttpProxyModule.NAME)
class CacheVideoHttpProxyModule(private val reactContext: ReactApplicationContext) :
  NativeCacheVideoHttpProxySpec(reactContext) {

  private val rust = RustCalls(reactContext.applicationContext)

  // The two folders the library keeps files in, as JSON {"cache","document"}. A
  // cache written by an earlier version is found where it was left. iOS
  // counterpart: `fsDirs` in CacheVideoHttpProxy.mm.
  override fun fsDirs(): String =
    JSONObject()
      .put("cache", reactContext.cacheDir.absolutePath)
      .put("document", reactContext.filesDir.absolutePath)
      .toString()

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

  companion object {
    const val NAME = "CacheVideoHttpProxy"
  }
}
