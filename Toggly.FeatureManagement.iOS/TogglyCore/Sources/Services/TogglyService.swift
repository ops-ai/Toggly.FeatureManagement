import Foundation
import CryptoKit

/// Core Toggly service for feature flag management.
/// Thread-safe actor that handles feature flag evaluation, caching, and lifecycle management.
public actor TogglyService {
    // MARK: - Configuration

    private let config: TogglyConfig
    private let storage: TogglyStorage
    private let groups: [String]
    private let claims: [URLQueryItem]
    private let telemetry: TelemetryReporter?
    private var systemMetricsCollector: SystemMetricsCollector?

    // MARK: - State

    private var definitions: EvaluatedDefinitions?
    private var features: FeatureFlags?
    /// Server-evaluated variant assignments when `config.enableVariants` is `true`; otherwise the
    /// plain rail's value envelopes (`getVariant` stays `nil` without `enableVariants`).
    private var variantDefs: EvaluatedVariantDefs?
    private var featuresLoading = false
    private var contextGeneration = 0
    private var completedFetch: (generation: Int, response: TogglyInitResponse)?
    private var identity: String?
    private var instanceId: String?
    private var disposed = false
    private let ownerId = UUID()
    private var cacheMutation: Task<Void, Never>?
    private var checkHandlers: [UUID: @Sendable (FeatureCheckSnapshot) -> Void] = [:]
    private var attribution: TelemetryReporter.Attribution {
        .init(instanceId: instanceId, identity: identity)
    }
    private var refreshTask: Task<Void, Never>?
    private var lastChecked: Date?
    private var lastSynced: Date?
    private var lastError: String?
    private var eTag: String?
    private var isInitialized = false
    private var networkState: NetworkState?
    private var appState: AppStateType = .active

    // MARK: - WebSocket

    private var webSocketTask: URLSessionWebSocketTask?
    private var wsConnected = false
    private var lastFallbackRefresh: Date = .distantPast
    private let fallbackRefreshInterval: TimeInterval = 20 * 60
    private let wsReconnectDelay: TimeInterval = 5
    private var wsListenTask: Task<Void, Never>?

    // MARK: - JWKS

    private var inMemoryJwks: JwkSet?

    // MARK: - Event Handling

    private var eventListeners: [UUID: TogglyEventListener] = [:]
    private var stateChangeHandlers: [UUID: FeatureStateChangeHandler] = [:]
    var stateChangeHandlerCount: Int { stateChangeHandlers.count + checkHandlers.count }

    // MARK: - Computed Properties

    /// Whether to show feature content during initial evaluation.
    public var shouldShowFeatureDuringEvaluation: Bool {
        config.showFeatureDuringEvaluation
    }

    /// Whether the SDK has been initialized.
    public var initialized: Bool {
        isInitialized
    }

    /// Current user identity.
    public var currentIdentity: String? {
        identity
    }

    /// Current feature flags (may be nil if not loaded).
    public var currentFeatures: FeatureFlags? {
        features
    }

    // MARK: - Initialization

    /// Creates a new Toggly service with the given configuration.
    /// - Parameter config: The configuration for the service.
    public init(config: TogglyConfig = TogglyConfig()) {
        self.groups = config.groups.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        self.claims = config.claims.keys.filter { !$0.isEmpty && !(config.claims[$0] ?? "").isEmpty }
            .sorted().prefix(20).map { URLQueryItem(name: "claim." + $0, value: config.claims[$0]) }
        self.identity = config.identity
        self.instanceId = Self.normalizedToken(config.instanceId)
        self.config = config
        self.storage = config.storage ?? MemoryStorage()
        if config.enableTelemetry,
           let key = config.appKey,
           !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            if let transport = config.telemetryTransport {
                self.telemetry = TelemetryReporter(
                    appKey: key, environment: config.environment,
                    instanceId: config.instanceId, identity: config.identity,
                    metricsBaseUrl: config.metricsBaseUrl,
                    telemetryFlushIntervalMs: config.telemetryFlushIntervalMs,
                    onDiagnostic: config.onTelemetryDiagnostic,
                    transport: transport
                )
            } else {
                self.telemetry = TelemetryReporter(
                    appKey: key, environment: config.environment,
                    instanceId: config.instanceId, identity: config.identity,
                    metricsBaseUrl: config.metricsBaseUrl,
                    telemetryFlushIntervalMs: config.telemetryFlushIntervalMs,
                    onDiagnostic: config.onTelemetryDiagnostic
                )
            }
        } else {
            self.telemetry = nil
        }
        self.systemMetricsCollector = nil
    }

    private func startSystemMetricsIfNeeded() {
        guard systemMetricsCollector == nil,
              config.systemMetrics,
              config.enableTelemetry,
              let telemetry else { return }
        let collector = SystemMetricsCollector { [weak self] metric, value in
            guard let self else { return }
            Task {
                // ExceptionCount is a per-window delta — counters sum across ticks.
                if metric == "ExceptionCount" {
                    await self.incrementCounter(metric, value: value)
                } else {
                    await self.setGauge(metric, value: value)
                }
            }
        }
        systemMetricsCollector = collector
        collector.start()
        Task { await telemetry.setOnBatchAccepted { collector.onFlushed() } }
    }

    // MARK: - Lifecycle

    /// Initialize Toggly and load feature flags.
    /// - Returns: The initialization response.
    @discardableResult
    public func initialize() async -> TogglyInitResponse {
        guard !disposed else { return TogglyInitResponse(status: .defaults, flags: config.featureDefaults) }
        contextGeneration += 1
        features = nil
        definitions = nil
        variantDefs = nil
        eTag = nil
        let initialGeneration = contextGeneration
        // Handle identity
        if identity == nil {
            // Try to get stored device ID
            var storedId = await storage.get(TogglyStorageKeys.deviceId)
            guard !disposed else { return TogglyInitResponse(status: .defaults, flags: config.featureDefaults) }
            if storedId == nil {
                storedId = UUID().uuidString
                await storage.set(TogglyStorageKeys.deviceId, value: storedId!)
            }
            if contextGeneration == initialGeneration { identity = storedId }
        }

        guard !disposed else { return TogglyInitResponse(status: .defaults, flags: config.featureDefaults) }
        // Start refresh timer
        startRefreshTimer()
        startSystemMetricsIfNeeded()

        // Perform initial refresh
        let response = await refresh()
        guard !disposed else { return TogglyInitResponse(status: .defaults, flags: config.featureDefaults) }

        // Start WebSocket for live updates after successful first refresh
        if config.enableLiveUpdates && response.status != .defaults {
            startWebSocket()
        }

        isInitialized = true
        emitEvent(.initialized(response))

        return response
    }

    /// Refresh feature flags from the server or cache.
    /// - Returns: The refresh response.
    @discardableResult
    public func refresh() async -> TogglyInitResponse {
        guard !disposed else { return TogglyInitResponse(status: .defaults, flags: config.featureDefaults) }
        // Skip refresh if app is not in foreground
        guard appState == .active else {
            return TogglyInitResponse(
                status: .cached,
                flags: features ?? config.featureDefaults
            )
        }

        // Skip refresh if offline
        if networkState?.isConnected == false {
            let generation = contextGeneration
            let cached = await loadCachedDefinitions()
            guard generation == contextGeneration else { return await refresh() }
            applySnapshot(cached.definitions, flags: cached.flags, variantDefs: cached.variantDefs)
            return TogglyInitResponse(status: .cached, flags: cached.flags)
        }

        // If no app key, use defaults
        guard config.appKey != nil else {
            applySnapshot(fromBooleanDefaults(config.featureDefaults), flags: config.featureDefaults)
            return TogglyInitResponse(status: .defaults, flags: features ?? [:])
        }

        // Fetch from server
        return await fetchFeatureFlags()
    }

    /// Dispose the service and clean up resources.
    public func dispose() {
        guard !disposed else { return }
        disposed = true
        contextGeneration += 1
        checkHandlers.removeAll()
        systemMetricsCollector?.stop()
        systemMetricsCollector = nil
        if let telemetry { Task { await telemetry.dispose() } }
        stopWebSocket()
        stopRefreshTimer()
        eventListeners.removeAll()
        stateChangeHandlers.removeAll()
        features = nil
        definitions = nil
        variantDefs = nil
        inMemoryJwks = nil
        isInitialized = false
    }

    // MARK: - Feature Evaluation

    /// Check if a feature is enabled.
    /// - Parameter featureKey: The feature key to check.
    /// - Returns: Whether the feature is enabled.
    public func isFeatureOn(_ featureKey: String) async -> Bool {
        await isEnabled(featureKey)
    }

    /// Check if a feature is enabled against an optional per-evaluation entity context.
    public func isEnabled(
        _ featureKey: String,
        context: Any? = nil,
        kind: String? = nil
    ) async -> Bool {
        await evaluateFeatureGate(
            featureKeys: [featureKey],
            requirement: .all,
            negate: false,
            context: context,
            kind: kind
        )
    }

    /// Check if a feature is disabled.
    /// - Parameter featureKey: The feature key to check.
    /// - Returns: Whether the feature is disabled.
    public func isFeatureOff(_ featureKey: String) async -> Bool {
        await evaluateFeatureGate(featureKeys: [featureKey], requirement: .all, negate: true)
    }

    /// Evaluate a feature gate with multiple feature keys.
    /// - Parameters:
    ///   - featureKeys: The feature keys to evaluate.
    ///   - requirement: Whether all or any features must be enabled.
    ///   - negate: Whether to negate the result.
    /// - Returns: The evaluation result.
    public func evaluateFeatureGate(
        featureKeys: [String],
        requirement: FeatureRequirement = .all,
        negate: Bool = false,
        context: Any? = nil,
        kind: String? = nil
    ) async -> Bool {
        let snapshot = await captureFeatureGate(featureKeys: featureKeys, requirement: requirement,
                                                negate: negate, context: context, kind: kind)
        await recordCheck(snapshot)
        return snapshot.enabled
    }

    /// Capture a gate and its evaluated leaves without recording a check.
    public func captureFeatureGate(
        featureKeys: [String],
        requirement: FeatureRequirement = .all,
        negate: Bool = false,
        context: Any? = nil,
        kind: String? = nil
    ) async -> FeatureGateSnapshot {
        await ensureFeaturesLoaded()
        let defs = definitions ?? fromBooleanDefaults(features ?? config.featureDefaults)
        let capturedAttribution = attribution
        var checks: [(String, Bool)] = []
        let result = evaluateEvaluatedGate(
            features: defs, featureKeys: featureKeys, requirementAll: requirement == .all, negate: negate,
            entityContext: normalizeEntityContext(context, kind: kind),
            onCheck: { key, enabled in checks.append((key, enabled)) }
        )
        return FeatureGateSnapshot(enabled: result, owner: ownerId, checks: checks, attribution: capturedAttribution)
    }

    /// Record only a gate snapshot actually consumed by this owner's adapter.
    public func recordCheck(_ snapshot: FeatureGateSnapshot) async {
        guard !disposed, snapshot.owner == ownerId, !snapshot.checks.isEmpty else { return }
        await telemetry?.recordChecks(snapshot.checks, attribution: snapshot.attribution)
    }

    /// Record explicit feature use without evaluating the feature again.
    public func recordUsage(_ featureKey: String, variant: String = "enabled") async {
        if !disposed { await telemetry?.recordUsage(featureKey, variant: variant, attribution: attribution) }
    }

    /// Run `action` inside a usage scope (used count, duration, errors).
    public func use<T>(
        _ featureKey: String,
        variant: String = "enabled",
        action: @escaping (_ fail: @escaping () -> Void) async throws -> T
    ) async rethrows -> T {
        guard !disposed, let telemetry else {
            return try await action {
                // No-op fail callback when telemetry is unavailable.
            }
        }
        return try await telemetry.use(
            featureKey,
            variant: variant,
            attribution: attribution,
            action: action
        )
    }

    /// Record an explicit feature view without evaluating the feature again.
    public func recordView(_ featureKey: String, variant: String = "enabled") async {
        if !disposed { await telemetry?.recordView(featureKey, variant: variant, attribution: attribution) }
    }

    /// Increment an app-level counter by a nonnegative integer up to one million.
    public func incrementCounter(_ metricKey: String, value: Double = 1) async {
        if !disposed { await telemetry?.incrementCounter(metricKey, value: value, attribution: attribution) }
    }

    /// Set the latest app-level gauge value.
    public func setGauge(_ metricKey: String, value: Double) async {
        if !disposed { await telemetry?.setGauge(metricKey, value: value, attribution: attribution) }
    }

    /// Await the current best-effort telemetry flush.
    public func flushTelemetry() async { await telemetry?.flushTelemetry() }

    /// Record a cached value that a reactive UI adapter actually presented.
    public func recordCachedCheck(_ featureKey: String, enabled: Bool) async {
        await recordCheck(makeCheckSnapshot(featureKey, enabled: enabled))
    }

    /// Capture the value and owner attribution together before invoking host callbacks.
    /// Call `recordCheck` only when the cached result is consumed.
    public func captureFeatureCheck(_ key: String) async -> FeatureCheckSnapshot {
        await ensureFeaturesLoaded()
        return makeCheckSnapshot(key, enabled: resolveEvaluatedDefinition(definitions?[key]))
    }

    private func makeCheckSnapshot(_ key: String, enabled: Bool) -> FeatureCheckSnapshot {
        FeatureCheckSnapshot(key: key, enabled: enabled, owner: ownerId, attribution: attribution)
    }

    /// Foreign-owner snapshots are ignored; an old snapshot keeps its original attribution.
    public func recordCheck(_ snapshot: FeatureCheckSnapshot) async {
        guard !disposed, snapshot.owner == ownerId else { return }
        await telemetry?.recordChecks([(snapshot.key, snapshot.enabled)], attribution: snapshot.attribution)
    }

    /// Subscribe to immutable cached checks, captured before host callbacks run.
    @discardableResult
    public func addFeatureCheckHandler(
        _ handler: @escaping @Sendable (FeatureCheckSnapshot) -> Void
    ) -> @Sendable () -> Void {
        let id = UUID()
        checkHandlers[id] = handler
        return { [weak self] in Task { await self?.removeCheckHandler(id) } }
    }

    private func removeCheckHandler(_ id: UUID) { checkHandlers.removeValue(forKey: id) }

    /// Register a local entity mapper. Does not PUT schemas (mobile public keys).
    public func registerContext(_ kind: String, mapper: @escaping EntityContextMapper) {
        TogglyCore.registerContext(kind, mapper: mapper)
    }

    // MARK: - Variants

    /// Returns the server-evaluated variant assignment for `featureKey`.
    ///
    /// Returns `nil` when `config.enableVariants` is `false`, the feature has no
    /// variant entry, the feature is not effectively enabled, or no variant name
    /// is assigned. Records a telemetry check labeled with the variant name (or
    /// "enabled"/"disabled") unless `recordCheck` is `false`.
    @discardableResult
    public func getVariant(_ featureKey: String, recordCheck: Bool = true) async -> VariantResult? {
        guard config.enableVariants else { return nil }
        await ensureFeaturesLoaded()
        let capturedAttribution = attribution

        func record(_ label: String) async {
            guard recordCheck else { return }
            await telemetry?.recordVariantCheck(featureKey, label: label, attribution: capturedAttribution)
        }

        guard let entry = variantDefs?[featureKey], entry.enabled else {
            await record("disabled")
            return nil
        }
        guard let variant = entry.variant else {
            await record("enabled")
            return nil
        }
        await record(variant)
        return VariantResult(name: variant, configurationValue: entry.configurationValue, valueType: entry.valueType)
    }

    /// Returns `VariantResult.configurationValue` for `featureKey`, or `nil` when
    /// no variant is currently assigned. See `getVariant(_:recordCheck:)`.
    public func getVariantValue(_ featureKey: String) async -> Any? {
        await getVariant(featureKey)?.configurationValue
    }

    /// Soft-decodes the assigned variant configuration as `T`.
    /// Missing assignment or decode failure returns `nil` (never throws for shape alone).
    public func getVariantValue<T: Decodable>(
        _ featureKey: String,
        as type: T.Type = T.self
    ) async -> T? {
        VariantValueDecoder.decode(await getVariantValue(featureKey), as: type)
    }

    // MARK: - Typed flag values

    /// Resolves the raw value + declared `valueType` a typed getter decodes.
    ///
    /// - `config.enableVariants`: the assigned variant's `configurationValue`
    ///   (as `getVariant`); a variant-less flag falls back to its envelope `value`.
    /// - Otherwise: the evaluated boolean rail's `{ enabled, valueType, value }`
    ///   envelope. No variants required.
    ///
    /// Returns `nil` for a missing, disabled, gated, or valueless flag.
    private func resolveFlagValue(_ featureKey: String) async -> (value: Any?, valueType: String?)? {
        if config.enableVariants {
            if let variant = await getVariant(featureKey) {
                return (variant.configurationValue, variant.valueType)
            }
        } else {
            await ensureFeaturesLoaded()
        }
        guard let entry = variantDefs?[featureKey], entry.enabled, entry.variant == nil,
              let value = entry.value, !(value is NSNull),
              features?[featureKey] ?? config.featureDefaults[featureKey] ?? false else {
            if !config.enableVariants {
                await telemetry?.recordVariantCheck(featureKey, label: "disabled", attribution: attribution)
            }
            return nil
        }
        if !config.enableVariants {
            await telemetry?.recordVariantCheck(featureKey, label: "enabled", attribution: attribution)
        }
        return (value, entry.valueType)
    }

    /// Returns the flag's value decoded as a `String`, soft-nulling when the
    /// feature is disabled, the declared `valueType` disagrees, or the value is
    /// not a string. Reads the evaluated envelope `value` without `enableVariants`;
    /// with it, reads the assigned variant's `configurationValue`.
    public func getStringValue(_ featureKey: String) async -> String? {
        guard let resolved = await resolveFlagValue(featureKey) else { return nil }
        return FeatureValueDecoder.decodeStringValue(resolved.value, declaredType: resolved.valueType)
    }

    /// Returns the flag's value decoded as a `Double`, soft-nulling when the
    /// feature is disabled, the declared `valueType` disagrees, or the value
    /// cannot be parsed as a number. See `getStringValue(_:)` for rail resolution.
    public func getNumberValue(_ featureKey: String) async -> Double? {
        guard let resolved = await resolveFlagValue(featureKey) else { return nil }
        return FeatureValueDecoder.decodeNumberValue(resolved.value, declaredType: resolved.valueType)
    }

    /// Returns the flag's value as untyped JSON (dictionary, array, or scalar),
    /// soft-nulling when the feature is disabled or the declared `valueType`
    /// disagrees. See `getStringValue(_:)` for rail resolution.
    public func getJsonValue(_ featureKey: String) async -> Any? {
        guard let resolved = await resolveFlagValue(featureKey) else { return nil }
        return FeatureValueDecoder.decodeJsonValue(resolved.value, declaredType: resolved.valueType)
    }

    /// Soft-decodes the flag's value as `T`, soft-nulling when the feature is
    /// disabled, the declared `valueType` disagrees, or the value fails to decode
    /// as `T`. See `getStringValue(_:)` for rail resolution.
    public func getJsonValue<T: Decodable>(
        _ featureKey: String,
        as type: T.Type = T.self
    ) async -> T? {
        guard let resolved = await resolveFlagValue(featureKey) else { return nil }
        return FeatureValueDecoder.decodeJsonValue(
            resolved.value,
            declaredType: resolved.valueType,
            as: type
        )
    }

    /// Returns the flag's value decoded as a `Date` (ISO-8601 wire string),
    /// soft-nulling when the feature is disabled, the declared `valueType`
    /// disagrees, or the value cannot be parsed. See `getStringValue(_:)` for rail resolution.
    public func getDateTimeValue(_ featureKey: String) async -> Date? {
        guard let resolved = await resolveFlagValue(featureKey) else { return nil }
        return FeatureValueDecoder.decodeDateTimeValue(resolved.value, declaredType: resolved.valueType)
    }

    // MARK: - Identity

    /// Set user identity for targeting.
    /// - Parameter identity: The new identity, or nil to use device ID.
    /// - Returns: The refresh response after identity change.
    @discardableResult
    public func setIdentity(_ identity: String?) async -> TogglyInitResponse {
        // The legacy setter deliberately clears any token, including when the identity is unchanged.
        await setIdentity(identity, instanceId: nil)
    }

    /// Atomically replace identity and its host-minted capability. Nil identity uses the device ID.
    @discardableResult
    public func setIdentity(_ identity: String?, instanceId: String?) async -> TogglyInitResponse {
        guard !disposed else { return TogglyInitResponse(status: .defaults, flags: config.featureDefaults) }
        contextGeneration += 1
        let generation = contextGeneration
        let previousIdentity = self.identity
        self.identity = identity
        self.instanceId = Self.normalizedToken(instanceId)
        features = nil; definitions = nil; variantDefs = nil; eTag = nil; completedFetch = nil
        if identity == nil {
            var deviceId = await storage.get(TogglyStorageKeys.deviceId)
            guard generation == contextGeneration else { return await refresh() }
            if deviceId == nil {
                deviceId = UUID().uuidString
                self.identity = deviceId
                await storage.set(TogglyStorageKeys.deviceId, value: deviceId!)
            }
            guard generation == contextGeneration else { return await refresh() }
            self.identity = deviceId
        }
        emitEvent(.identityChanged(IdentityChangedEvent(
            previousIdentity: previousIdentity, newIdentity: self.identity ?? ""
        )))
        return await refresh()
    }

    /// Rotate or clear the capability without changing the current identity.
    @discardableResult
    public func setInstanceId(_ instanceId: String?) async -> TogglyInitResponse {
        await setIdentity(identity, instanceId: instanceId)
    }

    public var currentInstanceId: String? { instanceId }

    private static func normalizedToken(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }

    // MARK: - Cache

    /// Clear cached feature flags.
    public func clearCache() async {
        contextGeneration += 1
        features = nil
        definitions = nil
        variantDefs = nil
        eTag = nil

        let cacheKey = featureCacheKey
        let revisionKey = revisionCacheKey
        let legacyKey = TogglyStorageKeys.featureFlagsCache + hashIdentity(identity ?? "")
        let generation = contextGeneration
        let clearLegacy = instanceId == nil && groups.isEmpty && claims.isEmpty
        await mutateCache(generation: generation) {
            await self.storage.delete(cacheKey)
            if clearLegacy { await self.storage.delete(legacyKey) }
            await self.storage.delete(revisionKey)
        }
    }

    // MARK: - Events

    /// Subscribe to Toggly events.
    /// - Parameter listener: The event listener.
    /// - Returns: A function to unsubscribe.
    @discardableResult
    public func on(_ listener: @escaping TogglyEventListener) -> @Sendable () -> Void {
        let id = UUID()
        eventListeners[id] = listener
        return { [weak self] in
            Task { [weak self] in
                await self?.removeEventListener(id)
            }
        }
    }

    private func removeEventListener(_ id: UUID) {
        eventListeners.removeValue(forKey: id)
    }

    /// Add a feature state change handler.
    /// - Parameter handler: The handler to add.
    /// - Returns: A function to unsubscribe.
    @discardableResult
    public func addStateChangeHandler(_ handler: @escaping FeatureStateChangeHandler) -> @Sendable () -> Void {
        let id = UUID()
        stateChangeHandlers[id] = handler
        return { [weak self] in
            Task { [weak self] in
                await self?.removeStateChangeHandler(id)
            }
        }
    }

    private func removeStateChangeHandler(_ id: UUID) {
        stateChangeHandlers.removeValue(forKey: id)
    }

    // MARK: - App State

    /// Update the app state (call when app moves to foreground/background).
    /// - Parameter state: The new app state.
    public func setAppState(_ state: AppStateType) async {
        let wasBackground = appState == .background
        appState = state
        emitEvent(.appStateChanged(state))
        if state == .background { await telemetry?.flushTelemetry() }

        // Refresh when coming to foreground
        if wasBackground && state == .active {
            await refresh()
        }
    }

    /// Update the network state.
    /// - Parameter state: The new network state.
    public func setNetworkState(_ state: NetworkState) async {
        let wasOffline = networkState?.isConnected == false
        networkState = state
        emitEvent(.networkChanged(state))

        // Refresh when coming back online
        if wasOffline && state.isConnected {
            await refresh()
        }
    }

    // MARK: - Debug

    /// Get debug information about the SDK state.
    /// - Returns: Debug information.
    public func getDebugInfo() -> TogglyDebugInfo {
        TogglyDebugInfo(
            identity: identity,
            appKey: config.appKey,
            environment: config.environment,
            useSignedDefinitions: config.useSignedDefinitions,
            isAppInForeground: appState == .active,
            refreshInterval: config.refreshInterval,
            syncServiceRunning: refreshTask != nil,
            lastChecked: lastChecked,
            lastSynced: lastSynced,
            eTag: eTag,
            lastError: lastError,
            networkState: networkState,
            appState: appState
        )
    }

    // MARK: - Private Methods

    private func fetchFeatureFlags() async -> TogglyInitResponse {
        while true {
            guard !disposed else { return TogglyInitResponse(status: .defaults, flags: config.featureDefaults) }
            if featuresLoading {
                await waitForFeaturesLoaded()
                if let completedFetch, completedFetch.generation == contextGeneration {
                    return completedFetch.response
                }
                continue
            }
            let snapshot = RequestContext(generation: contextGeneration, identity: identity ?? "",
                context: contextIdentity, cacheKey: featureCacheKey, revisionKey: revisionCacheKey,
                url: buildApiUrl(), etag: eTag)
            featuresLoading = true
            let response = await fetchFeatureFlags(for: snapshot)
            featuresLoading = false
            // A waiter for a changed context must fetch that context, not reuse the older response.
            guard snapshot.generation == contextGeneration else { continue }
            completedFetch = (snapshot.generation, response)
            return response
        }
    }

    private struct RequestContext {
        let generation: Int
        let identity: String
        let context: String
        let cacheKey: String
        let revisionKey: String
        let url: URL
        let etag: String?
    }

    private func fetchFeatureFlags(for snapshot: RequestContext) async -> TogglyInitResponse {
        let obsolete = TogglyInitResponse(status: .defaults, flags: config.featureDefaults)
        do {
            guard snapshot.generation == contextGeneration else { return obsolete }
            var request = URLRequest(url: snapshot.url)
            request.httpMethod = "GET"
            request.timeoutInterval = config.requestTimeout
            request.setValue(SdkIdentity.userAgent, forHTTPHeaderField: "User-Agent")

            if config.useSignedDefinitions, let etag = snapshot.etag {
                request.setValue(etag, forHTTPHeaderField: "If-None-Match")
            }

            let (data, response) = try await URLSession.shared.data(for: request)

            guard snapshot.generation == contextGeneration else { return obsolete }
            guard let httpResponse = response as? HTTPURLResponse else {
                throw TogglyError.invalidResponse
            }

            if httpResponse.statusCode == 304 {
                lastChecked = Date()
                let cached = await loadCachedDefinitions()
                guard snapshot.generation == contextGeneration else { return obsolete }
                applySnapshot(cached.definitions, flags: cached.flags, variantDefs: cached.variantDefs)
                return TogglyInitResponse(status: .cached, flags: cached.flags)
            }

            guard httpResponse.statusCode == 200 else {
                throw TogglyError.httpError(statusCode: httpResponse.statusCode)
            }

            let parsed = try await parseFeatureFlagsResponse(data)
            guard snapshot.generation == contextGeneration else { return obsolete }
            let flags = parsed.flags
            let previousFlags = features

            await cacheFeatureFlags(
                flags,
                defsRaw: parsed.defsRaw,
                timestamp: parsed.timestamp,
                signature: parsed.signature,
                keyId: parsed.keyId,
                context: snapshot
            )
            guard snapshot.generation == contextGeneration else { return obsolete }

            // Store ETag
            if let newEtag = httpResponse.value(forHTTPHeaderField: "ETag") {
                await mutateCache(generation: snapshot.generation) {
                    await self.storage.set(snapshot.revisionKey, value: newEtag)
                }
                guard snapshot.generation == contextGeneration else { return obsolete }
                eTag = newEtag
            }

            lastChecked = Date()
            applySnapshot(parsed.definitions, flags: flags, variantDefs: parsed.variantDefs)
            lastSynced = Date()
            lastError = nil

            // Emit refreshed event
            emitEvent(.refreshed(flags))

            // Notify state change handlers
            if let previousFlags = previousFlags {
                notifyFeatureChanges(previousFlags: previousFlags, newFlags: flags)
            }

            return TogglyInitResponse(status: .fetched, flags: flags)
        } catch {
            guard snapshot.generation == contextGeneration else { return obsolete }
            lastError = error.localizedDescription
            emitEvent(.error(ErrorEvent(error: lastError ?? "Unknown error")))

            // Fall back to cache or defaults
            let cached = await loadCachedDefinitions()
            guard snapshot.generation == contextGeneration else { return obsolete }
            applySnapshot(cached.definitions, flags: cached.flags, variantDefs: cached.variantDefs)

            return TogglyInitResponse(status: .defaults, flags: cached.flags, error: lastError)
        }
    }

    private func buildApiUrl() -> URL {
        var components = URLComponents(string: config.baseURI)!
        components.path = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let route = config.enableVariants ? "evaluated-variants-signed" : "evaluated-signed"
        components.path = "/" + (components.path.isEmpty ? "" : components.path + "/")
            + "\(route)/\(config.appKey ?? "")/\(config.environment)"
        var items = (components.queryItems ?? []).filter {
            $0.name != "i" && $0.name != "u" && $0.name != "g" && !$0.name.hasPrefix("claim.") &&
                (!config.enableVariants || $0.name != "userId")
        }
        if let instanceId {
            items.removeAll { $0.name == "userId" }
            items.append(URLQueryItem(name: "i", value: instanceId))
        } else {
            // The variants endpoint identifies the client with `userId`; the
            // boolean evaluated-signed endpoint uses `u`.
            if let identity {
                items.append(URLQueryItem(name: config.enableVariants ? "userId" : "u", value: identity))
            }
            items += groups.map { URLQueryItem(name: "g", value: $0) }
            items += claims
        }
        components.queryItems = items.isEmpty ? nil : items
        // URLSearchParams on the Worker interprets literal '+' as a space.
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return components.url!
    }

    /// Structured serialization prevents delimiter collisions; SHA-256 keeps storage keys bounded.
    private var contextIdentity: String {
        if let instanceId {
            let tokenHash = SHA256.hash(data: Data(instanceId.utf8)).map { String(format: "%02x", $0) }.joined()
            let parts = [
                [config.baseURI, config.appKey ?? "", config.environment],
                ["instanceIdHash", tokenHash]
            ]
            return serializedContextIdentity(parts)
        }
        let parts = [[config.baseURI, config.appKey ?? "", config.environment, identity ?? ""],
                     groups, claims.flatMap { [$0.name, $0.value ?? ""] }]
        return serializedContextIdentity(parts)
    }

    /// JSON keeps cache identities stable and distinguishes otherwise ambiguous context fields.
    private func serializedContextIdentity(_ parts: [[String]]) -> String {
        do {
            return String(decoding: try JSONEncoder().encode(parts), as: UTF8.self)
        } catch {
            // Arrays of strings are always encodable today, but keep an unambiguous fallback
            // so a future encoder failure cannot make unrelated contexts share a cache entry.
            return "encoding-failure:" + parts.map { fields in
                fields.map { "\($0.utf8.count):\($0)" }.joined(separator: ",")
            }.joined(separator: ";")
        }
    }

    private var contextHash: String {
        SHA256.hash(data: Data(contextIdentity.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// Segregates cached bodies by mode: boolean/gate defs and variant defs use the
    /// same underlying cache struct but are not interchangeable.
    private var cacheKeyModeSuffix: String { config.enableVariants ? "variants:" : "evaluated:" }
    private var featureCacheKey: String {
        TogglyStorageKeys.featureFlagsCache + "v3:" + cacheKeyModeSuffix + contextHash
    }
    private var revisionCacheKey: String { TogglyStorageKeys.etag + "v3:" + cacheKeyModeSuffix + contextHash }

    /// Parse definitions response. When `verifySignatures` is enabled, verify ES256
    /// against the exact raw defs JSON (Security digest-level double-hash).
    private func parseFeatureFlagsResponse(_ data: Data) async throws -> ParsedFeatureFlags {
        if config.enableVariants {
            return try await parseVariantsResponse(data)
        }

        if !config.verifySignatures {
            let definitions = try parseEvaluatedDefinitions(from: data)
            let wrapped: EvaluatedDefinitions
            if let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if object["defs"] != nil || object["data"] != nil {
                    let defsValue = object["defs"] ?? object["data"]
                    if let defsValue {
                        let defsData = try JSONSerialization.data(withJSONObject: defsValue)
                        wrapped = try parseEvaluatedDefinitions(from: defsData)
                    } else {
                        wrapped = definitions
                    }
                } else {
                    wrapped = definitions
                }
            } else {
                wrapped = definitions
            }
            let raw = SignedDefsVerify.extractRawJsonProperty(
                from: String(data: data, encoding: .utf8) ?? "",
                key: "defs"
            ) ?? SignedDefsVerify.extractRawJsonProperty(
                from: String(data: data, encoding: .utf8) ?? "",
                key: "data"
            ) ?? String(data: data, encoding: .utf8)
            return ParsedFeatureFlags(
                definitions: wrapped,
                flags: toBooleanDefinitions(wrapped),
                variantDefs: raw.map(parseEvaluatedValueEnvelopes(from:)),
                defsRaw: raw
            )
        }

        guard let bodyText = String(data: data, encoding: .utf8) else {
            throw TogglyError.invalidResponse
        }

        do {
            let (envelope, defsRaw) = try SignedDefsVerify.parseSignedEnvelope(bodyText)
            try SignedDefsVerify.assertEnvelopeFreshness(
                timestamp: envelope.timestamp,
                maxSignatureAgeSeconds: config.maxSignatureAgeSeconds
            )
            let jwks = try await fetchJwks()
            try SignedDefsVerify.verifySignedDefinitions(
                defsRaw: defsRaw,
                signature: envelope.signature,
                timestamp: envelope.timestamp,
                kid: envelope.kid,
                jwks: jwks
            )
            let definitions = try SignedDefsVerify.parseEvaluatedDefinitions(defsRaw)
            return ParsedFeatureFlags(
                definitions: definitions,
                flags: toBooleanDefinitions(definitions),
                variantDefs: parseEvaluatedValueEnvelopes(from: defsRaw),
                defsRaw: defsRaw,
                timestamp: envelope.timestamp,
                signature: envelope.signature,
                keyId: envelope.kid
            )
        } catch let error as SignedDefsVerifyError {
            throw TogglyError.signatureVerificationFailed(error.localizedDescription)
        } catch let error as TogglyError {
            throw error
        } catch {
            throw TogglyError.signatureVerificationFailed(error.localizedDescription)
        }
    }

    /// Variant twin of the unsigned/signed branches above, used only when
    /// `config.enableVariants` is `true`. The wire entry per feature key is
    /// `{ enabled, variant?, configurationValue? }`, already server-evaluated.
    private func parseVariantsResponse(_ data: Data) async throws -> ParsedFeatureFlags {
        if !config.verifySignatures {
            let bodyText = String(data: data, encoding: .utf8) ?? ""
            let raw = SignedDefsVerify.extractRawJsonProperty(from: bodyText, key: "defs")
                ?? SignedDefsVerify.extractRawJsonProperty(from: bodyText, key: "data")
                ?? bodyText
            let variants = try parseEvaluatedVariantDefs(from: raw)
            let flags = toBooleanFlags(fromVariantDefs: variants)
            return ParsedFeatureFlags(
                definitions: fromBooleanDefaults(flags),
                flags: flags,
                variantDefs: variants,
                defsRaw: raw
            )
        }

        guard let bodyText = String(data: data, encoding: .utf8) else {
            throw TogglyError.invalidResponse
        }

        do {
            let (envelope, defsRaw) = try SignedDefsVerify.parseSignedEnvelope(bodyText)
            try SignedDefsVerify.assertEnvelopeFreshness(
                timestamp: envelope.timestamp,
                maxSignatureAgeSeconds: config.maxSignatureAgeSeconds
            )
            let jwks = try await fetchJwks()
            try SignedDefsVerify.verifySignedDefinitions(
                defsRaw: defsRaw,
                signature: envelope.signature,
                timestamp: envelope.timestamp,
                kid: envelope.kid,
                jwks: jwks
            )
            let variants = try parseEvaluatedVariantDefs(from: defsRaw)
            let flags = toBooleanFlags(fromVariantDefs: variants)
            return ParsedFeatureFlags(
                definitions: fromBooleanDefaults(flags),
                flags: flags,
                variantDefs: variants,
                defsRaw: defsRaw,
                timestamp: envelope.timestamp,
                signature: envelope.signature,
                keyId: envelope.kid
            )
        } catch let error as SignedDefsVerifyError {
            throw TogglyError.signatureVerificationFailed(error.localizedDescription)
        } catch let error as TogglyError {
            throw error
        } catch {
            throw TogglyError.signatureVerificationFailed(error.localizedDescription)
        }
    }

    private func fetchJwks(forceRefresh: Bool = false) async throws -> JwkSet {
        if !forceRefresh, let cached = inMemoryJwks {
            return cached
        }

        guard var components = URLComponents(string: config.baseURI) else { throw TogglyError.invalidResponse }
        components.path = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        components.path = "/" + (components.path.isEmpty ? "" : components.path + "/") + ".well-known/jwks"
        components.queryItems = components.queryItems?.filter {
            $0.name != "i" && $0.name != "u" && $0.name != "g" && !$0.name.hasPrefix("claim.")
        }
        guard let url = components.url else { throw TogglyError.invalidResponse }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.timeoutInterval = config.requestTimeout
        request.setValue(SdkIdentity.userAgent, forHTTPHeaderField: "User-Agent")

        let (data, response) = try await URLSession.shared.data(for: request)
        guard let httpResponse = response as? HTTPURLResponse, httpResponse.statusCode == 200 else {
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            throw TogglyError.httpError(statusCode: status)
        }

        let jwks = try JSONDecoder().decode(JwkSet.self, from: data)
        inMemoryJwks = jwks
        if let encoded = String(data: data, encoding: .utf8) {
            await storage.set(TogglyStorageKeys.jwks, value: encoded)
        }
        return jwks
    }

    /// Prefer persisted JWKS for offline cold-start re-verification; fall back
    /// to a network fetch when none is stored (Flutter soft-fail parity).
    private func resolveJwksForCacheVerify() async -> JwkSet? {
        if let cached = inMemoryJwks {
            return cached
        }
        if let raw = await storage.get(TogglyStorageKeys.jwks),
           let data = raw.data(using: .utf8),
           let jwks = try? JSONDecoder().decode(JwkSet.self, from: data) {
            inMemoryJwks = jwks
            return jwks
        }
        do {
            return try await fetchJwks()
        } catch {
            return nil
        }
    }

    private func waitForFeaturesLoaded() async {
        while featuresLoading {
            try? await Task.sleep(nanoseconds: 50_000_000) // 50ms
        }
    }

    private struct CachedDefinitions {
        let definitions: EvaluatedDefinitions
        let flags: FeatureFlags
        var variantDefs: EvaluatedVariantDefs? = nil
    }

    private func applySnapshot(
        _ defs: EvaluatedDefinitions,
        flags: FeatureFlags,
        variantDefs: EvaluatedVariantDefs? = nil
    ) {
        definitions = defs
        features = flags
        self.variantDefs = variantDefs
    }

    private func loadCachedDefinitions() async -> CachedDefinitions {
        if let features, let definitions {
            return CachedDefinitions(definitions: definitions, flags: features, variantDefs: variantDefs)
        }
        if let features {
            return CachedDefinitions(
                definitions: fromBooleanDefaults(features),
                flags: features,
                variantDefs: variantDefs
            )
        }

        let expectedGeneration = contextGeneration
        let expectedInstanceId = instanceId
        let expectedIdentity = identity
        let expectedContext = contextIdentity
        let legacyKey = TogglyStorageKeys.featureFlagsCache + hashIdentity(identity ?? "")
        var cacheKey = featureCacheKey
        var stored = await storage.get(cacheKey)
        // Only context-free boolean configurations can reuse identity-only entries
        // from older SDKs; that legacy cache never holds variant payloads.
        if stored == nil && !config.enableVariants && instanceId == nil && groups.isEmpty && claims.isEmpty {
            cacheKey = legacyKey
            stored = await storage.get(cacheKey)
        }
        guard let cached = stored,
              let data = cached.data(using: .utf8),
              let cacheData = try? JSONDecoder().decode(TogglyFeatureFlagsCache.self, from: data),
              cacheData.identity == expectedIdentity || expectedInstanceId != nil,
              cacheData.evaluationContext == expectedContext ||
                  (cacheData.evaluationContext == nil && instanceId == nil && groups.isEmpty && claims.isEmpty) else {
            return CachedDefinitions(
                definitions: fromBooleanDefaults(config.featureDefaults),
                flags: config.featureDefaults
            )
        }

        return await trustOrReverifyCachedFlags(cacheData, cacheKey: cacheKey, generation: expectedGeneration)
    }

    private func trustOrReverifyCachedFlags(
        _ cacheData: TogglyFeatureFlagsCache,
        cacheKey: String,
        generation: Int
    ) async -> CachedDefinitions {
        if config.enableVariants {
            return await trustOrReverifyCachedVariants(cacheData, cacheKey: cacheKey, generation: generation)
        }

        guard let parsed = try? parseEvaluatedDefinitions(from: cacheData.flags) else {
            await mutateCache(generation: generation) { await self.storage.delete(cacheKey) }
            return CachedDefinitions(
                definitions: fromBooleanDefaults(config.featureDefaults),
                flags: config.featureDefaults
            )
        }
        let flags = toBooleanDefinitions(parsed)

        switch await verifyOrInvalidateCachedSignature(cacheData, cacheKey: cacheKey, generation: generation) {
        case .trusted:
            return CachedDefinitions(
                definitions: parsed,
                flags: flags,
                variantDefs: parseEvaluatedValueEnvelopes(from: cacheData.flags)
            )
        case .invalidated:
            return CachedDefinitions(
                definitions: fromBooleanDefaults(config.featureDefaults),
                flags: config.featureDefaults
            )
        }
    }

    /// Variant twin of `trustOrReverifyCachedFlags`, used only when `config.enableVariants` is `true`.
    private func trustOrReverifyCachedVariants(
        _ cacheData: TogglyFeatureFlagsCache,
        cacheKey: String,
        generation: Int
    ) async -> CachedDefinitions {
        guard let variants = try? parseEvaluatedVariantDefs(from: cacheData.flags) else {
            await mutateCache(generation: generation) { await self.storage.delete(cacheKey) }
            return CachedDefinitions(
                definitions: fromBooleanDefaults(config.featureDefaults),
                flags: config.featureDefaults
            )
        }
        let flags = toBooleanFlags(fromVariantDefs: variants)

        switch await verifyOrInvalidateCachedSignature(cacheData, cacheKey: cacheKey, generation: generation) {
        case .trusted:
            return CachedDefinitions(definitions: fromBooleanDefaults(flags), flags: flags, variantDefs: variants)
        case .invalidated:
            return CachedDefinitions(
                definitions: fromBooleanDefaults(config.featureDefaults),
                flags: config.featureDefaults
            )
        }
    }

    private enum CacheSignatureVerification {
        /// Verification is off, the signature checked out, or JWKS is unavailable
        /// (soft-fail: trust the cache rather than lock the user out offline).
        case trusted
        /// The cache was deleted because its envelope metadata, freshness, or
        /// signature failed verification; the caller should fall back to defaults.
        case invalidated
    }

    /// Shared signature verification + cache-invalidation for a cached defs entry.
    /// Used by both `trustOrReverifyCachedFlags` and `trustOrReverifyCachedVariants`,
    /// which differ only in how they parse `cacheData.flags` (boolean/gate defs vs.
    /// variant defs) and how they rebuild `CachedDefinitions` from the outcome.
    private func verifyOrInvalidateCachedSignature(
        _ cacheData: TogglyFeatureFlagsCache,
        cacheKey: String,
        generation: Int
    ) async -> CacheSignatureVerification {
        guard config.verifySignatures else {
            return .trusted
        }

        guard let timestamp = cacheData.timestamp,
              let signature = cacheData.signature, !signature.isEmpty,
              let keyId = cacheData.keyId, !keyId.isEmpty else {
            await mutateCache(generation: generation) { await self.storage.delete(cacheKey) }
            return .invalidated
        }

        do {
            try SignedDefsVerify.assertEnvelopeFreshness(
                timestamp: timestamp,
                maxSignatureAgeSeconds: config.maxSignatureAgeSeconds
            )
        } catch {
            await mutateCache(generation: generation) { await self.storage.delete(cacheKey) }
            return .invalidated
        }

        guard let jwks = await resolveJwksForCacheVerify() else {
            return .trusted
        }

        do {
            try SignedDefsVerify.verifySignedDefinitions(
                defsRaw: cacheData.flags,
                signature: signature,
                timestamp: timestamp,
                kid: keyId,
                jwks: jwks
            )
            return .trusted
        } catch {
            await mutateCache(generation: generation) { await self.storage.delete(cacheKey) }
            return .invalidated
        }
    }

    private func mutateCache(generation: Int, operation: @escaping @Sendable () async -> Void) async {
        let prior = cacheMutation
        let task = Task {
            await prior?.value
            guard generation == contextGeneration, !disposed else { return }
            await operation()
        }
        cacheMutation = task
        await task.value
    }

    private func cacheFeatureFlags(
        _ flags: FeatureFlags,
        defsRaw: String? = nil,
        timestamp: Int64? = nil,
        signature: String? = nil,
        keyId: String? = nil,
        context: RequestContext
    ) async {
        let flagsString: String
        if let defsRaw {
            flagsString = defsRaw
        } else {
            guard let flagsData = try? JSONEncoder().encode(flags),
                  let encoded = String(data: flagsData, encoding: .utf8) else {
                return
            }
            flagsString = encoded
        }

        let cacheKey = context.cacheKey
        let cacheData = TogglyFeatureFlagsCache(
            identity: context.identity,
            flags: flagsString,
            timestamp: timestamp,
            signature: signature,
            keyId: keyId,
            evaluationContext: context.context
        )

        if let data = try? JSONEncoder().encode(cacheData),
           let string = String(data: data, encoding: .utf8) {
            await mutateCache(generation: context.generation) { await self.storage.set(cacheKey, value: string) }
        }
    }

    private struct ParsedFeatureFlags {
        let definitions: EvaluatedDefinitions
        let flags: FeatureFlags
        /// Variant assignments when `config.enableVariants` is `true`; otherwise the
        /// plain rail's OPS-2102 value envelopes (read only by typed value getters).
        let variantDefs: EvaluatedVariantDefs?
        let defsRaw: String?
        let timestamp: Int64?
        let signature: String?
        let keyId: String?

        init(
            definitions: EvaluatedDefinitions,
            flags: FeatureFlags,
            variantDefs: EvaluatedVariantDefs? = nil,
            defsRaw: String? = nil,
            timestamp: Int64? = nil,
            signature: String? = nil,
            keyId: String? = nil
        ) {
            self.definitions = definitions
            self.flags = flags
            self.variantDefs = variantDefs
            self.defsRaw = defsRaw
            self.timestamp = timestamp
            self.signature = signature
            self.keyId = keyId
        }
    }

    private func ensureFeaturesLoaded() async {
        guard !disposed else { return }
        if features != nil {
            return
        }

        if featuresLoading {
            await waitForFeaturesLoaded()
            return
        }

        let generation = contextGeneration
        let cached = await loadCachedDefinitions()
        guard generation == contextGeneration else {
            await ensureFeaturesLoaded()
            return
        }
        applySnapshot(cached.definitions, flags: cached.flags, variantDefs: cached.variantDefs)
    }

    private func startRefreshTimer() {
        stopRefreshTimer()

        guard !disposed, config.appKey != nil, config.refreshInterval > 0 else {
            return
        }

        refreshTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(self?.config.refreshInterval ?? 180) * 1_000_000_000)

                guard !Task.isCancelled else { break }

                if await self?.appState == .active {
                    // When WebSocket is connected, only do fallback refresh every 20 minutes
                    if let self = self, await self.wsConnected {
                        let now = Date()
                        let lastFallback = await self.lastFallbackRefresh
                        let interval = await self.fallbackRefreshInterval
                        if now.timeIntervalSince(lastFallback) < interval {
                            continue
                        }
                        await self.setLastFallbackRefresh(now)
                    }
                    await self?.refresh()
                }
            }
        }
    }

    private func stopRefreshTimer() {
        refreshTask?.cancel()
        refreshTask = nil
    }

    private func setLastFallbackRefresh(_ date: Date) {
        lastFallbackRefresh = date
    }

    // MARK: - WebSocket

    private func startWebSocket() {
        stopWebSocket()

        guard !disposed, let appKey = config.appKey else { return }

        let wsBaseURI = config.baseURI
            .replacingOccurrences(of: "https://", with: "wss://")
            .replacingOccurrences(of: "http://", with: "ws://")
        let wsURLString = SdkIdentity.appendSdkQueryParams(
            to: "\(wsBaseURI)/\(appKey)/ws",
            cachedRevision: eTag
        )

        guard let url = URL(string: wsURLString) else { return }

        let task = URLSession.shared.webSocketTask(with: url)
        webSocketTask = task
        task.resume()
        wsConnected = true

        wsListenTask = Task { [weak self] in
            await self?.receiveMessage()
        }
    }

    private func stopWebSocket() {
        wsListenTask?.cancel()
        wsListenTask = nil
        webSocketTask?.cancel(with: .goingAway, reason: nil)
        webSocketTask = nil
        wsConnected = false
    }

    private func receiveMessage() {
        guard let webSocketTask = webSocketTask else { return }

        webSocketTask.receive { [weak self] result in
            Task { [weak self] in
                guard let self = self else { return }

                switch result {
                case .success(let message):
                    switch message {
                    case .string(let text):
                        await self.handleWebSocketMessage(text)
                    case .data(let data):
                        if let text = String(data: data, encoding: .utf8) {
                            await self.handleWebSocketMessage(text)
                        }
                    @unknown default:
                        break
                    }
                    // Continue receiving
                    await self.receiveMessage()

                case .failure:
                    await self.handleWebSocketDisconnect()
                }
            }
        }
    }

    private func handleWebSocketMessage(_ text: String) async {
        guard let data = text.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = json["type"] as? String else {
            return
        }

        // Skip ping messages
        if type == "ping" { return }

        // Key rotation: drop cached JWKS so the next verify uses fresh keys.
        if type == "signing-key-updated" {
            inMemoryJwks = nil
            await storage.delete(TogglyStorageKeys.jwks)
            await refresh()
            return
        }

        // Refresh on flags-updated or update messages
        if type == "flags-updated" || type == "update" {
            await refresh()
        }
    }

    private func handleWebSocketDisconnect() async {
        wsConnected = false
        webSocketTask = nil

        // Schedule reconnect after delay
        guard !Task.isCancelled else { return }

        try? await Task.sleep(nanoseconds: UInt64(wsReconnectDelay) * 1_000_000_000)

        guard !Task.isCancelled, !disposed, appState == .active else { return }

        startWebSocket()
    }

    private func emitEvent(_ event: TogglyEvent) {
        for listener in eventListeners.values {
            listener(event)
        }
    }

    func notifyFeatureChanges(previousFlags: FeatureFlags, newFlags: FeatureFlags) {
        let allKeys = Set(previousFlags.keys).union(Set(newFlags.keys))

        for key in allKeys {
            let previousValue = previousFlags[key]
            let newValue = newFlags[key]

            if previousValue != newValue {
                let event = FeatureChangedEvent(
                    featureKey: key,
                    previousValue: previousValue,
                    newValue: newValue
                )
                emitEvent(.featureChanged(event))

                let snapshot = makeCheckSnapshot(key, enabled: newValue ?? false)
                for handler in checkHandlers.values { handler(snapshot) }
                for handler in stateChangeHandlers.values {
                    handler(key, previousValue, newValue)
                }
            }
        }
    }

    private func hashIdentity(_ identity: String) -> String {
        // Simple hash for cache key
        var hash = 0
        for char in identity.unicodeScalars {
            hash = 31 &* hash &+ Int(char.value)
        }
        return String(format: "%08x", abs(hash))
    }
}

// MARK: - Supporting Types

private struct SignedDefinitionsResponse: Codable {
    let defs: FeatureFlags?
    let data: FeatureFlags?
}

/// Errors that can occur in Toggly operations.
public enum TogglyError: LocalizedError {
    case invalidResponse
    case httpError(statusCode: Int)
    case signatureVerificationFailed(String)

    public var errorDescription: String? {
        switch self {
        case .invalidResponse:
            return "Invalid response from server"
        case .httpError(let statusCode):
            return "HTTP error: \(statusCode)"
        case .signatureVerificationFailed(let message):
            return "Signature verification failed: \(message)"
        }
    }
}
