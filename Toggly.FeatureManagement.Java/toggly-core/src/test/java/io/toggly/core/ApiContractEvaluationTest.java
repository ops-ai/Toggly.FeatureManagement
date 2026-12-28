package io.toggly.core;

import com.sun.net.httpserver.HttpServer;
import io.toggly.core.config.TogglyConfig;
import io.toggly.core.context.EvaluationContext;
import io.toggly.core.model.FeatureRequirement;
import io.toggly.core.model.VariantResult;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Contract tests: local HTTP matching Toggly {@code /definitions/{app}/{env}} payload
 * shapes, then catalog-local evaluation through the public {@link TogglyClient} surface.
 * Transport is local; evaluation is real (not mocked internals).
 */
class ApiContractEvaluationTest {

    private static final String DEFINITIONS = """
            [
              {"featureKey":"always-on","filters":[{"name":"AlwaysOn","parameters":{}}]},
              {"featureKey":"always-off","filters":[{"name":"AlwaysOff","parameters":{}}]},
              {"featureKey":"beta","filters":[{"name":"Targeting","parameters":{
                "Audience.Users:0":"alice","Audience.DefaultRolloutPercentage":0}}]},
              {"featureKey":"pct-full","filters":[{"name":"Percentage","parameters":{"Value":100}}]},
              {"featureKey":"checkout","filters":[{"name":"AlwaysOn","parameters":{}}],
                "variants":[{"name":"treatment","configurationValue":"new"}],
                "allocation":{"defaultWhenEnabled":"treatment"}}
            ]
            """;

    private HttpServer server;
    private final AtomicReference<String> body = new AtomicReference<>(DEFINITIONS);
    private final AtomicReference<String> requestedPath = new AtomicReference<>();

    @BeforeEach
    void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            requestedPath.set(exchange.getRequestURI().getPath());
            exchange.getResponseHeaders().set("ETag", "\"contract-rev-1\"");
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
    void evaluatesFlagsFromBareDefinitionsArrayResponse() {
        try (TogglyClient client = client("Production")) {
            assertThat(client.isEnabled("always-on")).isTrue();
            assertThat(requestedPath.get()).isEqualTo("/definitions/contract-app/Production");
            assertThat(client.isEnabled("always-off")).isFalse();
            assertThat(client.isEnabled("beta")).isFalse();
            assertThat(client.isEnabled("beta", EvaluationContext.forIdentity("alice"))).isTrue();
            assertThat(client.isEnabled("pct-full")).isTrue();
            assertThat(client.isEnabled("missing")).isFalse();
        }
    }

    @Test
    void evaluatesFlagsFromDefsEnvelopeAndFeatureFlagsCatalog() {
        body.set("""
                {"defs":[
                  {"featureKey":"always-on","filters":[{"name":"AlwaysOn","parameters":{}}]},
                  {"featureKey":"always-off","filters":[{"name":"AlwaysOff","parameters":{}}]},
                  {"featureKey":"beta","filters":[{"name":"Targeting","parameters":{
                    "Audience.Users:0":"alice","Audience.DefaultRolloutPercentage":0}}]},
                  {"featureKey":"pct-full","filters":[{"name":"Percentage","parameters":{"Value":100}}]}
                ],"metrics":[{"metric_key":"orders","name":"Purchases","unit":"count"}]}
                """);
        try (TogglyClient client = client("Staging")) {
            assertThat(client.getAllFeatures()).containsOnlyKeys(
                    "always-on", "always-off", "beta", "pct-full");
            assertThat(requestedPath.get()).isEqualTo("/definitions/contract-app/Staging");
            assertThat(client.isEnabled("always-on")).isTrue();
            assertThat(client.isEnabled("always-off")).isFalse();
            assertThat(client.isEnabled("beta")).isFalse();
            assertThat(client.isEnabled("beta", EvaluationContext.forIdentity("alice"))).isTrue();
            assertThat(client.isEnabled("pct-full")).isTrue();
            assertThat(client.getAllMetrics()).containsKey("orders");
        }

        body.set("""
                {"feature_flags":[
                  {"feature_key":"legacy-on","filters":[{"name":"AlwaysOn"}]}
                ]}
                """);
        try (TogglyClient client = client("Production")) {
            assertThat(client.isEnabled("legacy-on")).isTrue();
            assertThat(client.getAllFeatures()).containsOnlyKeys("legacy-on");
        }
    }

    @Test
    void evaluateAllGatesAndVariantsUseLoadedDefinitions() {
        try (TogglyClient client = client("Production")) {
            Map<String, Boolean> evaluated = client.evaluateAll(EvaluationContext.forIdentity("bob"));
            assertThat(evaluated)
                    .containsEntry("always-on", true)
                    .containsEntry("always-off", false)
                    .containsEntry("beta", false)
                    .containsEntry("pct-full", true);

            assertThat(client.gate(List.of("always-on", "pct-full"), FeatureRequirement.ALL, false, null))
                    .isTrue();
            assertThat(client.gate(List.of("always-on", "always-off"), FeatureRequirement.ALL, false, null))
                    .isFalse();
            assertThat(client.gate(List.of("always-on", "always-off"), FeatureRequirement.ANY, false, null))
                    .isTrue();
            assertThat(client.gate(List.of("always-off"), FeatureRequirement.ALL, true, null)).isTrue();

            VariantResult variant = client.getVariant("checkout", EvaluationContext.forIdentity("bob"));
            assertThat(variant).isNotNull();
            assertThat(variant.getName()).isEqualTo("treatment");
            assertThat(client.getVariantValueOptional(String.class, "checkout")).contains("new");
        }
    }

    @Test
    void refreshReEvaluatesWhenDefinitionsBodyChanges() {
        body.set("""
                [{"featureKey":"flip","filters":[{"name":"AlwaysOn","parameters":{}}]}]
                """);
        TogglyConfig config = TogglyConfig.builder()
                .appKey("contract-app")
                .environment("Production")
                .baseUrl(baseUrl())
                .useSignedDefinitions(false)
                .enableAutoRefresh(false)
                .enableLiveUpdates(false)
                .enableUsageTracking(false)
                .enableMetrics(false)
                .build();

        try (TogglyClient client = new TogglyClient(config)) {
            assertThat(client.isEnabled("flip")).isTrue();

            body.set("""
                    [{"featureKey":"flip","filters":[{"name":"AlwaysOff","parameters":{}}]}]
                    """);
            client.refresh();
            assertThat(client.isEnabled("flip")).isFalse();
        }
    }

    private TogglyClient client(String environment) {
        TogglyConfig config = TogglyConfig.builder()
                .appKey("contract-app")
                .environment(environment)
                .baseUrl(baseUrl())
                .useSignedDefinitions(false)
                .enableAutoRefresh(false)
                .enableLiveUpdates(false)
                .enableUsageTracking(false)
                .enableMetrics(false)
                .build();
        return new TogglyClient(config);
    }

    private String baseUrl() {
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/";
    }
}
