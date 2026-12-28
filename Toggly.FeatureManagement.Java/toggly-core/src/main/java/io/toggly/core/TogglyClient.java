package io.toggly.core;

import io.toggly.core.config.TogglyConfig;
import io.toggly.core.context.ContextHolder;
import io.toggly.core.context.EntityContextRegistry;
import io.toggly.core.context.EvaluationContext;
import io.toggly.core.eval.EvaluationEngine;
import io.toggly.core.eval.EvaluatorRegistry;
import io.toggly.core.exception.TogglyConfigException;
import io.toggly.core.eval.VariantAllocator;
import io.toggly.core.eval.VariantAssignment;
import io.toggly.core.model.FeatureDefinition;
import io.toggly.core.model.FeatureRequirement;
import io.toggly.core.model.FeatureValueType;
import io.toggly.core.model.MetricDefinition;
import io.toggly.core.model.VariantDefinition;
import io.toggly.core.model.VariantResult;
import io.toggly.core.snapshot.FeatureSnapshot;
import io.toggly.core.snapshot.HttpSnapshotProvider;
import io.toggly.core.snapshot.SnapshotProvider;
import io.toggly.core.telemetry.FeatureUsageScope;
import io.toggly.core.telemetry.MetricsFeatureOptions;
import io.toggly.core.telemetry.TelemetryRuntime;
import io.toggly.core.util.FeatureValueCodec;
import io.toggly.core.util.VariantValueCodec;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import java.util.function.Supplier;
import java.util.logging.Level;
import java.util.logging.Logger;
import java.util.stream.Collectors;

/**
 * Main client for Toggly feature flag management.
 *
 * <p>This is the primary entry point for evaluating feature flags.</p>
 *
 * <h2>Basic Usage:</h2>
 * <pre>{@code
 * TogglyConfig config = TogglyConfig.builder()
 *     .appKey("your-app-key")
 *     .environment("Production")
 *     .build();
 *
 * TogglyClient client = new TogglyClient(config);
 *
 * if (client.isEnabled("my-feature")) {
 *     // Feature is enabled
 * }
 * }</pre>
 *
 * <h2>With Context:</h2>
 * <pre>{@code
 * EvaluationContext context = EvaluationContext.builder()
 *     .identity("user-123")
 *     .group("beta-testers")
 *     .build();
 *
 * if (client.isEnabled("my-feature", context)) {
 *     // Feature is enabled for this user
 * }
 * }</pre>
 */
public final class TogglyClient implements AutoCloseable {

    private static final Logger LOGGER = Logger.getLogger(TogglyClient.class.getName());

    private final TogglyConfig config;
    private final SnapshotProvider snapshotProvider;
    private final EvaluationEngine evaluationEngine;
    private final boolean ownsProvider;
    private final TelemetryRuntime telemetry;

    /**
     * Creates a client with the specified configuration.
     *
     * @param config the Toggly configuration
     */
    public TogglyClient(TogglyConfig config) {
        this(config, null, null, null);
    }

    /**
     * Creates a client with custom snapshot provider.
     *
     * @param config the Toggly configuration
     * @param snapshotProvider custom snapshot provider (null for default HTTP provider)
     */
    public TogglyClient(TogglyConfig config, SnapshotProvider snapshotProvider) {
        this(config, snapshotProvider, null, null);
    }

    /**
     * Creates a client with custom components.
     *
     * @param config the Toggly configuration
     * @param snapshotProvider custom snapshot provider (null for default HTTP provider)
     * @param registry custom evaluator registry (null for default)
     */
    public TogglyClient(TogglyConfig config, SnapshotProvider snapshotProvider, EvaluatorRegistry registry) {
        this(config, snapshotProvider, registry, null);
    }

