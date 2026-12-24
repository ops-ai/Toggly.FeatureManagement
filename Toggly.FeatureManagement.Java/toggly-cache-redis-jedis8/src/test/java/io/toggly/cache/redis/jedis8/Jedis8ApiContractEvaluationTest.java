package io.toggly.cache.redis.jedis8;

import com.sun.net.httpserver.HttpServer;
import io.toggly.core.TogglyClient;
import io.toggly.core.config.TogglyConfig;
import io.toggly.core.context.EvaluationContext;
import io.toggly.core.snapshot.HttpSnapshotProvider;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import redis.clients.jedis.Jedis;
import redis.clients.jedis.JedisPool;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Definitions HTTP contract → Jedis 8 durable cache → public {@link TogglyClient}
 * evaluation. Proves the Jedis 8.1 adapter path with real catalog evaluation.
 */
@SuppressWarnings("java:S1874")
class Jedis8ApiContractEvaluationTest {

    private static final String DEFINITIONS = """
            [
              {"featureKey":"always-on","filters":[{"name":"AlwaysOn","parameters":{}}]},
              {"featureKey":"always-off","filters":[{"name":"AlwaysOff","parameters":{}}]},
              {"featureKey":"beta","filters":[{"name":"Targeting","parameters":{
                "Audience.Users:0":"alice","Audience.DefaultRolloutPercentage":0}}]}
            ]
            """;

    private HttpServer server;
    private final AtomicReference<String> body = new AtomicReference<>(DEFINITIONS);
    private final AtomicInteger definitionFetches = new AtomicInteger();

    @BeforeEach
    void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            definitionFetches.incrementAndGet();
            exchange.getResponseHeaders().set("ETag", "\"jedis8-contract-1\"");
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            byte[] response = body.get().getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, response.length);
            try (var output = exchange.getResponseBody()) {
                output.write(response);
            }
        });
        server.start();
    }

    @AfterEach
    void stopServer() {
        if (server != null) {
            server.stop(0);
        }
    }

    @Test
    void cachedDefinitionsEvaluateThroughPublicClientWithoutAnotherHttpFetch() {
        JedisPool pool = mock(JedisPool.class);
        Jedis jedis = mock(Jedis.class);
        when(pool.getResource()).thenReturn(jedis);
        AtomicReference<String> stored = new AtomicReference<>();
        doAnswer(invocation -> {
            stored.set(invocation.getArgument(2));
            return "OK";
        }).when(jedis).setex(eq("jedis8:snapshot"), anyLong(), anyString());
        when(jedis.get("jedis8:snapshot")).thenAnswer(invocation -> stored.get());

        TogglyConfig config = TogglyConfig.builder()
                .appKey("jedis8-app")
                .environment("Production")
                .baseUrl("http://127.0.0.1:" + server.getAddress().getPort() + "/")
                .useSignedDefinitions(false)
                .enableAutoRefresh(false)
                .enableLiveUpdates(false)
                .enableUsageTracking(false)
                .enableMetrics(false)
                .build();

        HttpSnapshotProvider http = new HttpSnapshotProvider(config);
        RedisCachingSnapshotProvider cached =
                new RedisCachingSnapshotProvider(http, pool, "jedis8:", Duration.ofMinutes(1));

        try (TogglyClient client = new TogglyClient(config, cached)) {
            assertThat(client.isEnabled("always-on")).isTrue();
            assertThat(client.isEnabled("always-off")).isFalse();
            assertThat(client.isEnabled("beta")).isFalse();
            assertThat(client.isEnabled("beta", EvaluationContext.forIdentity("alice"))).isTrue();
            assertThat(stored.get()).isNotBlank();
            assertThat(definitionFetches.get()).isEqualTo(1);

            // Second client against the same Redis payload must not re-hit definitions HTTP.
            HttpSnapshotProvider httpAgain = new HttpSnapshotProvider(config);
            RedisCachingSnapshotProvider cachedAgain =
                    new RedisCachingSnapshotProvider(httpAgain, pool, "jedis8:", Duration.ofMinutes(1));
            try (TogglyClient second = new TogglyClient(config, cachedAgain)) {
                assertThat(second.isEnabled("always-on")).isTrue();
                assertThat(second.isEnabled("always-off")).isFalse();
                assertThat(second.evaluateAll())
                        .containsEntry("always-on", true)
                        .containsEntry("always-off", false)
                        .containsEntry("beta", false);
            } finally {
                cachedAgain.close();
            }
            assertThat(definitionFetches.get()).isEqualTo(1);
            // refresh() persists and the refresh-listener bridge may persist again.
            verify(jedis, atLeastOnce()).setex(eq("jedis8:snapshot"), anyLong(), anyString());
        } finally {
            cached.close();
            http.close();
        }
    }
}
