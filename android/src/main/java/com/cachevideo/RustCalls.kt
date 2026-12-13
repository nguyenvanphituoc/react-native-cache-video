package com.cachevideo

import android.content.Context
import com.facebook.react.bridge.Promise

// How a Rust-core call settles its promise. iOS counterpart: the RNCVSettle*
// helpers in RNCVRustBridge.h. A build without the core rejects (a call that
// returns nothing: a log line); a call that goes wrong inside is a rejection,
// never the end of the app.
internal class RustCalls(private val context: Context) {

  fun callCode(promise: Promise, call: () -> Int) {
    try {
      promise.resolve(call())
    } catch (e: LinkageError) {
      promise.reject("RUST_CALL_FAILED", "the Rust core is not in this build", e)
    }
  }

  fun call(promise: Promise, call: () -> String?) {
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

  fun start(port: Double, promise: Promise, start: (Int) -> Int) {
    if (port % 1.0 != 0.0 || port < 0 || port > 65535) {
      promise.reject("RUST_START_FAILED", "not a port: $port")
      return
    }
    try {
      // A verifier that did not start is reported by each request.
      RustCore.init(context)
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

  fun init(promise: Promise) {
    try {
      if (RustCore.init(context)) {
        promise.resolve(true)
      } else {
        promise.reject("CORE_INIT_FAILED", "the Rust core did not start")
      }
    } catch (e: LinkageError) {
      promise.reject("CORE_MISSING", "the Rust core is not in this build", e)
    }
  }
}