    /**
     * Creates a client with custom components and optional telemetry runtime (tests).
     *
     * @param config the Toggly configuration
     * @param snapshotProvider custom snapshot provider (null for default HTTP provider)
     * @param registry custom evaluator registry (null for default)
     * @param telemetry pre-built telemetry runtime (null to create from config)
     */
    public TogglyClient(
            TogglyConfig config,
            SnapshotProvider snapshotProvider,
            EvaluatorRegistry registry,
            TelemetryRuntime telemetry) {
        if (config == null) {
            throw new TogglyConfigException("Configuration must not be null");
        }
        if (config.getAppKey() == null || config.getAppKey().isEmpty()) {
            throw new TogglyConfigException("App key must be configured");
        }

        this.config = config;

        if (snapshotProvider != null) {
            this.snapshotProvider = snapshotProvider;
            this.ownsProvider = false;
        } else {
            this.snapshotProvider = new HttpSnapshotProvider(config);
            this.ownsProvider = true;
        }

        this.evaluationEngine = new EvaluationEngine(registry);
        EntityContextRegistry.registerAtStartup(config);

        if (telemetry != null) {
            this.telemetry = telemetry;
        } else {
            this.telemetry = TelemetryRuntime.builder()
                    .appKey(config.getAppKey())
                    .environment(config.getEnvironment())
                    .metricsBaseUrl(config.getMetricsBaseUrl())
                    .enableUsageTracking(config.isEnableUsageTracking())
                    .enableMetrics(config.isEnableMetrics())
                    .systemMetrics(config.isSystemMetrics())
                    .usageFlushInterval(config.getUsageFlushInterval())
                    .metricsFlushInterval(config.getMetricsFlushInterval())
                    .instanceName(config.getInstanceName())
                    .appVersion(config.getAppVersion())
                    .build();
        }
        this.telemetry.start();
        this.snapshotProvider.setDefinitionCacheRecorder(this.telemetry);
    }

    /**
     * Gets the configuration.
     *
     * @return the configuration
     */
    public TogglyConfig getConfig() {
        return config;
    }

    /**
     * Gets the evaluator registry for registering custom evaluators.
     *
     * @return the evaluator registry
     */
    public EvaluatorRegistry getRegistry() {
        return evaluationEngine.getRegistry();
    }

    // ========== Feature Evaluation ==========

    /**
     * Checks if a feature is enabled using the current thread context.
     *
     * @param featureKey the feature key
     * @return true if the feature is enabled
     */
    public boolean isEnabled(String featureKey) {
        return isEnabled(featureKey, ContextHolder.getContext());
    }

    /**
     * Checks if a feature is enabled for the given context.
     *
     * @param featureKey the feature key
     * @param context the evaluation context
     * @return true if the feature is enabled
     */
    public boolean isEnabled(String featureKey, EvaluationContext context) {
        if (featureKey == null || featureKey.isEmpty()) {
            return false;
        }

        try {
            FeatureSnapshot snapshot = snapshotProvider.getSnapshot();
            FeatureDefinition definition = snapshot.getFeature(featureKey);

            EvaluationContext effectiveContext = resolveContext(context);

            boolean enabled = evaluationEngine.evaluateWithDefaults(
                    definition,
                    effectiveContext,
                    featureKey,
                    config.getFeatureDefaults(),
                    config.getDefaultFeatureState());
            recordCheck(featureKey, enabled, effectiveContext);
            return enabled;
        } catch (Exception e) {
            LOGGER.log(Level.WARNING, e, () -> "Error evaluating feature: " + featureKey);
            return config.getDefaultFeatureState();
        }
    }

    /**
     * Checks if a feature is enabled asynchronously.
     *
     * @param featureKey the feature key
     * @return a future that completes with the evaluation result
     */
    public CompletableFuture<Boolean> isEnabledAsync(String featureKey) {
        return isEnabledAsync(featureKey, ContextHolder.getContext());
    }

    /**
     * Checks if a feature is enabled asynchronously with context.
     *
     * @param featureKey the feature key
     * @param context the evaluation context
     * @return a future that completes with the evaluation result
     */
    public CompletableFuture<Boolean> isEnabledAsync(String featureKey, EvaluationContext context) {
        EvaluationContext effectiveContext = resolveContext(context);
        return snapshotProvider.getSnapshotAsync()
                .thenApply(snapshot -> {
                    if (featureKey == null || featureKey.isEmpty()) {
                        return false;
                    }
                    FeatureDefinition definition = snapshot.getFeature(featureKey);
                    boolean enabled = evaluationEngine.evaluateWithDefaults(
                            definition,
                            effectiveContext,
                            featureKey,
                            config.getFeatureDefaults(),
                            config.getDefaultFeatureState());
                    recordCheck(featureKey, enabled, effectiveContext);
                    return enabled;
                })
                .exceptionally(e -> {
                    LOGGER.log(Level.WARNING, e, () -> "Async error evaluating feature: " + featureKey);
                    return config.getDefaultFeatureState();
                });
    }

    // ========== Feature Variants ==========
    //
    // Catalog-local: variants and allocation rules are parsed directly from
    // the same definitions/definitions-signed payload that drives isEnabled
    // (see FeatureDefinition#getVariants / #getAllocation). Assignment runs
    // entirely on the client via VariantAllocator, matching
    // Microsoft.FeatureManagement's IVariantFeatureManager bit-for-bit — no
    // separate network fetch. This is a public assignment API, distinct from
    // the "variant" label recorded by recordUsage/recordView for telemetry.

