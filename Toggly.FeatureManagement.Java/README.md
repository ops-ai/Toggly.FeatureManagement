# Toggly Java SDK

Official Java SDK for [Toggly](https://toggly.io) feature flags and experimentation platform.

<p align="center">
  <a href="https://search.maven.org/search?q=g:io.toggly"><img src="https://img.shields.io/maven-central/v/io.toggly/toggly-core" alt="Maven Central"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <a href="https://docs.toggly.io"><img src="https://img.shields.io/badge/docs-docs.toggly.io-blue.svg" alt="Documentation"></a>
  <a href="https://toggly.io"><img src="https://img.shields.io/badge/website-toggly.io-0A66C2.svg" alt="Website"></a>
</p>

## Features

- **Zero required dependencies for flag evaluation** - Optional gRPC jars for usage/metrics
- **Usage + business metrics** - Batched `Usage.SendStats` / `Metrics.SendMetrics` over native gRPC
- **Spring Boot auto-configuration** - Just add the dependency
- **Spring MVC integration** - Interceptors, annotations, and argument resolvers
- **Spring WebFlux support** - Reactive APIs and filters
- **Servlet integration** - Works with any servlet container
- **Distributed caching** - Caffeine and Redis support
- **Deterministic rollouts** - Consistent user experience across requests
- **Entity ContextProperty filters** - Evaluate `ContextProperty` filters against `{kind, key, attributes}` and register kinds at startup
- **Catalog-local feature variants** - A/B testing and progressive rollouts assigned entirely on the client, bit-for-bit compatible with `Microsoft.FeatureManagement`'s variant allocator, with no separate network round-trip

## Installation

### Maven

```xml
<!-- Core (required) -->
<dependency>
    <groupId>io.toggly</groupId>
    <artifactId>toggly-core</artifactId>
    <version>2.5.0</version>
</dependency>

<!-- Optional: send usage/metrics over gRPC -->
<dependency>
    <groupId>io.grpc</groupId>
    <artifactId>grpc-netty-shaded</artifactId>
    <version>1.69.1</version>
</dependency>
<dependency>
    <groupId>io.grpc</groupId>
    <artifactId>grpc-protobuf</artifactId>
    <version>1.69.1</version>
</dependency>
<dependency>
    <groupId>io.grpc</groupId>
    <artifactId>grpc-stub</artifactId>
    <version>1.69.1</version>
</dependency>
<dependency>
    <groupId>com.google.protobuf</groupId>
    <artifactId>protobuf-java</artifactId>
    <version>4.36.2</version>
</dependency>

<!-- Spring Boot 3.x (recommended on Boot 3.5.x) -->
<dependency>
    <groupId>io.toggly</groupId>
    <artifactId>toggly-spring-boot-starter</artifactId>
    <version>2.5.0</version>
</dependency>

<!-- Spring Boot 4.x (use instead of toggly-spring-boot-starter on Boot 4.2+) -->
<dependency>
    <groupId>io.toggly</groupId>
    <artifactId>toggly-spring-boot4-starter</artifactId>
    <version>2.5.0</version>
</dependency>

<!-- Spring MVC -->
<dependency>
    <groupId>io.toggly</groupId>
    <artifactId>toggly-spring-mvc</artifactId>
    <version>2.5.0</version>
</dependency>

<!-- Spring WebFlux -->
<dependency>
    <groupId>io.toggly</groupId>
    <artifactId>toggly-spring-webflux</artifactId>
    <version>2.5.0</version>
</dependency>

<!-- Servlet -->
<dependency>
    <groupId>io.toggly</groupId>
    <artifactId>toggly-servlet</artifactId>
    <version>2.5.0</version>
</dependency>

<!-- Caching (optional) -->
<dependency>
    <groupId>io.toggly</groupId>
    <artifactId>toggly-cache-caffeine</artifactId>
    <version>2.5.0</version>
</dependency>

<dependency>
    <groupId>io.toggly</groupId>
    <artifactId>toggly-cache-redis</artifactId>
    <version>2.5.0</version>
</dependency>

<!-- Redis with Jedis 8.x (choose this instead of toggly-cache-redis) -->
<dependency>
    <groupId>io.toggly</groupId>
    <artifactId>toggly-cache-redis-jedis8</artifactId>
    <version>2.5.0</version>
</dependency>
```

### Gradle

```kotlin
// Core
implementation("io.toggly:toggly-core:2.5.0")

// Spring Boot
implementation("io.toggly:toggly-spring-boot-starter:2.5.0")
```

## Quick Start

### Spring Boot

Add your configuration to `application.yml`:

```yaml
toggly:
  app-key: your-app-key
  environment: Production
  refresh-interval-seconds: 30
```

Inject and use:

```java
@Service
public class MyService {
    private final TogglyClient toggly;

    public MyService(TogglyClient toggly) {
        this.toggly = toggly;
    }

    public void doSomething() {
        if (toggly.isEnabled("new-feature")) {
            // New behavior
        } else {
            // Old behavior
        }
    }
}
```

### Plain Java

```java
TogglyConfig config = TogglyConfig.builder()
    .appKey("your-app-key")
    .environment("Production")
    .build();

TogglyClient client = new TogglyClient(config);

if (client.isEnabled("my-feature")) {
    // Feature is enabled — usage check recorded when enableUsageTracking is on
}

client.recordUsage("my-feature", "user-123");
client.recordView("my-feature", "user-123");
client.measure("checkout_total", 42.0);
client.incrementCounter("button_clicks");
client.observe("queue_depth", 3);
client.flushTelemetry(); // optional; also flushes on close()
```

### Telemetry configuration

| Setting | Default | Purpose |
|---------|---------|---------|
| `enableUsageTracking` | `true` | Feature checks / used / viewed via `Usage.SendStats` |
| `enableMetrics` | `true` | `measure` / `incrementCounter` / `observe` via `Metrics.SendMetrics` |
| `systemMetrics` | `false` | Opt-in process metrics (`CpuUsage`, `MemoryWorkingSet`, …) every 10s when metrics are enabled |
| `metricsBaseUrl` | `https://app.toggly.io/` | gRPC endpoint (not the definitions CDN) |
| `usageFlushInterval` | `1m` | Usage batch flush interval (`toggly.usage-flush-interval`) |
| `metricsFlushInterval` | `1m` | Metrics batch flush interval (`toggly.metrics-flush-interval`) |
| `instanceName` | _(none)_ | Optional instance id on usage/metrics payloads |
| `appVersion` | _(none)_ | Optional app version on usage payloads |

Without the optional gRPC dependencies, flag evaluation still works; a warning is logged when telemetry is enabled but transport is missing.

### With User Context

```java
EvaluationContext context = EvaluationContext.builder()
    .identity("user-123")
    .group("beta-testers")
    .trait("plan", "premium")
    .build();

if (client.isEnabled("premium-feature", context)) {
    // Feature is enabled for this user
}
```

## Feature Variants

Variants (A/B testing, progressive rollouts) are parsed directly from the same
definitions payload that drives `isEnabled` and assigned entirely on the
client — there is no separate network fetch. Assignment follows
`Microsoft.FeatureManagement`'s `IVariantFeatureManager` precedence
(user → group → percentile → default) bit-for-bit, including `StatusOverride`
semantics, and is verified against a gold corpus generated from the real
`Microsoft.FeatureManagement` 4.7.0 library.

```java
VariantResult variant = client.getVariant("checkout-flow");
if (variant != null) {
    String name = variant.getName();                 // e.g. "B"
    Object configValue = variant.getConfigurationValue();
    boolean effectiveEnabled = variant.isEnabled();   // reflects any StatusOverride
}

// Shorthand for just the configuration value
Object configValue = client.getVariantValue("checkout-flow");

// With an explicit context (falls back to the current thread context otherwise)
EvaluationContext context = EvaluationContext.builder().identity("user-123").build();
VariantResult targeted = client.getVariant("checkout-flow", context);

// Async equivalents
client.getVariantAsync("checkout-flow").thenAccept(v -> { /* ... */ });
```

`getVariant` returns `null` when the feature has no variants configured, or
when assignment resolves to no variant (no matching allocation rule and no
default configured for the branch that ran). A variant's `StatusOverride` can
flip `VariantResult#isEnabled()` independently of the feature's own
filter-based `isEnabled` result — check `variant.isEnabled()` when a variant
is meant to act as a kill switch.

> **Migrating from 1.x:** prior to 2.0.0, variants used a dual-rail model —
> a separate `evaluated-variants-signed` fetch, gated behind
> `TogglyConfig.enableVariants`. That rail has been removed entirely.
> Variants and allocation rules now live on the same definitions payload; no
> configuration flag is needed, and `enableVariants` no longer exists. See
> [CHANGELOG.md](CHANGELOG.md) for details.

## Spring MVC Integration

### Controller Annotations

```java
@RestController
public class MyController {

    @GetMapping("/beta-feature")
    @FeatureGate("beta-feature")
    public ResponseEntity<String> betaFeature() {
        return ResponseEntity.ok("Beta feature!");
    }

    @GetMapping("/dashboard")
    public String dashboard(@FeatureFlag("new-dashboard") boolean useNew) {
        return useNew ? "dashboard-v2" : "dashboard-v1";
    }
}
```

### Context from Headers

Register the interceptor:

```java
@Configuration
public class WebConfig implements WebMvcConfigurer {
    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(new TogglyContextInterceptor(
            new HeaderContextResolver("X-User-Id", "X-User-Groups")
        ));
    }
}
```

## Spring WebFlux Integration

```java
@RestController
public class ReactiveController {
    private final ReactiveTogglyClient toggly;

    @GetMapping("/api/data")
    public Mono<Data> getData() {
        return toggly.isEnabled("new-api")
            .flatMap(enabled -> enabled
                ? newDataService.getData()
                : oldDataService.getData());
    }
}
```

## Caching

### Supported runtime and cache lines

The SDK is compiled for Java 17 and is tested on Java 17, 21, and 25.

- `toggly-cache-caffeine` uses Caffeine 3.2.4.
- `toggly-cache-redis` retains the Jedis 5.1 line (currently 5.1.5) and its
  existing `io.toggly.cache.redis` imports.
- `toggly-cache-redis-jedis8` resolves Jedis 8.0.2 (published floor; host fixtures
  prove newer 8.x patches). Import
  `io.toggly.cache.redis.jedis8.RedisCachingSnapshotProvider` when using it.

Choose one Redis adapter artifact per application. Both use the same cache key
format and serialized snapshot data, so changing the selected adapter does not
delete or rewrite existing Redis entries.

### Caffeine (In-Memory)

```java
SnapshotProvider cachedProvider = new CaffeineCachingSnapshotProvider(
    new HttpSnapshotProvider(config),
    CaffeineCacheConfig.builder()
        .expireAfterWrite(Duration.ofMinutes(5))
        .refreshAfterWrite(Duration.ofMinutes(1))
        .build()
);

TogglyClient client = new TogglyClient(config, cachedProvider);
```

### Redis (Distributed)

```java
SnapshotProvider redisProvider = new RedisCachingSnapshotProvider(
    new HttpSnapshotProvider(config),
    RedisCacheConfig.builder()
        .host("redis.example.com")
        .port(6379)
        .ttl(Duration.ofMinutes(5))
        .build()
);
```

## Custom Evaluators

Register custom filter evaluators:

```java
client.getRegistry().register("MyCustomFilter",
    (filter, featureKey, context) -> {
        String value = filter.getStringParameter("value");
        return "expected".equals(value);
    });
```

## Actuator Endpoints

When using Spring Boot Actuator:

- `GET /actuator/toggly` - List all features and states
- `GET /actuator/toggly/{key}` - Get specific feature info
- `POST /actuator/toggly` - Refresh definitions

## Requirements

- Java 17+ (CI also tests JDK 21 and 25)
- Spring Boot 3.5.x via `toggly-spring-boot-starter`, or Boot 4.2.x via `toggly-spring-boot4-starter`
- Spring Framework 6.2+ or 7.0+/7.1.x for MVC/WebFlux (`provided` scope; CI proves 6.2, 7.0, and 7.1)

## Documentation

Full documentation: [https://docs.toggly.io/sdks/java](https://docs.toggly.io/sdks/java)

## License

MIT License - see [LICENSE](LICENSE) for details.
