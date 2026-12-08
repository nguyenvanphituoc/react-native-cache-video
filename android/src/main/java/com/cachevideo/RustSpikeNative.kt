package com.cachevideo

import android.content.Context

// Spike only, not a public API: the hand-written JNI side of the Rust core.
// The signatures are fixed by rust/src/android.rs. The first use loads the
// library and throws a LinkageError when it is not in the app.
object RustSpikeNative {
  init {
    System.loadLibrary("rncv_spike")
  }

  /** One-time start-up of the platform certificate verifier. */
  external fun init(context: Context): Boolean

  /** The port of the loopback server, or a negative code. */
  external fun start(rootDir: String, logDir: String): Int

  /** `ok ...` or `failed: ...`. Blocks while the request runs. */
  external fun certificate(url: String): String
}