    /**
     * Gets the variant assigned for a feature using the current thread context.
     *
     * <p>Returns {@code null} when the feature has no variants configured, or
     * when assignment resolves to no variant (e.g. no matching allocation and
     * no default configured for the branch that ran).</p>
     *
     * @param featureKey the feature key
     * @return the assigned variant, or null if unavailable
     */
    public VariantResult getVariant(String featureKey) {
        return getVariant(featureKey, ContextHolder.getContext());
    }

    /**
     * Gets the variant assigned for a feature for the given context.
     *
     * @param featureKey the feature key
     * @param context the evaluation context
     * @return the assigned variant, or null if unavailable
     */
    public VariantResult getVariant(String featureKey, EvaluationContext context) {
        if (featureKey == null || featureKey.isEmpty()) {
            return null;
        }
        try {
            FeatureSnapshot snapshot = snapshotProvider.getSnapshot();
            FeatureDefinition definition = snapshot.getFeature(featureKey);
            EvaluationContext effectiveContext = resolveContext(context);
            boolean enabled = evaluationEngine.evaluateWithDefaults(
                    definition,
                    effectiveContext,
                    featureKey,
                    config.getFeatureDefaults(),
                    config.getDefaultFeatureState());
            VariantAssignment assignment = VariantAllocator.assign(definition, enabled, effectiveContext);
            return toVariantResult(assignment);
        } catch (Exception e) {
            LOGGER.log(Level.WARNING, e, () -> "Error resolving variant for feature: " + featureKey);
            return null;
        }
    }

    /**
     * Gets the variant assigned for a feature asynchronously, using the
     * current thread context.
     *
     * @param featureKey the feature key
     * @return a future that completes with the assigned variant, or null if unavailable
     */
    public CompletableFuture<VariantResult> getVariantAsync(String featureKey) {
        return getVariantAsync(featureKey, ContextHolder.getContext());
    }

    /**
     * Gets the variant assigned for a feature asynchronously, for the given context.
     *
     * @param featureKey the feature key
     * @param context the evaluation context
     * @return a future that completes with the assigned variant, or null if unavailable
     */
    public CompletableFuture<VariantResult> getVariantAsync(String featureKey, EvaluationContext context) {
        if (featureKey == null || featureKey.isEmpty()) {
            return CompletableFuture.completedFuture(null);
        }
        EvaluationContext effectiveContext = resolveContext(context);
        return snapshotProvider.getSnapshotAsync()
                .thenApply(snapshot -> {
                    FeatureDefinition definition = snapshot.getFeature(featureKey);
                    boolean enabled = evaluationEngine.evaluateWithDefaults(
                            definition,
                            effectiveContext,
                            featureKey,
                            config.getFeatureDefaults(),
                            config.getDefaultFeatureState());
                    VariantAssignment assignment = VariantAllocator.assign(definition, enabled, effectiveContext);
                    return toVariantResult(assignment);
                })
                .exceptionally(e -> {
                    LOGGER.log(Level.WARNING, e, () -> "Async error resolving variant for feature: " + featureKey);
                    return null;
                });
    }

    /**
     * Gets the configuration value of the assigned variant for a feature,
     * using the current thread context.
     *
     * @param featureKey the feature key
     * @return the variant's configuration value, or null if no variant is assigned
     */
    public Object getVariantValue(String featureKey) {
        return getVariantValue(featureKey, ContextHolder.getContext());
    }

    /**
     * Gets the configuration value of the assigned variant for a feature,
     * for the given context.
     *
     * @param featureKey the feature key
     * @param context the evaluation context
     * @return the variant's configuration value, or null if no variant is assigned
     */
    public Object getVariantValue(String featureKey, EvaluationContext context) {
        VariantResult variant = getVariant(featureKey, context);
        return variant != null ? variant.getConfigurationValue() : null;
    }

    /**
     * Soft-binds the assigned variant configuration as {@code type}.
     *
     * <p>Returns {@code null} when no variant is assigned or the payload cannot
     * be bound as {@code type} (never throws solely for shape mismatch). Uses
     * Jackson when on the classpath; otherwise only {@link Class#isInstance}
     * casts succeed.</p>
     *
     * @param type the target class
     * @param featureKey the feature key
     * @param <T> target type
     * @return bound value, or null
     */
    public <T> T getVariantValue(Class<T> type, String featureKey) {
        return getVariantValue(type, featureKey, ContextHolder.getContext());
    }

