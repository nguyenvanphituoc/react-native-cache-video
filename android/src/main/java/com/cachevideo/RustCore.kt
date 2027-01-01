package com.cachevideo

// The JNI side of the Rust core; the signatures are fixed by
// rust/src/ffi/android/. The first use loads the library and throws a
// LinkageError when the app was built without it.
internal object RustCore {
  init {
    System.loadLibrary("rncv_core")
  }

  /** Gives the core the app's network stack; without it every request is answered 502. */
  external fun installTransport(transport: OriginTransport): Boolean

  // What OriginTransport tells about the hop `id`: the rncv_core_hop_* calls of
  // rust/include/rncv_core.h, with the same numbers.

  external fun hopResponse(id: Long, status: Int, headers: String, flags: Int)

  /** 0 to go on, 1 to wait for `resume`, 2 to stop the hop. */
  external fun hopData(id: Long, data: ByteArray, length: Int): Int

  external fun hopEnd(id: Long, error: Int)

  /** Whether a connection may go to the IP address `address`. */
  external fun addressAllowed(address: String): Boolean

  /** Starts the app's guarded caching server: its port, or a negative code. */
  external fun serve(port: Int, cacheFolder: String, denylist: String): Int

  /** What a request to that server must carry; null when none runs. */
  external fun secret(): String?

  external fun stop()

  /** The reports since the last call, as JSON; null on a fault. */
  external fun poll(): String?

  // The cache index: the rncv_core_index_* calls of rust/include/rncv_core.h,
  // with the same results. The policy is 0 free, 1 count of videos, 2 bytes.

  /** Opens (owned) or closes the index of a folder; JSON, null on a fault. */
  external fun indexStart(folder: String, policy: Int, capacity: Double, owned: Boolean): String?

  /** Takes a video out and deletes its files: their names as JSON; null without an index. */
  external fun indexRemove(owner: String): String?

  external fun indexClear(): String?

  /** 0, or a negative code. */
  external fun indexSetLimit(capacity: Double): Int

  external fun indexStatus(): String?

  external fun indexStop()

  // Eviction by the developer's policy, the dump, the log, the prefetch and the
  // key rules: the rncv_core_* calls of the same names. Each returns the core's
  // JSON, or null on a fault. `background` is non-zero for true.

  external fun evictionStart(timeoutMs: Double): String?

  /** `keys` is a JSON array of video keys that are never evicted. */
  external fun evictionProtect(keys: String): String?

  external fun evictionStop()

  /** `victims` is a JSON array of keys. */
  external fun evictionReply(requestId: Double, victims: String): String?

  external fun indexDump(): String?

  external fun logConfigure(level: String, ringSize: Double): String?

  external fun prefetchConfigure(window: Double, concurrency: Double, background: Int): String?

  external fun prefetch(addresses: String): String?

  external fun prefetchAppState(background: Int): String?

  external fun prefetchStatus(): String?

  external fun keyRules(rules: String): String?

  external fun originHeaders(rules: String): String?

  external fun explainKey(address: String): String?

  // The cache by address, the prefetch window and the settings, under the same
  // contract as above.

  external fun lookup(address: String): String?

  external fun removeUrl(address: String): String?

  external fun prefetchWindow(addresses: String): String?

  external fun prefetchAdd(addresses: String): String?

  /** `count` is a whole number as text. */
  external fun prefetchSegmentCount(count: String): String?

  /** `params` is a JSON array of query parameter names. */
  external fun signingParams(params: String): String?

  /** `hosts` is a JSON array of host names. */
  external fun allowPrivateHosts(hosts: String): String?
}
