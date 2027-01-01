package com.cachevideo

import com.facebook.react.bridge.Promise

// A call of the core that takes one string: the cache by address, the prefetch
// window and the settings a configuration carries. iOS counterpart:
// CacheVideoHttpProxy+RustCache.mm.
internal fun RustCalls.callWithText(
  value: String?,
  name: String,
  promise: Promise,
  ofCore: (String) -> String?
) {
  if (value == null) {
    promise.reject("RUST_CALL_FAILED", "$name must be a string")
    return
  }
  call(promise) { ofCore(value) }
}
