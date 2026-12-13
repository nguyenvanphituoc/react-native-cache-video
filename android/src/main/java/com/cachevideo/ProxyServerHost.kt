package com.cachevideo

import com.cachevideo.httpServer.ProxyRequest
import com.cachevideo.httpServer.Server
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import java.io.IOException

// The HTTP bridge server and the event it emits for each request. Shared across
// module instances, matching the original Java static fields. iOS counterpart:
// the server lifecycle and `sendServerEvent:` in CacheVideoHttpProxy.mm.
internal object ProxyServerHost {
  private const val SERVER_EVENT_ID = "httpServerResponseReceived"

  private var port: Int = 0
  private var server: Server? = null

  // Resolves with the bound port (NanoHTTPD binds synchronously) or rejects
  // PORT_BIND_FAILED with the IOException reason — never log-and-continue.
  fun start(reactContext: ReactApplicationContext, port: Double, promise: Promise) {
    // Retry choreography: a live instance is stopped first so a repeat start
    // on a fresh port can never silently no-op (issue #8 root).
    stop()

    val requestedPort = port.toInt()
    this.port = requestedPort
    server = Server(requestedPort) { request -> emitRequest(reactContext, request) }
    try {
      server?.start()
      promise.resolve(requestedPort)
    } catch (e: IOException) {
      // release the half-started instance; NanoHTTPD.stop() is null-safe
      stop()
      promise.reject("PORT_BIND_FAILED", e.message ?: "failed to start server", e)
    }
  }

  fun stop() {
    if (server != null) {
      server?.stop()
      server = null
      port = 0
    }
  }

  fun respond(requestId: String, code: Int, type: String?, body: String?, headersJson: String?) {
    server?.respond(requestId, code, type, body, headersJson)
  }

  private fun emitRequest(reactContext: ReactApplicationContext, request: ProxyRequest) {
    val map = Arguments.createMap()
    map.putString("url", request.url)
    map.putString("type", request.type)
    map.putString("requestId", request.requestId)
    request.headers.forEach { (key, value) -> map.putString(key, value) }
    request.postData?.let { map.putString("postData", it) }
    reactContext.emitDeviceEvent(SERVER_EVENT_ID, map)
  }
}
