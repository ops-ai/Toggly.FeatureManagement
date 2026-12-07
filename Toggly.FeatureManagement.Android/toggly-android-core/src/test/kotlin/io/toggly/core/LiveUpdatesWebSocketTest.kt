package io.toggly.core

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

/**
 * Exercises [TogglyService] live-update WebSocket startup against MockWebServer
 * so Kover/Sonar see coverage for the startWebSocket path.
 */
class LiveUpdatesWebSocketTest {

    @Test
    fun `init with live updates opens websocket after definitions fetch`() = runBlocking {
        MockWebServer().use { server ->
            val opened = CountDownLatch(1)
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val path = request.path.orEmpty()
                    return when {
                        path.contains("/evaluated-signed/") ->
                            MockResponse().setBody("""{"liveFlag":true}""")
                        path.contains("/ws") ->
                            MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                                override fun onOpen(webSocket: WebSocket, response: Response) {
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

                assertTrue(
                    "WebSocket upgrade should complete",
                    opened.await(5, TimeUnit.SECONDS)
                )

                // Definitions GET then WebSocket upgrade on /{appKey}/ws
                val first = server.takeRequest(2, TimeUnit.SECONDS)
                assertNotNull(first)
                assertTrue(first!!.path!!.contains("/evaluated-signed/"))
                val second = server.takeRequest(2, TimeUnit.SECONDS)
                assertNotNull(second)
                assertTrue(second!!.path!!.contains("/ws-app/ws"))
            } finally {
                service.dispose()
            }
        }
    }

    @Test
    fun `init with live updates and null appKey skips websocket connect`() = runBlocking {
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
                // startWebSocket returns early when appKey is null — no network I/O.
                assertTrue(server.takeRequest(200, TimeUnit.MILLISECONDS) == null)
            } finally {
                service.dispose()
            }
        }
    }
}
