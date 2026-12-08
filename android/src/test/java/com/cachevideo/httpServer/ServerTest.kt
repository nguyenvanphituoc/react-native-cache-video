package com.cachevideo.httpServer

import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

class ServerTest {
  private val seen = CopyOnWriteArrayList<ProxyRequest>()
  private lateinit var server: Server
  private val pool = Executors.newCachedThreadPool()

  private class Reply(val status: Int, val head: String, val body: String)

  @Before
  fun setUp() {
    server = Server(0) { seen.add(it) }
    server.start()
  }

  @After
  fun tearDown() {
    server.stop()
    pool.shutdownNow()
  }

  private fun port() = server.listeningPort

  private fun send(method: String, path: String): Reply {
    Socket("127.0.0.1", port()).use { s ->
      s.soTimeout = 10_000
      s.getOutputStream()
        .write("$method $path HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n".toByteArray())
      s.getOutputStream().flush()
      val raw = s.getInputStream().readBytes().toString(Charsets.ISO_8859_1)
      val split = raw.indexOf("\r\n\r\n")
      assertTrue("no HTTP answer to $method $path: \"$raw\"", split >= 0)
      val head = raw.substring(0, split)
      return Reply(head.split(" ")[1].toInt(), head, raw.substring(split + 4))
    }
  }

  private fun awaitRequests(n: Int) {
    val deadline = System.currentTimeMillis() + 10_000
    while (seen.size < n && System.currentTimeMillis() < deadline) Thread.sleep(5)
    assertTrue("expected $n forwarded requests, got ${seen.size}", seen.size >= n)
  }

  private fun b64(s: String) = Base64.getEncoder().encodeToString(s.toByteArray())

  @Test
  fun getIsForwardedAndAnswered() {
    val f = pool.submit<Reply> { send("GET", "/a?x=1") }
    awaitRequests(1)
    assertEquals("GET", seen[0].type)
    server.respond(seen[0].requestId, 200, "text/plain", b64("hello"))
    val r = f.get(10, TimeUnit.SECONDS)
    assertEquals(200, r.status)
    assertEquals("hello", r.body)
  }

  @Test
  fun headIsForwardedAsGetWithoutBody() {
    val f = pool.submit<Reply> { send("HEAD", "/a") }
    awaitRequests(1)
    assertEquals("GET", seen[0].type)
    server.respond(seen[0].requestId, 200, "text/plain", b64("hello"))
    val r = f.get(10, TimeUnit.SECONDS)
    assertEquals(200, r.status)
    assertEquals("", r.body)
  }

  @Test
  fun headKeepsTheAnswersHeaders() {
    val f = pool.submit<Reply> { send("HEAD", "/a") }
    awaitRequests(1)
    server.respond(
      seen[0].requestId, 206, "video/mp2t", b64("hello"), """{"Content-Range":"bytes 0-4/10"}"""
    )
    val r = f.get(10, TimeUnit.SECONDS)
    assertEquals(206, r.status)
    assertTrue(r.head, r.head.contains("Content-Range: bytes 0-4/10"))
    assertTrue(r.head, r.head.contains("Content-Length: 5"))
    assertEquals("", r.body)
  }

  // JavaScript sends 502 when the origin is unreachable and nothing is cached, and passes origin
  // statuses through. NanoHTTPD has no constant for several of these.
  @Test
  fun anyStatusCodeFromJavaScriptReachesTheClient() {
    listOf(200, 203, 206, 400, 404, 405, 451, 500, 502, 504, 520, 599).forEachIndexed { i, code ->
      val f = pool.submit<Reply> { send("GET", "/s$code") }
      awaitRequests(i + 1)
      server.respond(seen[i].requestId, code, "text/plain", b64("body$code"))
      val r = f.get(10, TimeUnit.SECONDS)
      assertEquals(code, r.status)
      assertEquals("body$code", r.body)
    }
  }

  // Not a three-digit number, so there is no status line to write for it.
  @Test
  fun aCodeThatIsNotAnHttpStatusIsAnsweredWith500() {
    listOf(0, -1, 99, 1000).forEachIndexed { i, code ->
      val f = pool.submit<Reply> { send("GET", "/bad$i") }
      awaitRequests(i + 1)
      server.respond(seen[i].requestId, code, "text/plain", b64("x"))
      val r = f.get(10, TimeUnit.SECONDS)
      assertEquals("code $code", 500, r.status)
      assertEquals("RESPOND_FAILED", r.body)
    }
  }

  @Test
  fun otherMethodsGet405AndAreNotForwarded() {
    for (m in listOf("POST", "PUT", "DELETE", "PATCH", "OPTIONS")) {
      assertEquals(m, 405, send(m, "/a").status)
    }
    assertEquals(0, seen.size)
  }

  @Test
  fun simultaneousRequestsEachGetTheirOwnBody() {
    val a = pool.submit<Reply> { send("GET", "/one") }
    val b = pool.submit<Reply> { send("GET", "/two") }
    val c = pool.submit<Reply> { send("GET", "/three") }
    awaitRequests(3)
    // answer in reverse arrival order, body derived from the url
    for (req in seen.reversed()) {
      server.respond(req.requestId, 200, "text/plain", b64("body" + req.url.substringBefore("?")))
    }
    assertEquals("body/one", a.get(10, TimeUnit.SECONDS).body)
    assertEquals("body/two", b.get(10, TimeUnit.SECONDS).body)
    assertEquals("body/three", c.get(10, TimeUnit.SECONDS).body)
  }

  @Test
  fun respondToUnknownOrAnsweredIdDoesNotThrow() {
    server.respond("nope", 200, "text/plain", b64("x"))
    val f = pool.submit<Reply> { send("GET", "/a") }
    awaitRequests(1)
    val id = seen[0].requestId
    server.respond(id, 200, "text/plain", b64("x"))
    f.get(10, TimeUnit.SECONDS)
    server.respond(id, 200, "text/plain", b64("y"))
  }

  @Test
  fun stopAnswersEveryWaitingRequestWith503() {
    val fs = (1..3).map { i -> pool.submit<Reply> { send("GET", "/w$i") } }
    awaitRequests(3)
    server.stop()
    fs.forEach { assertEquals(503, it.get(10, TimeUnit.SECONDS).status) }
  }

  @Test
  fun noSleepPollingInServerSource() {
    val src = java.io.File("src/main/java/com/cachevideo/httpServer/Server.kt").readText()
    assertFalse(src.contains("Thread.sleep"))
  }

  @Test
  fun refusesConnectionsOnNonLoopbackAddresses() {
    val other = NetworkInterface.getNetworkInterfaces().toList()
      .flatMap { it.inetAddresses.toList() }
      .firstOrNull { !it.isLoopbackAddress && it is java.net.Inet4Address }
    assumeTrue("no non-loopback IPv4 address on this host", other != null)
    var refused = false
    try {
      Socket().use { it.connect(InetSocketAddress(other, port()), 2000) }
    } catch (e: java.io.IOException) {
      refused = true
    }
    assertTrue(refused)
    assertNotNull(server)
  }
}