    /**
     * Soft-binds the assigned variant configuration as {@code type} for the
     * given context. See {@link #getVariantValue(Class, String)}.
     *
     * @param type the target class
     * @param featureKey the feature key
     * @param context the evaluation context
     * @param <T> target type
     * @return bound value, or null
     */
    public <T> T getVariantValue(Class<T> type, String featureKey, EvaluationContext context) {
        return VariantValueCodec.decode(getVariantValue(featureKey, context), type);
    }

    /**
     * Soft-binds the assigned variant configuration as {@code type}.
     *
     * @param type the target class
     * @param featureKey the feature key
     * @param <T> target type
     * @return optional of bound value, or empty on missing / mismatch
     */
    public <T> Optional<T> getVariantValueOptional(Class<T> type, String featureKey) {
        return getVariantValueOptional(type, featureKey, ContextHolder.getContext());
    }

    /**
     * Soft-binds the assigned variant configuration as {@code type} for the
     * given context.
     *
     * @param type the target class
     * @param featureKey the feature key
     * @param context the evaluation context
     * @param <T> target type
     * @return optional of bound value, or empty on missing / mismatch
     */
    public <T> Optional<T> getVariantValueOptional(
            Class<T> type, String featureKey, EvaluationContext context) {
        return VariantValueCodec.decodeOptional(getVariantValue(featureKey, context), type);
    }

    // ========== Typed Flag Value Getters (OPS-2102) ==========
    //
    // Soft-decode a flag's own catalog value (FeatureDefinition#getValue) by
    // its declared FeatureDefinition#getValueType, distinct from the variant
    // configuration getters above. Soft-null (return null) on a missing
    // feature, a disabled flag, a declared-type mismatch, or a decode
    // failure — never throw solely for shape mismatch.

    /**
     * Soft-null carrier for a flag's resolved catalog value + declared type.
     * Prefer a typed holder over {@code Object[]} so callers never deal with
     * a null-array sentinel (java:S1168).
     */
    private static final class ResolvedValue {
        private final Object raw;
        private final FeatureValueType valueType;

        private ResolvedValue(Object raw, FeatureValueType valueType) {
            this.raw = raw;
            this.valueType = valueType;
        }
    }

    /**
     * Returns the resolved catalog value for a flag using the current thread
     * context, or {@code null} on an unknown feature or a disabled flag.
     */
    private ResolvedValue resolveEnabledFlagValue(String featureKey, EvaluationContext context) {
        if (featureKey == null || featureKey.isEmpty()) {
            return null;
        }
        try {
            FeatureSnapshot snapshot = snapshotProvider.getSnapshot();
            FeatureDefinition definition = snapshot.getFeature(featureKey);
            if (definition == null) {
                return null;
            }
            EvaluationContext effectiveContext = resolveContext(context);
            boolean enabled = evaluationEngine.evaluateWithDefaults(
                    definition,
                    effectiveContext,
                    featureKey,
                    config.getFeatureDefaults(),
                    config.getDefaultFeatureState());
            recordCheck(featureKey, enabled, effectiveContext);
            if (!enabled) {
                return null;
            }
            return new ResolvedValue(definition.getValue(), definition.getValueType());
        } catch (Exception e) {
            LOGGER.log(Level.WARNING, e, () -> "Error resolving flag value for feature: " + featureKey);
            return null;
        }
    }

    /**
     * Returns the flag's value as a {@link String}, using the current thread
     * context. Soft-nulls on a missing feature, a disabled flag, a declared
     * {@code valueType} mismatch, or a non-string value.
     *
     * @param featureKey the feature key
     * @return the string value, or null
     */
    public String getStringValue(String featureKey) {
        return getStringValue(featureKey, ContextHolder.getContext());
    }

    /**
     * Returns the flag's value as a {@link String} for the given context.
     * See {@link #getStringValue(String)}.
     *
     * @param featureKey the feature key
     * @param context the evaluation context
     * @return the string value, or null
     */
    public String getStringValue(String featureKey, EvaluationContext context) {
        ResolvedValue source = resolveEnabledFlagValue(featureKey, context);
        if (source == null) {
            return null;
        }
        return FeatureValueCodec.decodeString(source.raw, source.valueType);
    }

    /**
     * Returns the flag's value as a finite {@link Double}, using the current
     * thread context. Soft-nulls on a missing feature, a disabled flag, a
     * declared {@code valueType} mismatch, or a non-numeric value.
     *
     * @param featureKey the feature key
     * @return the numeric value, or null
     */
    public Double getNumberValue(String featureKey) {
        return getNumberValue(featureKey, ContextHolder.getContext());
    }

