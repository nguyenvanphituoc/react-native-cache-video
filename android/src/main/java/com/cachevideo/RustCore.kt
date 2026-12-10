package com.cachevideo

import android.content.Context

// The JNI side of the Rust core; the signatures are fixed by
// rust/src/android.rs. The first use loads the library and throws a
// LinkageError when the app was built without it.
internal object RustCore {
  init {
    System.loadLibrary("rncv_core")
  }

  /** One-time start-up of the platform certificate verifier. */
  external fun init(context: Context): Boolean

  /** The port of the loopback server, or a negative code. */
  external fun start(port: Int): Int

  /** Starts the caching server; returns as [start] does. */
  external fun serve(port: Int, cacheFolder: String, denylist: String): Int

  external fun stop()

  /** The reports since the last call, as JSON; null on a fault. */
  external fun poll(): String?

  /** Cancels the writes for a video; its file names as a JSON array. */
  external fun cancel(playlistFile: String, listed: Boolean): String?

  /** The totals of parts kept earlier, one "<total>\t<file name>" per line. */
  external fun saveTotals(cacheFolder: String, totals: String)
}
