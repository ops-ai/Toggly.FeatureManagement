package io.toggly.core

import io.toggly.core.models.TogglyConfig
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.TimeUnit

class WebSocketLiveUpdatesTest {

    @Test
    fun `enableLiveUpdates opens websocket after successful init`() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("{\"flag\":true}"))
            val service = TogglyService(
                TogglyConfig(
                    enableTelemetry = false,
                    appKey = "test",
                    baseUri = server.url("/").toString().trimEnd('/'),
                    refreshInterval = 0,
                    enableLiveUpdates = true,
                )
            )
            try {
                assertEquals(io.toggly.core.models.TogglyLoadStatus.FETCHED, service.init().status)
                assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
                // startWebSocket upgrades the same host; allow the client a moment to dial.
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
                // Definitions fetch may still happen for defaults-only hosts; websocket must not.
                while (server.takeRequest(100, TimeUnit.MILLISECONDS) != null) {
                    // drain any non-WS traffic
                }
                assertNull(server.takeRequest(200, TimeUnit.MILLISECONDS))
            } finally {
                service.dispose()
            }
        }
    }
}