    /**
     * Returns the flag's value as a finite {@link Double} for the given
     * context. See {@link #getNumberValue(String)}.
     *
     * @param featureKey the feature key
     * @param context the evaluation context
     * @return the numeric value, or null
     */
    public Double getNumberValue(String featureKey, EvaluationContext context) {
        ResolvedValue source = resolveEnabledFlagValue(featureKey, context);
        if (source == null) {
            return null;
        }
        return FeatureValueCodec.decodeNumber(source.raw, source.valueType);
    }

    /**
     * Returns the flag's value as a parsed JSON object/array ({@code Map}/
     * {@code List}), using the current thread context. Soft-nulls on a
     * missing feature, a disabled flag, a declared {@code valueType}
     * mismatch, or an undecodable value.
     *
     * @param featureKey the feature key
     * @return the parsed JSON value, or null
     */
    public Object getJsonValue(String featureKey) {
        return getJsonValue(featureKey, ContextHolder.getContext());
    }

    /**
     * Returns the flag's value as a parsed JSON object/array for the given
     * context. See {@link #getJsonValue(String)}.
     *
     * @param featureKey the feature key
     * @param context the evaluation context
     * @return the parsed JSON value, or null
     */
    public Object getJsonValue(String featureKey, EvaluationContext context) {
        ResolvedValue source = resolveEnabledFlagValue(featureKey, context);
        if (source == null) {
            return null;
        }
        return FeatureValueCodec.decodeJson(source.raw, source.valueType);
    }

    /**
     * Returns the flag's value as an {@link java.time.OffsetDateTime} parsed
     * from an ISO-8601 string, using the current thread context. Soft-nulls
     * on a missing feature, a disabled flag, a declared {@code valueType}
     * mismatch, or an unparsable value.
     *
     * @param featureKey the feature key
     * @return the parsed datetime, or null
     */
    public java.time.OffsetDateTime getDateTimeValue(String featureKey) {
        return getDateTimeValue(featureKey, ContextHolder.getContext());
    }

    /**
     * Returns the flag's value as an {@link java.time.OffsetDateTime} for the
     * given context. See {@link #getDateTimeValue(String)}.
     *
     * @param featureKey the feature key
     * @param context the evaluation context
     * @return the parsed datetime, or null
     */
    public java.time.OffsetDateTime getDateTimeValue(String featureKey, EvaluationContext context) {
        ResolvedValue source = resolveEnabledFlagValue(featureKey, context);
        if (source == null) {
            return null;
        }
        return FeatureValueCodec.decodeDateTime(source.raw, source.valueType);
    }

    private VariantResult toVariantResult(VariantAssignment assignment) {
        if (assignment == null || assignment.getVariantName() == null) {
            return null;
        }
        VariantDefinition variantDefinition = assignment.getVariantDefinition();
        Object configurationValue = variantDefinition != null ? variantDefinition.getConfigurationValue() : null;
        return new VariantResult(assignment.getVariantName(), configurationValue, assignment.isEnabled());
    }

    // ========== Feature Gate ==========

    /**
     * Evaluates a gate that requires ALL features to be enabled.
     *
     * @param featureKeys the feature keys to check
     * @return true if all features are enabled
     */
    public boolean allEnabled(List<String> featureKeys) {
        return gate(featureKeys, FeatureRequirement.ALL, false, ContextHolder.getContext());
    }

    /**
     * Evaluates a gate that requires ANY feature to be enabled.
     *
     * @param featureKeys the feature keys to check
     * @return true if any feature is enabled
     */
    public boolean anyEnabled(List<String> featureKeys) {
        return gate(featureKeys, FeatureRequirement.ANY, false, ContextHolder.getContext());
    }

    /**
     * Evaluates a gate that requires NONE of the features to be enabled.
     *
     * @param featureKeys the feature keys to check
     * @return true if none of the features are enabled
     */
    public boolean noneEnabled(List<String> featureKeys) {
        return gate(featureKeys, FeatureRequirement.ANY, true, ContextHolder.getContext());
    }

    /**
     * Evaluates a feature gate.
     *
     * @param featureKeys the feature keys
     * @param requirement ALL or ANY
     * @param negate whether to negate the result
     * @param context the evaluation context
     * @return true if the gate passes
     */
    public boolean gate(List<String> featureKeys, FeatureRequirement requirement,
                        boolean negate, EvaluationContext context) {
        try {
            FeatureSnapshot snapshot = snapshotProvider.getSnapshot();
            EvaluationContext effectiveContext = resolveContext(context);

            return evaluationEngine.evaluateGate(
                    snapshot.getFeatures(),
                    featureKeys,
                    effectiveContext,
                    requirement,
                    negate);
        } catch (Exception e) {
            LOGGER.log(Level.WARNING, "Error evaluating gate", e);
            return !negate && config.getDefaultFeatureState();
        }
    }

