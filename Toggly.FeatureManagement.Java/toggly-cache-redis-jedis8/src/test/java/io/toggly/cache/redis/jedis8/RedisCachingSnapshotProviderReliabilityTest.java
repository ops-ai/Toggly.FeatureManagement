package io.toggly.cache.redis.jedis8;

import io.toggly.core.model.FeatureDefinition;
import io.toggly.core.model.FeatureFilter;
import io.toggly.core.model.MetricDefinition;
import io.toggly.core.snapshot.FeatureSnapshot;
import io.toggly.core.snapshot.SnapshotProvider;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import redis.clients.jedis.Jedis;
import redis.clients.jedis.JedisPool;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Jedis 8 reliability coverage for the published compatibility path (pool + setex/get/del).
 * Mirrors the retained Redis adapter cases so the 8.1.x bump stays proven.
 */
@ExtendWith(MockitoExtension.class)
@SuppressWarnings("java:S1874")
class RedisCachingSnapshotProviderReliabilityTest {

    @Mock
    private SnapshotProvider delegate;

    @Mock
    private JedisPool pool;

    @Mock
    private Jedis jedis;

    @Test
    void malformedFeatureObjectsFallBackToTheDelegate() {
        FeatureSnapshot fresh = snapshot("fresh");
        RedisCachingSnapshotProvider provider = provider(Duration.ofMinutes(1));
        when(pool.getResource()).thenReturn(jedis);
        when(delegate.refresh()).thenReturn(fresh);

        for (String malformed : new String[] {
                "{\"features\":{\"cached\":{\"featureKey\":\"cached\"},\"timestamp\":\"2026-09-29T00:00:00Z\"}",
                "{\"features\":null,\"metrics\":{\"wrong\":{\"featureKey\":\"wrong\"}},\"timestamp\":\"2026-09-29T00:00:00Z\"}",
                "[]",
                "{\"features\":[]}",
                "{\"features\":{}} trailing"
        }) {
            when(jedis.get("jedis8:snapshot")).thenReturn(malformed);
            assertThat(provider.getSnapshot()).isSameAs(fresh);
        }

        verify(delegate, times(5)).refresh();
        verify(jedis, times(5)).setex(anyString(), anyLong(), anyString());
    }

    @Test
    void cacheMissAndReadFailureRefreshTheDelegateAndPersistTheResult() {
        FeatureSnapshot fresh = snapshot("fresh");
        RedisCachingSnapshotProvider provider = provider(Duration.ZERO);
        when(pool.getResource()).thenReturn(jedis);
        when(jedis.get("jedis8:snapshot")).thenReturn("");
        when(delegate.refresh()).thenReturn(fresh);

        assertThat(provider.getSnapshot()).isSameAs(fresh);
        verify(jedis).set(eq("jedis8:snapshot"), anyString());

        doThrow(new IllegalStateException("Redis unavailable")).when(jedis).get("jedis8:snapshot");
        assertThat(provider.getSnapshot()).isSameAs(fresh);
        verify(delegate, times(2)).refresh();
    }

    @Test
    void redisRoundTripRestoresMetricsAndFeatureFilters() {
        FeatureSnapshot signed = new FeatureSnapshot(
                Map.of("checkout", FeatureDefinition.builder()
                        .featureKey("checkout")
                        .filters(List.of(FeatureFilter.alwaysOn()))
                        .build()),
                Map.of("checkout-count", MetricDefinition.of("Checkout count", "counter", "count")),
                Instant.parse("2026-09-29T00:00:00Z"),
                "etag-1");
        RedisCachingSnapshotProvider provider = provider(Duration.ofSeconds(2));
        AtomicReference<String> store = new AtomicReference<>();
        when(pool.getResource()).thenReturn(jedis);
        when(jedis.get(anyString())).thenAnswer(invocation -> store.get());
        doAnswer(invocation -> {
            store.set(invocation.getArgument(2));
            return "OK";
        }).when(jedis).setex(anyString(), anyLong(), anyString());
        when(delegate.refresh()).thenReturn(signed);

        provider.refresh();
        FeatureSnapshot loaded = provider.getSnapshot();

        assertThat(loaded.getFeature("checkout").getFilters()).hasSize(1);
        assertThat(loaded.getMetrics()).isEqualTo(
                Map.of("checkout-count", MetricDefinition.of("Checkout count", "counter", "count")));
        assertThat(store.get()).contains("\"filters\"");
    }

    private RedisCachingSnapshotProvider provider(Duration ttl) {
        return new RedisCachingSnapshotProvider(delegate, pool, "jedis8:", ttl);
    }

    private static FeatureSnapshot snapshot(String key) {
        return new FeatureSnapshot(
                Map.of(key, FeatureDefinition.builder().featureKey(key).build()),
                Map.of(),
                Instant.parse("2026-09-29T00:00:00Z"),
                "etag-" + key);
    }
}
