package io.toggly.core

import io.toggly.core.models.TogglyConfig
import io.toggly.core.models.TogglyStorageKeys
import io.toggly.core.storage.MemoryStorage
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28])
class WebSocketLiveUpdatesTest {

    @Test
    fun `enableLiveUpdates opens websocket after successful init`() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("{\"flag\":true}"))
            server.enqueue(idleWebSocketUpgrade())
            val service = liveService(server)
            try {
                assertEquals(io.toggly.core.models.TogglyLoadStatus.FETCHED, service.init().status)
                assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
                val wsRequest = server.takeRequest(2, TimeUnit.SECONDS)
                assertNotNull(wsRequest)
                assertTrue(wsRequest!!.path!!.contains("/test/ws"))
            } finally {
                service.dispose()
            }
        }
    }

    @Test
    fun `enableLiveUpdates with null appKey does not open websocket`() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("{}"))
            val service = TogglyService(
                TogglyConfig(
                    enableTelemetry = false,
                    appKey = null,
                    featureDefaults = mapOf("flag" to true),
                    baseUri = server.url("/").toString().trimEnd('/'),
                    refreshInterval = 0,
                    enableLiveUpdates = true,
                )
            )
            try {
                service.init()
                delay(300)
                while (server.takeRequest(100, TimeUnit.MILLISECONDS) != null) {
                    // drain any non-WS traffic
                }
                assertNull(server.takeRequest(200, TimeUnit.MILLISECONDS))
            } finally {
                service.dispose()
            }
        }
    }

    @Test
    fun `websocket message types refresh ignore ping unknown and malformed`() = runBlocking {
        MockWebServer().use { server ->
            val capture = WebSocketCapture()
            server.enqueue(MockResponse().setBody("{\"flag\":true}"))
            server.enqueue(capture.upgrade)
            server.enqueue(MockResponse().setBody("{\"flag\":false}"))

            val service = liveService(server)
            try {
                assertEquals(io.toggly.core.models.TogglyLoadStatus.FETCHED, service.init().status)
                assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
                assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
                val ws = capture.awaitOpen()

                ws.send("""{"type":"ping"}""")
                ws.send("""{"type":"other"}""")
                ws.send("not-json")
                delay(400)
                assertNull(server.takeRequest(200, TimeUnit.MILLISECONDS))

                assertTrue(ws.send("""{"type":"flags-updated"}"""))
                assertNotNull(awaitNextRequest(server))
            } finally {
                service.dispose()
            }
        }
    }

    @Test
    fun `signing-key-updated clears JWKS and refreshes`() = runBlocking {
        MockWebServer().use { server ->
            val storage = MemoryStorage()
            storage.set(TogglyStorageKeys.JWKS, """{"keys":[]}""")
            val capture = WebSocketCapture()
            server.enqueue(MockResponse().setBody("{\"flag\":true}"))
            server.enqueue(capture.upgrade)
            server.enqueue(MockResponse().setBody("{\"flag\":true}"))

            val service = TogglyService(
                TogglyConfig(
                    enableTelemetry = false,
                    appKey = "test",
                    baseUri = server.url("/").toString().trimEnd('/'),
                    refreshInterval = 0,
                    enableLiveUpdates = true,
                    storage = storage,
                )
            )
            try {
                service.init()
                assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
                assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
                assertTrue(capture.awaitOpen().send("""{"type":"signing-key-updated"}"""))
                assertNotNull(awaitNextRequest(server))
                assertNull(storage.get(TogglyStorageKeys.JWKS))
            } finally {
                service.dispose()
            }
        }
    }

    @Test
    fun `websocket close schedules reconnect path without crashing`() = runBlocking {
        MockWebServer().use { server ->
            val capture = WebSocketCapture()
            server.enqueue(MockResponse().setBody("{\"flag\":true}"))
            server.enqueue(capture.upgrade)
            server.enqueue(idleWebSocketUpgrade())

            val service = liveService(server)
            try {
                service.init()
                assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
                assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
                capture.awaitOpen().close(1000, "server done")
                delay(300)
            } finally {
                service.dispose()
            }
        }
    }

    @Test
    fun `websocket failure clears connection without crashing`() = runBlocking {
        val server = MockWebServer()
        server.start()
        val capture = WebSocketCapture()
        server.enqueue(MockResponse().setBody("{\"flag\":true}"))
        server.enqueue(capture.upgrade)
        server.enqueue(idleWebSocketUpgrade())

        val service = liveService(server)
        try {
            service.init()
            assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
            assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
            capture.awaitOpen()
            // Abrupt server shutdown surfaces as client onFailure → clearWebSocketAndReconnect.
            server.shutdown()
            delay(500)
        } finally {
            service.dispose()
            try {
                server.shutdown()
            } catch (_: Exception) {
                // already shut down
            }
        }
    }

    @Test
    fun `update message type triggers refresh`() = runBlocking {
        MockWebServer().use { server ->
            val capture = WebSocketCapture()
            server.enqueue(MockResponse().setBody("{\"flag\":true}"))
            server.enqueue(capture.upgrade)
            server.enqueue(MockResponse().setBody("{\"flag\":false}"))

            val service = liveService(server)
            try {
                service.init()
                assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
                assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
                assertTrue(capture.awaitOpen().send("""{"type":"update"}"""))
                assertNotNull(awaitNextRequest(server))
            } finally {
                service.dispose()
            }
        }
    }

    private fun liveService(server: MockWebServer) = TogglyService(
        TogglyConfig(
            enableTelemetry = false,
            appKey = "test",
            baseUri = server.url("/").toString().trimEnd('/'),
            refreshInterval = 0,
            enableLiveUpdates = true,
        )
    )

    private fun idleWebSocketUpgrade(): MockResponse =
        MockResponse().withWebSocketUpgrade(object : WebSocketListener() {})

    private suspend fun awaitNextRequest(server: MockWebServer) = withTimeout(5_000) {
        var request = server.takeRequest(300, TimeUnit.MILLISECONDS)
        while (request == null) {
            delay(100)
            request = server.takeRequest(300, TimeUnit.MILLISECONDS)
        }
        request
    }

    private class WebSocketCapture {
        private val opened = CountDownLatch(1)
        private val socket = AtomicReference<WebSocket>()
        val upgrade: MockResponse = MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                socket.set(webSocket)
                opened.countDown()
            }
        })

        suspend fun awaitOpen(): WebSocket {
            assertTrue(opened.await(3, TimeUnit.SECONDS))
            delay(200)
            return requireNotNull(socket.get()) { "server websocket was not opened" }
        }
    }
}