    // ========== Conditional Execution ==========

    /**
     * Executes an action if the feature is enabled.
     *
     * @param featureKey the feature key
     * @param action the action to execute
     * @return true if the action was executed
     */
    public boolean ifEnabled(String featureKey, Runnable action) {
        if (isEnabled(featureKey)) {
            action.run();
            return true;
        }
        return false;
    }

    /**
     * Executes one of two actions based on feature state.
     *
     * @param featureKey the feature key
     * @param enabledAction action when enabled
     * @param disabledAction action when disabled
     */
    public void ifEnabledElse(String featureKey, Runnable enabledAction, Runnable disabledAction) {
        if (isEnabled(featureKey)) {
            enabledAction.run();
        } else {
            disabledAction.run();
        }
    }

    /**
     * Gets a value based on feature state.
     *
     * @param featureKey the feature key
     * @param enabledValue value when enabled
     * @param disabledValue value when disabled
     * @param <T> the value type
     * @return the appropriate value
     */
    public <T> T getValue(String featureKey, T enabledValue, T disabledValue) {
        return isEnabled(featureKey) ? enabledValue : disabledValue;
    }

    /**
     * Gets a value from a supplier based on feature state.
     *
     * @param featureKey the feature key
     * @param enabledSupplier supplier when enabled
     * @param disabledSupplier supplier when disabled
     * @param <T> the value type
     * @return the appropriate value
     */
    public <T> T getValue(String featureKey, Supplier<T> enabledSupplier, Supplier<T> disabledSupplier) {
        return isEnabled(featureKey) ? enabledSupplier.get() : disabledSupplier.get();
    }

    // ========== Feature Definitions ==========

    /**
     * Gets all feature keys.
     *
     * @return set of feature keys
     */
    public Set<String> getFeatureKeys() {
        return snapshotProvider.getSnapshot().getFeatures().keySet();
    }

    /**
     * Gets a feature definition.
     *
     * @param featureKey the feature key
     * @return the definition or null
     */
    public FeatureDefinition getFeatureDefinition(String featureKey) {
        return snapshotProvider.getSnapshot().getFeature(featureKey);
    }

    /**
     * Gets all feature definitions.
     *
     * @return map of feature key to definition
     */
    public Map<String, FeatureDefinition> getAllFeatures() {
        return snapshotProvider.getSnapshot().getFeatures();
    }

    /**
     * Evaluates all features and returns their states.
     *
     * @return map of feature key to enabled state
     */
    public Map<String, Boolean> evaluateAll() {
        return evaluateAll(ContextHolder.getContext());
    }

    /**
     * Evaluates all features with context and returns their states.
     *
     * @param context the evaluation context
     * @return map of feature key to enabled state
     */
    public Map<String, Boolean> evaluateAll(EvaluationContext context) {
        return snapshotProvider.getSnapshot().getFeatures().keySet().stream()
                .collect(Collectors.toMap(
                        key -> key,
                        key -> isEnabled(key, context)));
    }

    // ========== Metrics ==========

    /**
     * Gets a metric definition.
     *
     * @param metricKey the metric key
     * @return the metric definition or null
     */
    public MetricDefinition getMetricDefinition(String metricKey) {
        return snapshotProvider.getSnapshot().getMetrics().get(metricKey);
    }

    /**
     * Gets all metric definitions.
     *
     * @return map of metric key to definition
     */
    public Map<String, MetricDefinition> getAllMetrics() {
        return snapshotProvider.getSnapshot().getMetrics();
    }

    // ========== Usage + business metrics telemetry ==========

    /**
     * Records a feature "used" interaction (usage telemetry).
     *
     * @param featureKey the feature key
     */
    public void recordUsage(String featureKey) {
        recordUsage(featureKey, null, null);
    }

    /**
     * Records a feature "used" interaction with identity.
     *
     * @param featureKey the feature key
     * @param identity optional identity for unique hashing
     */
    public void recordUsage(String featureKey, String identity) {
        recordUsage(featureKey, identity, null);
    }

    /**
     * Records a feature "used" interaction with identity and variant.
     *
     * @param featureKey the feature key
     * @param identity optional identity
     * @param variant variant name (default {@code enabled})
     */
    public void recordUsage(String featureKey, String identity, String variant) {
        if (featureKey == null || featureKey.isEmpty() || telemetry == null) {
            return;
        }
        String resolvedIdentity = identity != null ? identity : resolveIdentity();
        if (variant != null) {
            telemetry.recordUsage(featureKey, resolvedIdentity, variant);
        } else {
            telemetry.recordUsage(featureKey, resolvedIdentity);
        }
    }

