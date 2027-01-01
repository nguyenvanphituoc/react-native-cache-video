package com.cachevideo

import java.io.IOException
import java.net.Proxy
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException
import okhttp3.Call
import okhttp3.Headers
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response

// The Android side of the core's transport (rust/src/ffi/android/transport.rs):
// one OkHttp call per hop, made on a thread of its own, from a client derived
// from the app's. It follows no redirect and keeps no cache; what may be asked,
// and with which headers, is decided by the core before the hop. A hop the core
// pauses is not read, and its thread waits: that is the backpressure.
// iOS counterpart: RNCVOriginSession.mm.
internal class OriginTransport(app: () -> OkHttpClient) {

  private class Hop {
    @Volatile var call: Call? = null
    @Volatile var cancelled = false
    val resumed = Semaphore(0)
  }

  /** A hop to a host the app named: it may be on a private address. */
  private object AllowPrivate

  private class PrivateAddressException : IOException("private origin refused")

  private val hops = ConcurrentHashMap<Long, Hop>()

  // A paused hop keeps its connection and what that one has buffered.
  private val paused = AtomicInteger()

  // Not the client's dispatcher: its queue is the app's, and a paused hop would
  // hold one of its places.
  private val threads = Executors.newCachedThreadPool { task ->
    Thread(task, "rncv-origin").apply { isDaemon = true }
  }

  // The app's interceptors, certificate pinning, proxy, DNS and connection pool
  // stay; the rest of what a hop needs is set here.
  private val client: OkHttpClient by lazy {
    app().newBuilder()
      .followRedirects(false)
      .followSslRedirects(false)
      .cache(null)
      .connectTimeout(CONNECT_SECONDS, TimeUnit.SECONDS)
      .readTimeout(SILENCE_SECONDS, TimeUnit.SECONDS)
      .writeTimeout(SILENCE_SECONDS, TimeUnit.SECONDS)
      .callTimeout(0, TimeUnit.SECONDS)
      .addNetworkInterceptor(Interceptor(::guarded))
      .build()
  }

  // start, resume and cancel are called by name from the core.

  /** `headers` are "name:value" lines. */
  fun start(id: Long, method: String, url: String, headers: String, allowPrivate: Boolean) {
    val hop = Hop()
    hops[id] = hop
    threads.execute { run(id, hop, method, url, headers, allowPrivate) }
  }

  fun resume(id: Long) {
    hops[id]?.resumed?.release()
  }

  fun cancel(id: Long) {
    val hop = hops.remove(id) ?: return
    hop.cancelled = true
    hop.call?.cancel()
    hop.resumed.release()
  }

  private fun run(id: Long, hop: Hop, method: String, url: String, headers: String, allowPrivate: Boolean) {
    var end = UNREACHABLE
    try {
      val call = client.newCall(request(method, url, headers, allowPrivate))
      hop.call = call
      // A cancel that came before the call was made.
      if (hop.cancelled) {
        return
      }
      call.execute().use { pass(id, hop, it) }
      end = DONE
    } catch (e: PrivateAddressException) {
      end = PRIVATE
    } catch (e: SSLPeerUnverifiedException) {
      // a host name or a pin that does not match
      end = CERTIFICATE
    } catch (e: SSLHandshakeException) {
      end = CERTIFICATE
    } catch (e: IOException) {
      end = UNREACHABLE
    } catch (e: RuntimeException) {
      // from an interceptor of the app, or an address OkHttp does not take
      end = UNREACHABLE
    } finally {
      // A hop the core cancelled is no longer listed.
      if (hops.remove(id) != null) {
        RustCore.hopEnd(id, end)
      }
    }
  }

  private fun request(method: String, url: String, headers: String, allowPrivate: Boolean): Request {
    val sent = Headers.Builder()
    for (line in headers.split('\n')) {
      val colon = line.indexOf(':')
      if (colon > 0) {
        sent.addUnsafeNonAscii(line.substring(0, colon), line.substring(colon + 1))
      }
    }
    val request = Request.Builder().url(url).headers(sent.build()).method(method, null)
    if (allowPrivate) {
      request.tag(AllowPrivate::class.java, AllowPrivate)
    }
    return request.build()
  }

  private fun pass(id: Long, hop: Hop, response: Response) {
    val lines = StringBuilder()
    for (index in 0 until response.headers.size) {
      lines.append(response.headers.name(index)).append(':').append(response.headers.value(index)).append('\n')
    }
    // Told apart from a cut: a chunked body, and a protocol with frames.
    val framed = response.protocol == Protocol.HTTP_2 ||
      response.protocol == Protocol.H2_PRIOR_KNOWLEDGE ||
      response.protocol == Protocol.QUIC ||
      response.header("Transfer-Encoding").equals("chunked", ignoreCase = true)
    RustCore.hopResponse(id, response.code, lines.toString(), if (framed) DELIMITED else 0)
    val body = response.body?.byteStream() ?: return
    val buffer = ByteArray(BLOCK)
    while (!hop.cancelled) {
      val length = body.read(buffer)
      if (length < 0) {
        return
      }
      when (RustCore.hopData(id, buffer, length)) {
        PAUSE -> waitForResume(hop)
        GONE -> hop.cancelled = true
      }
    }
  }

  private fun waitForResume(hop: Hop) {
    try {
      if (paused.incrementAndGet() > MOST_PAUSED) {
        throw IOException("too many requests wait for their players")
      }
      hop.resumed.acquireUninterruptibly()
    } finally {
      paused.decrementAndGet()
    }
  }

  // Before the request is written: the address the connection really goes to. A
  // proxy's address is not the origin's, so only a direct route is checked.
  private fun guarded(chain: Interceptor.Chain): Response {
    val route = chain.connection()?.route()
    if (chain.request().tag(AllowPrivate::class.java) == null && route?.proxy?.type() == Proxy.Type.DIRECT) {
      val address = route.socketAddress.address?.hostAddress?.substringBefore('%')
      if (address != null && !RustCore.addressAllowed(address)) {
        throw PrivateAddressException()
      }
    }
    return chain.proceed(chain.request())
  }

  private companion object {
    const val CONNECT_SECONDS = 10L
    const val SILENCE_SECONDS = 30L
    const val BLOCK = 32 * 1024
    const val MOST_PAUSED = 16

    // The codes of rncv_core.h.
    const val DELIMITED = 2
    const val PAUSE = 1
    const val GONE = 2
    const val DONE = 0
    const val UNREACHABLE = 1
    const val CERTIFICATE = 2
    const val PRIVATE = 3
  }
}
