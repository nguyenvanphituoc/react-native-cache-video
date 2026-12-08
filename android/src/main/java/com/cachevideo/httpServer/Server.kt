package com.cachevideo.httpServer

import android.util.Log
import fi.iki.elonen.NanoHTTPD
import java.io.ByteArrayInputStream
import java.io.FilterInputStream
import java.io.IOException
import java.util.Base64
import java.util.Random
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONObject

/** A request handed to JavaScript. Plain data so the server can be driven without a React runtime. */
class ProxyRequest(
  val requestId: String,
  val url: String,
  val type: String,
  val headers: Map<String, String>,
  val postData: String?
)

/**
 * Loopback-only HTTP intake. See
 * shapeup/rust-proxy-foundation/spec/contracts/native-proxy-server.contract.md
 */
class Server(port: Int, private val onRequest: (ProxyRequest) -> Unit) :
  NanoHTTPD(LOOPBACK, port) {

  // One waiter per forwarded request, keyed by requestId.
  private val waiters: MutableMap<String, CompletableFuture<Response>> = ConcurrentHashMap()
  private val lock = Any()
  private var stopped = false

  // Forwarded requests whose answer has not been written to the socket yet.
  private var inFlight = 0

  @Throws(IOException::class)
  override fun start() {
    synchronized(lock) { stopped = false }
    super.start()

    Log.d(TAG, "Server started")
  }

  override fun stop() {
    // Answer every waiter first, so no request thread is left waiting once stop returns.
    val pending: List<CompletableFuture<Response>>
    synchronized(lock) {
      stopped = true
      pending = ArrayList(waiters.values)
      waiters.clear()
    }
    pending.forEach {
      it.complete(
        newFixedLengthResponse(Response.Status.SERVICE_UNAVAILABLE, MIME_PLAINTEXT, "SERVER_STOPPED")
      )
    }
    // Let the answers reach their sockets before the connections are closed.
    synchronized(lock) {
      val deadline = System.currentTimeMillis() + DRAIN_MILLIS
      while (inFlight > 0) {
        val left = deadline - System.currentTimeMillis()
        if (left <= 0) break
        (lock as Object).wait(left)
      }
    }
    super.stop()
    Log.d(TAG, "Stop server")
  }

  override fun serve(session: IHTTPSession): Response {
    Log.d(TAG, "Request received!")

    val method = session.method
    if (method != Method.GET && method != Method.HEAD) {
      return newFixedLengthResponse(
        Response.Status.METHOD_NOT_ALLOWED, MIME_PLAINTEXT, "METHOD_NOT_ALLOWED"
      )
    }

    val requestId = String.format("%d:%d", System.currentTimeMillis(), Random().nextInt(1000000))

    val request: ProxyRequest
    try {
      request = fillRequest(session, requestId)
    } catch (e: Exception) {
      return newFixedLengthResponse(
        Response.Status.INTERNAL_ERROR, MIME_PLAINTEXT, e.message
      )
    }

    val waiter = CompletableFuture<Response>()
    synchronized(lock) {
      if (stopped) {
        return newFixedLengthResponse(
          Response.Status.SERVICE_UNAVAILABLE, MIME_PLAINTEXT, "SERVER_STOPPED"
        )
      }
      waiters[requestId] = waiter
      inFlight++
    }

    try {
      onRequest(request)
    } catch (e: Exception) {
      waiters.remove(requestId)
      released()
      return newFixedLengthResponse(
        Response.Status.INTERNAL_ERROR, MIME_PLAINTEXT, e.message
      )
    }

    return try {
      val answer = waiter.get()
      tracked(if (method == Method.HEAD) withoutBody(answer) else answer)
    } catch (e: InterruptedException) {
      waiters.remove(requestId)
      Thread.currentThread().interrupt()
      released()
      newFixedLengthResponse(Response.Status.SERVICE_UNAVAILABLE, MIME_PLAINTEXT, "SERVER_STOPPED")
    }
  }

  private fun released() {
    synchronized(lock) {
      inFlight--
      (lock as Object).notifyAll()
    }
  }

  // NanoHTTPD closes the answer's data stream once it has been written out.
  private fun tracked(answer: Response): Response {
    val original = answer.data
    var done = false
    answer.data = object : FilterInputStream(original ?: ByteArrayInputStream(ByteArray(0))) {
      override fun close() {
        super.close()
        if (!done) {
          done = true
          released()
        }
      }
    }
    return answer
  }

  // HEAD gets the status, headers and length of the answer but no body bytes.
  private fun withoutBody(answer: Response): Response {
    val length = answer.data?.available() ?: 0
    answer.data = ByteArrayInputStream(ByteArray(0))
    if (answer.getHeader("Content-Length") == null) {
      answer.addHeader("Content-Length", length.toString())
    }
    return answer
  }

  fun respond(
    requestId: String,
    code: Int,
    type: String?,
    body: String?,
    headersJson: String? = null
  ) {
    // R10 ("the proxy never hangs"): serve() waits until its waiter completes,
    // so EVERY exit from this method must complete it. The catch synthesizes a
    // 500 instead of returning empty-handed. An unknown or already-answered id
    // has no waiter: a no-op, never a throw.
    val waiter = waiters.remove(requestId) ?: return
    try {
      // newFixedLengthResponse will find encoding in type, and default encoding is ASCII_ENCODING
      val bytes = Base64.getDecoder().decode(body)
      val contentType = ContentType(type)
      val response = newFixedLengthResponse(
        statusFor(code),
        contentType.contentTypeHeader,
        ByteArrayInputStream(bytes),
        bytes.size.toLong()
      )

      // Additional response headers (0.5.0) — Content-Range/Content-Length for
      // a 206. Parsed inside its own try: a malformed payload costs the
      // headers, never the response.
      if (!headersJson.isNullOrEmpty()) {
        try {
          val json = JSONObject(headersJson)
          json.keys().forEach { key ->
            // `optString(key, null)` compiles but warns (Kotlin infers
            // Nothing? against the platform String parameter). isNull + the
            // single-arg overload is the same behaviour, stated cleanly.
            if (!json.isNull(key)) {
              response.addHeader(key, json.optString(key))
            }
          }
        } catch (e: Exception) {
          Log.w(TAG, "respond: ignoring malformed headersJson for $requestId: $e")
        }
      }

      waiter.complete(response)
    } catch (e: Exception) {
      Log.w(TAG, "respond: failed to build a response for $requestId: $e")
      // statusFor throws for a code that is not an HTTP status, and the base64
      // decode throws on a plain-text body. Always answer.
      waiter.complete(
        newFixedLengthResponse(
          Response.Status.INTERNAL_ERROR,
          MIME_PLAINTEXT,
          "RESPOND_FAILED"
        )
      )
    }
  }

  // NanoHTTPD names only some status codes: lookup() returns null for the others (502 and 504
  // among them), and a null status throws an Error on the request thread, which kills the app.
  private fun statusFor(code: Int): Response.IStatus {
    require(code in 100..999) { "not an HTTP status code: $code" }
    return Response.Status.lookup(code) ?: object : Response.IStatus {
      override fun getRequestStatus(): Int = code

      // The status line allows an empty reason phrase.
      override fun getDescription(): String = code.toString()
    }
  }

  @Throws(Exception::class)
  private fun fillRequest(session: IHTTPSession, requestId: String): ProxyRequest {
    val files: MutableMap<String, String> = HashMap()
    session.parseBody(files)

    // HEAD is forwarded as GET; NanoHTTPD drops the body when it writes the answer.
    return ProxyRequest(
      requestId = requestId,
      url = session.uri + "?" + session.queryParameterString,
      type = Method.GET.name,
      headers = HashMap(session.headers),
      postData = if (files.isNotEmpty()) files["postData"] else null
    )
  }

  companion object {
    private const val TAG = "HttpServer"
    const val LOOPBACK = "127.0.0.1"
    private const val DRAIN_MILLIS = 2000L
  }
}