    /**
     * Begin a usage scope (attempt recorded immediately; duration/errors on close).
     * Does not evaluate the feature flag.
     */
    public FeatureUsageScope beginUsage(String featureKey, String identity, String variant) {
        if (featureKey == null || featureKey.isEmpty() || telemetry == null) {
            return FeatureUsageScope.noop();
        }
        String resolvedIdentity = identity != null ? identity : resolveIdentity();
        return telemetry.beginUsage(resolvedIdentity, variant, featureKey);
    }

    /**
     * Begin a usage scope for one feature (default variant {@code enabled}).
     */
    public FeatureUsageScope beginUsage(String featureKey) {
        return beginUsage(featureKey, null, "enabled");
    }

    /**
     * Run an action inside a usage scope. Failures propagate after counting.
     */
    public void use(String featureKey, Runnable action) {
        use(featureKey, scope -> {
            action.run();
            return null;
        });
    }

    /**
     * Run an action with an explicit scope (for {@link FeatureUsageScope#fail()}).
     * Prefer {@link #useCallable(String, java.util.concurrent.Callable)} when the work can
     * throw checked {@link InterruptedException} (treated as cancellation).
     */
    public <T> T use(String featureKey, java.util.function.Function<FeatureUsageScope, T> action) {
        if (action == null) {
            throw new IllegalArgumentException("action");
        }
        if (featureKey == null || featureKey.isEmpty() || telemetry == null) {
            return action.apply(FeatureUsageScope.noop());
        }
        try (FeatureUsageScope scope = beginUsage(featureKey)) {
            try {
                return action.apply(scope);
            } catch (RuntimeException e) {
                if (isInterrupted(e)) {
                    scope.markCancelled();
                    Thread.currentThread().interrupt();
                    throw e;
                }
                scope.fail();
                throw e;
            } catch (Error e) { // NOSONAR java:S1181 — usage scopes must not treat Error as success
                // Must not complete as success when the JVM Error unwinds the scope.
                scope.fail();
                throw e;
            }
        }
    }

    /**
     * Run callable work inside a usage scope. {@link InterruptedException} is cancellation
     * (attempt only); other failures call {@link FeatureUsageScope#fail()}.
     */
    public <T> T useCallable(String featureKey, java.util.concurrent.Callable<T> action) throws Exception {
        if (action == null) {
            throw new IllegalArgumentException("action");
        }
        if (featureKey == null || featureKey.isEmpty() || telemetry == null) {
            return action.call();
        }
        try (FeatureUsageScope scope = beginUsage(featureKey)) {
            try {
                return action.call();
            } catch (InterruptedException e) {
                scope.markCancelled();
                Thread.currentThread().interrupt();
                throw e;
            } catch (Exception e) {
                if (isInterrupted(e)) {
                    scope.markCancelled();
                    Thread.currentThread().interrupt();
                    throw e;
                }
                scope.fail();
                throw e;
            } catch (Error e) { // NOSONAR java:S1181 — usage scopes must not treat Error as success
                scope.fail();
                throw e;
            }
        }
    }

    private static boolean isInterrupted(Throwable error) {
        for (Throwable cursor = error; cursor != null; cursor = cursor.getCause()) {
            if (cursor instanceof InterruptedException) {
                return true;
            }
        }
        return Thread.currentThread().isInterrupted();
    }

    /**
     * Records a feature "viewed" event (usage telemetry).
     *
     * @param featureKey the feature key
     */
    public void recordView(String featureKey) {
        recordView(featureKey, null, null);
    }

    /**
     * Records a feature "viewed" event with identity.
     *
     * @param featureKey the feature key
     * @param identity optional identity for unique hashing
     */
    public void recordView(String featureKey, String identity) {
        recordView(featureKey, identity, null);
    }

    /**
     * Records a feature "viewed" event with identity and variant.
     *
     * @param featureKey the feature key
     * @param identity optional identity
     * @param variant variant name (default {@code enabled})
     */
    public void recordView(String featureKey, String identity, String variant) {
        if (featureKey == null || featureKey.isEmpty() || telemetry == null) {
            return;
        }
        String resolvedIdentity = identity != null ? identity : resolveIdentity();
        if (variant != null) {
            telemetry.recordView(featureKey, resolvedIdentity, variant);
        } else {
            telemetry.recordView(featureKey, resolvedIdentity);
        }
    }

    /**
     * Aggregates a measurement (trip odometer) under {@code variantValues}.
     *
     * @param metric the metric name
     * @param value value to add
     */
    public void measure(String metric, double value) {
        measure(metric, value, null);
    }

