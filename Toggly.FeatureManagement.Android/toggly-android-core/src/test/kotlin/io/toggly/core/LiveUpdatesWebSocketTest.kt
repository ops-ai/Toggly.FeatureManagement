package io.toggly.core

import io.mockk.mockk
import io.mockk.verify
import io.toggly.core.models.TogglyConfig
import io.toggly.core.models.TogglyLoadStatus
import io.toggly.core.storage.MemoryStorage
import kotlinx.coroutines.runBlocking
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Exercises [TogglyService] live-update WebSocket paths against MockWebServer
 * so Kover/Sonar see coverage for startWebSocket helpers.
 */
class LiveUpdatesWebSocketTest {

    @Test
    fun `init with live updates opens websocket after definitions fetch`() {
        runBlocking {
            MockWebServer().use { server ->
                val opened = CountDownLatch(1)
                val serverSocket = AtomicReference<WebSocket>()
                server.dispatcher = object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        val path = request.path.orEmpty()
                        return when {
                            path.contains("/evaluated-signed/") ->
                                MockResponse().setBody("""{"liveFlag":true,"refreshed":true}""")
                            path.contains("/ws") ->
                                MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                                    override fun onOpen(webSocket: WebSocket, response: Response) {
                                        serverSocket.set(webSocket)
                                        opened.countDown()
                                    }
                                })
                            else -> MockResponse().setResponseCode(404)
                        }
                    }
                }

                val service = TogglyService(
                    TogglyConfig(
                        appKey = "ws-app",
                        environment = "Production",
                        baseUri = server.url("/").toString(),
                        identity = "user-ws",
                        enableTelemetry = false,
                        enableLiveUpdates = true,
                        refreshInterval = 0,
                        storage = MemoryStorage(),
                    )
                )
                try {
                    val init = service.init()
                    assertEquals(TogglyLoadStatus.FETCHED, init.status)
                    assertTrue(service.initialized)
                    assertTrue(service.isFeatureOn("liveFlag"))

                    assertTrue("WebSocket upgrade should complete", opened.await(5, TimeUnit.SECONDS))
                    val peer = serverSocket.get()
                    assertNotNull(peer)

                    peer!!.send("""{"type":"ping"}""")
                    peer.send("""{"type":"flags-updated"}""")
                    peer.send("""{"type":"signing-key-updated"}""")
                    peer.send("""{"type":"update"}""")
                    peer.send("""{"type":"not-a-json""")
                    peer.send("""{"type":"ignored"}""")
                    Thread.sleep(200)

                    invokePrivate(
                        service, "handleWebSocketMessage", arrayOf(String::class.java),
                        """{"type":"ping"}""",
                    )
                    invokePrivate(
                        service, "handleWebSocketMessage", arrayOf(String::class.java),
                        """{"type":"flags-updated"}""",
                    )
                    invokePrivate(
                        service, "handleWebSocketMessage", arrayOf(String::class.java),
                        """{"type":"signing-key-updated"}""",
                    )
                    invokePrivate(
                        service, "handleWebSocketMessage", arrayOf(String::class.java),
                        """{"type":"update"}""",
                    )
                    invokePrivate(
                        service, "handleWebSocketMessage", arrayOf(String::class.java),
                        """{"type":"ignored"}""",
                    )
                    invokePrivate(
                        service, "handleWebSocketMessage", arrayOf(String::class.java),
                        "{bad",
                    )

                    val clientSocket = clientWebSocket(service)
                    assertNotNull(clientSocket)

                    // Stale open: mismatched socket → cancel/return branch.
                    val stale = mockk<WebSocket>(relaxed = true)
                    invokePrivate(
                        service, "handleWebSocketOpen", arrayOf(WebSocket::class.java), stale,
                    )
                    verify(exactly = 1) { stale.cancel() }

                    // Hit onClosed / onFailure wrappers on a fresh listener instance.
                    val listener = invokePrivate(
                        service, "webSocketListener", emptyArray(),
                    ) as WebSocketListener
                    listener.onClosed(clientSocket!!, 1000, "bye")
                    // Re-assign so onFailure's disconnect body can run for the live socket.
                    setClientWebSocket(service, clientSocket)
                    listener.onFailure(clientSocket, RuntimeException("boom"), null)

                    // Stale disconnect no-op.
                    invokePrivate(
                        service, "handleWebSocketDisconnect", arrayOf(WebSocket::class.java), stale,
                    )

                    val first = server.takeRequest(2, TimeUnit.SECONDS)
                    assertNotNull(first)
                    assertTrue(first!!.path!!.contains("/evaluated-signed/"))
                    val second = server.takeRequest(2, TimeUnit.SECONDS)
                    assertNotNull(second)
                    assertTrue(second!!.path!!.contains("/ws-app/ws"))

                    peer.close(1000, "test done")
                    Unit
                } finally {
                    service.dispose()
                }
            }
        }
    }

    @Test
    fun `init with live updates and null appKey skips websocket connect`() {
        runBlocking {
            MockWebServer().use { server ->
                val service = TogglyService(
                    TogglyConfig(
                        appKey = null,
                        environment = "Production",
                        baseUri = server.url("/").toString(),
                        identity = "user-ws",
                        enableTelemetry = false,
                        enableLiveUpdates = true,
                        refreshInterval = 0,
                        featureDefaults = mapOf("offline" to true),
                        storage = MemoryStorage(),
                    )
                )
                try {
                    val init = service.init()
                    assertEquals(TogglyLoadStatus.DEFAULTS, init.status)
                    assertTrue(service.initialized)
                    assertTrue(service.isFeatureOn("offline"))
                    assertTrue(server.takeRequest(200, TimeUnit.MILLISECONDS) == null)
                    Unit
                } finally {
                    service.dispose()
                }
            }
        }
    }

    private fun clientWebSocket(service: TogglyService): WebSocket? {
        val field = TogglyService::class.java.getDeclaredField("webSocket")
        field.isAccessible = true
        return field.get(service) as WebSocket?
    }

    private fun setClientWebSocket(service: TogglyService, socket: WebSocket?) {
        val field = TogglyService::class.java.getDeclaredField("webSocket")
        field.isAccessible = true
        field.set(service, socket)
    }

    private fun invokePrivate(
        target: Any,
        name: String,
        types: Array<Class<*>>,
        vararg args: Any?,
    ): Any? {
        val method = target.javaClass.getDeclaredMethod(name, *types)
        method.isAccessible = true
        return method.invoke(target, *args)
    }
}