    /**
     * Aggregates a measurement with optional feature/variant correlation.
     *
     * @param metric the metric name
     * @param value value to add
     * @param options optional feature/variant
     */
    public void measure(String metric, double value, MetricsFeatureOptions options) {
        if (metric == null || metric.isEmpty() || telemetry == null) {
            return;
        }
        telemetry.measure(metric, value, options);
    }

    /**
     * Increments a counter by 1.
     *
     * @param metric the metric name
     */
    public void incrementCounter(String metric) {
        incrementCounter(metric, 1.0, null);
    }

    /**
     * Increments a counter by {@code value}.
     *
     * @param metric the metric name
     * @param value amount to add
     */
    public void incrementCounter(String metric, double value) {
        incrementCounter(metric, value, null);
    }

    /**
     * Increments a counter with optional feature/variant correlation.
     *
     * @param metric the metric name
     * @param value amount to add
     * @param options optional feature/variant
     */
    public void incrementCounter(String metric, double value, MetricsFeatureOptions options) {
        if (metric == null || metric.isEmpty() || telemetry == null) {
            return;
        }
        telemetry.incrementCounter(metric, value, options);
    }

    /**
     * Records a point-in-time observation (gauge).
     *
     * @param metric the metric name
     * @param value observed value
     */
    public void observe(String metric, double value) {
        observe(metric, value, null);
    }

    /**
     * Records a point-in-time observation with optional feature/variant correlation.
     *
     * @param metric the metric name
     * @param value observed value
     * @param options optional feature/variant
     */
    public void observe(String metric, double value, MetricsFeatureOptions options) {
        if (metric == null || metric.isEmpty() || telemetry == null) {
            return;
        }
        telemetry.observe(metric, value, options);
    }

    /**
     * Flushes pending usage and metrics immediately.
     */
    public void flushTelemetry() {
        if (telemetry != null) {
            telemetry.flushAll();
        }
    }

    // ========== Refresh ==========

    /**
     * Manually refreshes the feature definitions.
     */
    public void refresh() {
        snapshotProvider.refresh();
    }

    /**
     * Manually refreshes the feature definitions asynchronously.
     *
     * @return a future that completes when refresh is done
     */
    public CompletableFuture<Void> refreshAsync() {
        return snapshotProvider.refreshAsync().thenApply(s -> null);
    }

    /**
     * Clears cached feature definitions and JWKS.
     */
    public void clearCache() {
        snapshotProvider.clear();
    }

    /**
     * Registers a listener for snapshot changes.
     *
     * <p>Delegates to {@link SnapshotProvider#addRefreshListener(Consumer)}. Listeners run on
     * the thread that applied the snapshot (caller of {@link #refresh()}, a scheduled poll
     * thread, or a WebSocket callback thread, depending on the provider).</p>
     *
     * @param listener the listener to register
     */
    public void onRefresh(Consumer<FeatureSnapshot> listener) {
        snapshotProvider.addRefreshListener(listener);
    }

    // ========== Lifecycle ==========

    @Override
    public void close() {
        if (telemetry != null) {
            try {
                telemetry.close();
            } catch (Exception e) {
                LOGGER.log(Level.FINE, "Error closing telemetry", e);
            }
        }
        if (ownsProvider) {
            snapshotProvider.close();
        }
    }

    // ========== Private Helpers ==========

    private void recordCheck(String featureKey, boolean enabled, EvaluationContext context) {
        if (telemetry == null || !telemetry.isUsageEnabled()) {
            return;
        }
        String identity = context != null ? context.getIdentity() : null;
        if (identity == null) {
            identity = resolveIdentity();
        }
        telemetry.recordCheck(featureKey, enabled, identity);
    }

    private String resolveIdentity() {
        EvaluationContext held = ContextHolder.getContext();
        if (held != null && held.getIdentity() != null) {
            return held.getIdentity();
        }
        return config.getDefaultIdentity();
    }

    private EvaluationContext resolveContext(EvaluationContext context) {
        if (context != null) {
            // Merge with configured identity if not set
            if (context.getIdentity() == null && config.getDefaultIdentity() != null) {
                return EvaluationContext.builder()
                        .identity(config.getDefaultIdentity())
                        .groups(context.getGroups())
                        .traits(context.getTraits())
                        .build();
            }
            return context;
        }

        // Use configured identity
        if (config.getDefaultIdentity() != null) {
            return EvaluationContext.builder()
                    .identity(config.getDefaultIdentity())
                    .build();
        }

        return EvaluationContext.empty();
    }
}
