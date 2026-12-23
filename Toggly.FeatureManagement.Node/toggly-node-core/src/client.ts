import type {
  TogglyClient,
  TogglyServerConfig,
  TogglyState,
  FeatureDefinitions,
  FeatureRequirement,
  EvaluationEntityContext,
  EvaluationContext,
  Hook,
  VariantResult,
} from './types.js'
import { DEFAULT_CONFIG, INITIAL_STATE, CACHE_KEYS } from './constants.js'
import { HookExecutor } from './hooks.js'
import {
  MemoryCacheProvider,
  FileCacheProvider,
  DefinitionsCache,
} from './cache.js'
import {
  generateUUID,
  deepMerge,
  createLogger,
} from './utils.js'
import WebSocket from 'ws'
import {
  buildWebSocketUrl,
  extractDefinitionsRevision,
  getNextReconnectDelayMs,
  REFRESH_DEBOUNCE_MS,
  appendDefinitionsRevisionParam,
  applyFlagsUpdatedPlan,
  planFlagsUpdatedRefresh,
  shouldFetchOnSync,
  type WsSyncMessage,
} from './ws-sync.js'
import { buildDefinitionFetchHeaders } from './sdk-identity.js'
import {
  parseSignedEnvelope,
  parseDefinitionsFromRaw,
  verifySignedDefinitions,
  type JwkSet,
} from './verify.js'
import {
  normalizeEntityContext,
  type TogglyEntityContext,
} from '@ops-ai/toggly-hooks-types'
import {
  allocateVariant,
  evaluateDefinitions,
  evaluateFeatureGate as evaluateLocalFeatureGate,
  indexDefinitions,
  parseDefinitionsPayload,
  snapshotEvaluatedBooleans,
  type EvalContext,
  type FeatureDefinitionModel,
} from '@ops-ai/toggly-eval'
import {
  registerContext as registerEntityContext,
  registerEntityContextsAtStartup,
} from './entity-context-registration.js'
import { TelemetryRuntime } from './telemetry/index.js'
import { decodeVariantValue } from './decode-variant-value.js'
import {
  decodeDateTimeValue,
  decodeJsonValue,
  decodeNumberValue,
  decodeStringValue,
  type FeatureValueType,
} from './feature-value-codec.js'

/**
 * Catalog fields for OPS-2102 typed flag values, not yet declared on the
 * published `@ops-ai/toggly-eval` `FeatureDefinitionModel`. Read via this
 * local extension so typed getters work against whatever the definitions
 * API actually returns, independent of that package's release cadence.
 */
type ValueTypedDefinition = FeatureDefinitionModel & {
  valueType?: FeatureValueType
  value?: unknown
  configurationValue?: unknown
}

function normalizeRevision(revision: string | null | undefined): string | null {
  if (!revision) {
    return null
  }

  let start = 0
  let end = revision.length
  while (revision[start] === '"') {
    start += 1
  }
  while (end > start && revision[end - 1] === '"') {
    end -= 1
  }
  return revision.slice(start, end)
}

function revisionsMatch(
  previous: string | null | undefined,
  incoming: string | null | undefined,
): boolean {
  const a = normalizeRevision(previous)
  const b = normalizeRevision(incoming)
  if (!a || !b) {
    return false
  }
  return a === b
}

function registerContext<T>(
  kind: string,
  mapper: (entity: T) => TogglyEntityContext,
  schema?: {
    keyProperty: string
    displayName?: string
    properties: Array<{ name: string; type: string }>
  },
): void {
  registerEntityContext(kind, mapper, schema)
}

/**
 * Create a new Toggly client
 */
export function createTogglyClient(
  initialConfig: TogglyServerConfig = {}
): TogglyClient {
  // Merge config with defaults
  let config: TogglyServerConfig = deepMerge(
    DEFAULT_CONFIG as TogglyServerConfig,
    initialConfig
  )

  // Initialize state (fresh Map — do not share INITIAL_STATE.definitions)
  const state: TogglyState = {
    ...INITIAL_STATE,
    features: { ...INITIAL_STATE.features },
    definitions: new Map(),
  }

  // Initialize logger
  let logger = createLogger(config.debug ?? false)

  // Initialize hook executor
  const hookExecutor = new HookExecutor(config.debug)

  // Register initial hooks
  if (config.hooks) {
    for (const hook of config.hooks) {
      hookExecutor.addHook(hook)
    }
  }

  // Initialize cache
  let cache: DefinitionsCache | null = null
  if (config.cacheProvider) {
    cache = new DefinitionsCache(config.cacheProvider, config.debug)
  } else if (config.enableFileCache) {
    cache = new DefinitionsCache(
      new FileCacheProvider(config.fileCachePath ?? '.toggly-cache', config.debug),
      config.debug
    )
  } else {
    // Default to memory cache
    cache = new DefinitionsCache(new MemoryCacheProvider(), config.debug)
  }

  // Refresh interval timer
  let refreshTimer: NodeJS.Timeout | null = null

  // WebSocket live updates
  let ws: WebSocket | null = null
  let wsConnected = false
  let wsReconnectTimer: NodeJS.Timeout | null = null
  let wsReconnectAttempt = 0
  let refreshDebounceTimer: NodeJS.Timeout | null = null
  let cachedDefinitionsRevision: string | null = null
  let pendingDefinitionsPin: string | null = null
  let lastFallbackRefresh = 0
  const FALLBACK_REFRESH_INTERVAL = 20 * 60 * 1000 // 20 minutes
  let cachedJwks: JwkSet | null = null
  let cachedJwksExpiry = 0
  const JWKS_TTL_MS = 60 * 60 * 1000

  // Streaming event source (for SSE) - legacy, kept for backward compat
  let streamingAbortController: AbortController | null = null

  // Usage + business metrics telemetry (optional gRPC transport)
  let telemetry: TelemetryRuntime | null = null
  /** True while a refresh is in flight — concurrent callers skip without counting. */
  let refreshInFlight = false

  function recordDefinitionCacheHit(): void {
    try {
      telemetry?.recordDefinitionCacheHit()
    } catch (error) {
      logger.debug('Failed to record definition cache hit:', error)
    }
  }

  function recordDefinitionCacheMiss(): void {
    try {
      telemetry?.recordDefinitionCacheMiss()
    } catch (error) {
      logger.debug('Failed to record definition cache miss:', error)
    }
  }

  function getDefinitionsRevision(): string | null {
    return cachedDefinitionsRevision ?? state.etag
  }

  function cacheDefinitionsRevision(revision: string | null | undefined): void {
    if (!revision) {
      return
    }
    cachedDefinitionsRevision = revision
    state.etag = revision
  }

  function clearJwksCache(): void {
    cachedJwks = null
    cachedJwksExpiry = 0
  }

  async function clearPersistedJwks(): Promise<void> {
    clearJwksCache()
    if (cache) {
      // Retired signing keys must not rehydrate from durable cache after rotation.
      await cache.clear(CACHE_KEYS.JWKS)
    }
  }

  async function reportError(error: Error, context: string): Promise<void> {
    state.error = error
    await hookExecutor.executeOnError(error, context)
    try {
      await config.onError?.(error, context)
    } catch (hookError) {
      logger.error('Error in onError callback:', hookError)
    }
  }

  function buildEvalContext(
    context?: EvaluationContext,
    entity?: EvaluationEntityContext,
    kind?: string,
  ): EvalContext {
    return {
      identity: context?.identity ?? config.identity,
      groups: context?.groups,
      traits: context?.traits,
      claims: context?.claims,
      request: context?.request,
      entity: normalizeEntityContext(entity, kind),
    }
  }

  function applyDefinitions(
    defs: Map<string, FeatureDefinitionModel>
  ): FeatureDefinitions {
    state.definitions = defs
    const snapshot = snapshotEvaluatedBooleans(defs, {
      identity: config.identity,
    })
    state.features = {
      ...config.featureDefaults,
      ...snapshot,
    }
    return state.features
  }

  function evaluateLocalFeature(
    featureKey: string,
    ctx: EvalContext,
  ): boolean {
    if (state.definitions.has(featureKey)) {
      return evaluateDefinitions(state.definitions, featureKey, ctx)
    }
    return config.featureDefaults?.[featureKey] ?? false
  }

  /**
   * Evaluate a feature and record a usage check once (when enabled).
   * Shared by isFeatureOn and evaluateFeatureGate so middleware gates inherit
   * recording without double-counting on the gate path.
   */
  function evaluateAndRecordCheck(featureKey: string, ctx: EvalContext): boolean {
    const result = evaluateLocalFeature(featureKey, ctx)
    if (telemetry?.usageEnabled) {
      telemetry.recordCheck(featureKey, result, ctx.identity)
    }
    return result
  }

  function evaluateLocalGate(
    featureKeys: string[],
    requirement: FeatureRequirement,
    negate: boolean,
    ctx: EvalContext,
  ): boolean {
    if (featureKeys.length === 0) {
      return !negate
    }

    // Prefer toggly-eval when every key has a stored definition (no defaults-only keys).
    const allDefined = featureKeys.every((key) => state.definitions.has(key))
    if (allDefined) {
      return evaluateLocalFeatureGate(
        state.definitions,
        featureKeys,
        requirement,
        negate,
        ctx,
      )
    }

    // No usage recording here — evaluateFeatureGate records once per key below.
    const check = (key: string) => evaluateLocalFeature(key, ctx)
    const result =
      requirement === 'any'
        ? featureKeys.some(check)
        : featureKeys.every(check)
    return negate ? !result : result
  }

  async function loadOrFetchJwks(force = false): Promise<JwkSet> {
    if (!force && cachedJwks && Date.now() < cachedJwksExpiry) {
      return cachedJwks
    }

    if (!force && cache) {
      const cached = await cache.getJwks(CACHE_KEYS.JWKS)
      if (cached) {
        try {
          const parsed = JSON.parse(cached) as JwkSet & { _expiresAt?: number }
          if (!parsed._expiresAt || parsed._expiresAt >= Date.now()) {
            cachedJwks = { keys: parsed.keys ?? [] }
            cachedJwksExpiry = parsed._expiresAt ?? Date.now() + JWKS_TTL_MS
            return cachedJwks
          }
        } catch {
          // ignore corrupt cache
        }
      }
    }

    const baseUrl = (config.baseUrl ?? DEFAULT_CONFIG.baseUrl).replace(/\/$/, '')
    const url = `${baseUrl}/.well-known/jwks`
    const response = await fetch(url, {
      headers: buildDefinitionFetchHeaders({ 'Content-Type': 'application/json' }),
    })
    if (!response.ok) {
      throw new Error(`JWKS fetch failed: HTTP ${response.status}`)
    }
    const jwks = (await response.json()) as JwkSet
    cachedJwks = jwks
    cachedJwksExpiry = Date.now() + JWKS_TTL_MS
    if (cache) {
      await cache.setJwks(
        CACHE_KEYS.JWKS,
        JSON.stringify({ ...jwks, _expiresAt: cachedJwksExpiry })
      )
    }
    return jwks
  }

  function scheduleDebouncedRefresh(forceJwksRefresh = false): void {
    if (refreshDebounceTimer) {
      clearTimeout(refreshDebounceTimer)
    }
    refreshDebounceTimer = setTimeout(() => {
      refreshDebounceTimer = null
      const run = async () => {
        if (forceJwksRefresh) {
          await clearPersistedJwks()
          cachedDefinitionsRevision = null
          state.etag = null
        }
        await refresh()
      }
      run().catch((error) => {
        logger.error('WebSocket-triggered refresh failed:', error)
      })
    }, REFRESH_DEBOUNCE_MS)
  }

  function handleWsSyncMessage(message: WsSyncMessage): void {
    const previousRevision = getDefinitionsRevision()
    if (shouldFetchOnSync(message, previousRevision)) {
      // Do not cache WS etag before HTTP confirms — avoids conditional 304 with stale defs.
      scheduleDebouncedRefresh()
      return
    }
    if (message.etag) {
      cacheDefinitionsRevision(message.etag)
    }
  }

  function handleWsUpdateMessage(message: WsSyncMessage): void {
    applyFlagsUpdatedPlan(
      planFlagsUpdatedRefresh(message, getDefinitionsRevision()),
      message,
      {
        refreshJwks: () => scheduleDebouncedRefresh(true),
        refreshPinned: (pin) => {
          pendingDefinitionsPin = pin
          cachedDefinitionsRevision = null
          scheduleDebouncedRefresh()
        },
        cacheEtagIfPresent: (etag) => cacheDefinitionsRevision(etag),
      },
    )
  }

  /**
   * Build the API URL for fetching definitions (server rail — no identity query).
   */
  function buildApiUrl(): string {
    const baseUrl = config.baseUrl ?? DEFAULT_CONFIG.baseUrl
    const appKey = config.appKey
    const environment = config.environment ?? DEFAULT_CONFIG.environment

    if (!appKey) {
      throw new Error('Toggly: appKey is required for API mode')
    }

    return `${baseUrl}/definitions-signed/${appKey}/${environment}`
  }

  /**
   * Fetch raw feature definitions from definitions-signed.
   * Returns defs plus whether this attempt applied a new revision (miss) or reused cache (hit).
   */
  async function fetchDefinitions(): Promise<{
    defs: Map<string, FeatureDefinitionModel>
    outcome: 'hit' | 'miss'
  }> {
    if (!config.appKey) {
      logger.debug('No appKey provided, using defaults only')
      return { defs: new Map(), outcome: 'hit' }
    }

    const pin = pendingDefinitionsPin
    pendingDefinitionsPin = null
    const url = appendDefinitionsRevisionParam(buildApiUrl(), pin)
    // Pin forces a cache-proof GET; do not treat prior etag as still current.
    const previousRevision = pin ? null : getDefinitionsRevision()
    const headers = buildDefinitionFetchHeaders({
      'Content-Type': 'application/json',
      ...(config.identity ? { 'x-toggly-identity': config.identity } : {}),
      ...(config.useEtag && previousRevision ? { 'If-None-Match': previousRevision } : {}),
    })

    const controller = new AbortController()
    const timeoutId = setTimeout(
      () => controller.abort(),
      config.timeout ?? DEFAULT_CONFIG.timeout
    )

    try {
      logger.debug('Fetching definitions from:', url)

      const response = await fetch(url, {
        method: 'GET',
        headers: {
          ...headers,
          // Node/undici RequestInit typings omit `cache`; Cache-Control is the
          // portable way to avoid intermediary HTTP caches on definition GETs.
          'Cache-Control': 'no-store',
        },
        signal: controller.signal,
      })

      clearTimeout(timeoutId)

      const responseRevision = normalizeRevision(extractDefinitionsRevision(response))

      // Handle 304 Not Modified — served from local definitions.
      if (response.status === 304) {
        logger.debug('Definitions unchanged (304)')
        if (responseRevision) {
          cacheDefinitionsRevision(responseRevision)
        }
        return { defs: state.definitions, outcome: 'hit' }
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`)
      }

      // Always parse the body on HTTP 200. Equal revision is still a cache hit
      // for telemetry (CDN replay), but the body must still be applied.
      const bodyText =
        typeof response.text === 'function'
          ? await response.text()
          : JSON.stringify(await response.json())

      let defsMap: Map<string, FeatureDefinitionModel>

      if (config.verifySignatures) {
        const { envelope, defsRaw } = parseSignedEnvelope(bodyText)
        const jwks = await loadOrFetchJwks()
        verifySignedDefinitions(defsRaw, envelope, jwks, config.allowedKeyIds, {
          maxSignatureAgeSeconds: config.maxSignatureAgeSeconds,
        })

        // Apply verified raw bytes — never envelope.defs from the outer parse.
        const defs = parseDefinitionsFromRaw(defsRaw)
        defsMap = parseDefinitionsPayload(defs)
      } else {
        const data = JSON.parse(bodyText) as unknown
        defsMap = parseDefinitionsPayload(data)
      }

      if (responseRevision) {
        cacheDefinitionsRevision(responseRevision)
      }

      const outcome: 'hit' | 'miss' = revisionsMatch(previousRevision, responseRevision)
        ? 'hit'
        : 'miss'
      logger.debug(
        outcome === 'hit'
          ? 'Definitions revision unchanged (200 same etag/rev); body applied'
          : `Fetched ${defsMap.size} definitions`,
      )

      return { defs: defsMap, outcome }
    } catch (error) {
      clearTimeout(timeoutId)

      if ((error as Error).name === 'AbortError') {
        throw new Error('Request timeout')
      }

      throw error
    }
  }

  /**
   * Refresh feature definitions
   */
  async function refresh(): Promise<FeatureDefinitions> {
    // Concurrent refresh skipped (in flight) — do not count.
    if (refreshInFlight) {
      logger.debug('Refresh already in progress, skipping')
      return state.features
    }

    refreshInFlight = true
    state.loading = true
    // Exactly one hit/miss per attempt: record after apply, skip catch if already counted.
    let outcomeRecorded = false

    try {
      const { defs, outcome } = await fetchDefinitions()
      applyDefinitions(defs)

      if (outcome === 'miss') {
        recordDefinitionCacheMiss()
      } else {
        recordDefinitionCacheHit()
      }
      outcomeRecorded = true

      state.lastRefresh = Date.now()
      state.error = null

      // Cache definitions + revision
      if (cache) {
        await cache.setDefinitionModels(
          CACHE_KEYS.DEFINITIONS,
          Array.from(state.definitions.values())
        )
        const revision = getDefinitionsRevision()
        if (revision) {
          await cache.setEtag(CACHE_KEYS.ETAG, revision)
        }
      }

      // Execute afterRefresh hooks
      await hookExecutor.executeAfterRefresh(state.features)

      logger.debug('Features refreshed successfully')

      return state.features
    } catch (error) {
      const err = error as Error
      logger.error('Failed to refresh features:', err)
      await reportError(err, 'refresh')

      // Preserve last-known-good in-memory definitions first.
      if (state.definitions.size > 0 || Object.keys(state.features).length > 0) {
        logger.debug('Preserving last-known-good in-memory features')
        // Network/apply failure while still serving cache — count hit only if not yet recorded.
        if (!outcomeRecorded) {
          recordDefinitionCacheHit()
        }
        return state.features
      }

      // Then try durable cache
      if (cache) {
        const cachedDefs = await cache.getDefinitionModels(CACHE_KEYS.DEFINITIONS)
        if (cachedDefs) {
          logger.debug('Using cached definitions (last-known-good)')
          if (!outcomeRecorded) {
            recordDefinitionCacheHit()
          }
          return applyDefinitions(indexDefinitions(cachedDefs))
        }
      }

      // Fall back to defaults only when no last-known-good flags exist.
      if (!outcomeRecorded) {
        recordDefinitionCacheHit()
      }
      state.definitions = new Map()
      state.features = config.featureDefaults ?? {}
      return state.features
    } finally {
      state.loading = false
      refreshInFlight = false
    }
  }

  /**
   * Clear in-memory features, ETag/revision, JWKS, and durable cache entries.
   */
  async function clearCache(): Promise<void> {
    state.definitions = new Map()
    state.features = { ...config.featureDefaults }
    state.etag = null
    cachedDefinitionsRevision = null
    clearJwksCache()
    if (cache) {
      await cache.clearAll()
    }
    logger.debug('Cleared feature and JWKS caches')
  }

  /**
   * Start automatic refresh interval
   */
  function startRefreshInterval(): void {
    const interval = config.refreshInterval ?? DEFAULT_CONFIG.refreshInterval

    if (interval <= 0) {
      logger.debug('Refresh interval disabled')
      return
    }

    if (refreshTimer) {
      clearInterval(refreshTimer)
    }

    refreshTimer = setInterval(() => {
      // When WebSocket is connected, throttle HTTP polls to fallback interval.
      // Skipped poll (live WS / in-memory still valid) counts as a cache hit.
      if (wsConnected) {
        const now = Date.now()
        if (now - lastFallbackRefresh < FALLBACK_REFRESH_INTERVAL) {
          recordDefinitionCacheHit()
          return
        }
        lastFallbackRefresh = now
      }
      refresh().catch((error) => {
        logger.error('Background refresh failed:', error)
      })
    }, interval)

    logger.debug(`Refresh interval started: ${interval}ms`)
  }

  /**
   * Stop automatic refresh interval
   */
  function stopRefreshInterval(): void {
    if (refreshTimer) {
      clearInterval(refreshTimer)
      refreshTimer = null
      logger.debug('Refresh interval stopped')
    }
  }

  /**
   * Build the WebSocket URL for live updates
   */
  function buildWsUrl(): string {
    if (config.streamingUrl) {
      return config.streamingUrl
    }
    return buildWebSocketUrl(
      config.baseUrl ?? DEFAULT_CONFIG.baseUrl,
      config.appKey!,
      getDefinitionsRevision(),
    )
  }

  /**
   * Start WebSocket connection for live updates
   */
  function startStreaming(): void {
    if (!config.appKey) {
      return
    }

    // enableStreaming defaults to true when appKey is set
    if (config.enableStreaming === false) {
      return
    }

    if (ws) {
      return
    }

    const wsUrl = buildWsUrl()
    logger.debug('Connecting WebSocket to:', wsUrl)

    try {
      ws = new WebSocket(wsUrl)

      ws.on('open', () => {
        wsConnected = true
        wsReconnectAttempt = 0
        lastFallbackRefresh = Date.now()
        logger.debug('WebSocket connected')
      })

      ws.on('message', (data: Buffer) => {
        const text = data.toString()
        if (text === 'update' || text === 'flags-updated') {
          scheduleDebouncedRefresh()
          return
        }

        try {
          const msg = JSON.parse(text) as WsSyncMessage
          if (msg.type === 'ping') {
            return
          }
          if (msg.type === 'sync') {
            handleWsSyncMessage(msg)
            return
          }
          if (msg.type === 'flags-updated' || msg.type === 'update' || msg.type === 'signing-key-updated') {
            handleWsUpdateMessage(msg)
          }
        } catch {
          // Non-JSON message already handled above
        }
      })

      ws.on('close', () => {
        wsConnected = false
        ws = null
        logger.debug('WebSocket disconnected, reconnecting in 5s')
        scheduleReconnect()
      })

      ws.on('error', (error) => {
        logger.error('WebSocket error:', error.message)
        // close event will fire after error, triggering reconnect
      })
    } catch (error) {
      logger.error('Failed to create WebSocket:', error)
      ws = null
      scheduleReconnect()
    }
  }

  /**
   * Schedule WebSocket reconnection
   */
  function scheduleReconnect(): void {
    if (wsReconnectTimer) {
      return
    }
    const delay = getNextReconnectDelayMs(wsReconnectAttempt)
    wsReconnectAttempt += 1
    wsReconnectTimer = setTimeout(() => {
      wsReconnectTimer = null
      startStreaming()
    }, delay)
  }

  /**
   * Stop WebSocket connection
   */
  function stopStreaming(): void {
    if (wsReconnectTimer) {
      clearTimeout(wsReconnectTimer)
      wsReconnectTimer = null
    }
    if (refreshDebounceTimer) {
      clearTimeout(refreshDebounceTimer)
      refreshDebounceTimer = null
    }
    if (ws) {
      ws.removeAllListeners()
      ws.close()
      ws = null
      wsConnected = false
    }
    if (streamingAbortController) {
      streamingAbortController.abort()
      streamingAbortController = null
    }
  }

  /**
   * Initialize the client
   */
  async function init(newConfig?: TogglyServerConfig): Promise<FeatureDefinitions> {
    if (newConfig) {
      config = deepMerge(config, newConfig)
      logger = createLogger(config.debug ?? false)
    }

    logger.debug('Initializing Toggly client')

    // Generate identity if not provided (used at eval time, not on fetch URL)
    if (!config.identity) {
      config.identity = generateUUID()
      logger.debug('Generated identity:', config.identity)
    }

    // Start usage/metrics before first refresh so snapshot + refresh outcomes are recorded.
    startTelemetry()

    // Try to load from cache first
    if (cache) {
      const cachedDefs = await cache.getDefinitionModels(CACHE_KEYS.DEFINITIONS)
      if (cachedDefs) {
        applyDefinitions(indexDefinitions(cachedDefs))
        logger.debug('Loaded', cachedDefs.length, 'definitions from cache')
        // Startup served from durable snapshot before first network — cache hit.
        recordDefinitionCacheHit()
      }
      const cachedEtag = await cache.getEtag(CACHE_KEYS.ETAG)
      if (cachedEtag) {
        cacheDefinitionsRevision(cachedEtag)
      }
    }

    // Fetch fresh definitions
    const features = await refresh()

    state.initialized = true

    // Start background refresh
    startRefreshInterval()

    // Start WebSocket live updates (always-on unless explicitly disabled)
    startStreaming()

    logger.debug('Toggly client initialized')

    await registerEntityContextsAtStartup({
      baseUrl: config.baseUrl ?? DEFAULT_CONFIG.baseUrl,
      appKey: config.appKey ?? '',
      registerOnStartup: config.registerContextsOnStartup ?? true,
      debug: config.debug ?? false,
      timeout: config.timeout ?? DEFAULT_CONFIG.timeout,
    })

    return features
  }

  /**
   * Evaluate a single feature locally from stored definitions
   */
  async function isFeatureOn(
    featureKey: string,
    context?: EvaluationContext,
    entity?: EvaluationEntityContext,
    kind?: string,
  ): Promise<boolean> {
    const evalContext = buildEvalContext(context, entity, kind)
    const hookContext: EvaluationContext = {
      identity: evalContext.identity,
      groups: evalContext.groups,
      traits: evalContext.traits,
    }

    // Execute beforeEvaluation hooks
    const hookData = await hookExecutor.executeBeforeEvaluation(
      featureKey,
      hookContext,
      config.featureDefaults?.[featureKey]
    )

    const result = evaluateAndRecordCheck(featureKey, evalContext)

    // Execute afterEvaluation hooks
    await hookExecutor.executeAfterEvaluation(featureKey, hookContext, hookData, result)

    return result
  }

  async function isFeatureOff(
    featureKey: string,
    context?: EvaluationContext,
    entity?: EvaluationEntityContext,
    kind?: string,
  ): Promise<boolean> {
    const isOn = await isFeatureOn(featureKey, context, entity, kind)
    return !isOn
  }

  async function evaluateFeatureGate(
    featureKeys: string[],
    requirement: FeatureRequirement = 'all',
    negate = false,
    context?: EvaluationContext,
    entity?: EvaluationEntityContext,
    kind?: string,
  ): Promise<boolean> {
    const evalContext = buildEvalContext(context, entity, kind)

    // Execute hooks for each feature
    for (const key of featureKeys) {
      const hookContext: EvaluationContext = {
        identity: evalContext.identity,
        groups: evalContext.groups,
        traits: evalContext.traits,
      }

      await hookExecutor.executeBeforeEvaluation(
        key,
        hookContext,
        config.featureDefaults?.[key]
      )
    }

    const result = evaluateLocalGate(featureKeys, requirement, negate, evalContext)

    // Record usage + after hooks once per evaluated feature (middleware isEnabled
    // paths call evaluateFeatureGate, so this covers Express/Fastify/Hono/Koa).
    for (const key of featureKeys) {
      const hookContext: EvaluationContext = {
        identity: evalContext.identity,
        groups: evalContext.groups,
        traits: evalContext.traits,
      }

      const featureResult = evaluateAndRecordCheck(key, evalContext)
      await hookExecutor.executeAfterEvaluation(key, hookContext, [], featureResult)
    }

    return result
  }

  /**
   * Assign a variant for a feature catalog-locally from cached definitions
   * (`@ops-ai/toggly-eval`'s MF-parity `allocateVariant`). No hooks/usage
   * recording here — matches the rest of the JS ecosystem's synchronous
   * `getVariant` contract (see `VariantResult` for the null cases).
   */
  function getVariant(
    featureKey: string,
    context?: EvaluationContext,
    entity?: EvaluationEntityContext,
    kind?: string,
  ): Promise<VariantResult | null> {
    const def = state.definitions.get(featureKey)
    if (!def) {
      return Promise.resolve(null)
    }

    const evalContext = buildEvalContext(context, entity, kind)
    const result = allocateVariant(def, evalContext, {
      ignoreCase: config.variantIgnoreCase ?? false,
    })

    if (!result.enabled || !result.variantName) {
      return Promise.resolve(null)
    }

    return Promise.resolve({ name: result.variantName, configurationValue: result.configurationValue })
  }

  async function getVariantValue<T = unknown>(
    featureKey: string,
    context?: EvaluationContext,
    entity?: EvaluationEntityContext,
    kind?: string,
    isT?: (v: unknown) => v is T,
  ): Promise<T | null> {
    const variant = await getVariant(featureKey, context, entity, kind)
    return decodeVariantValue(variant?.configurationValue, isT)
  }

  /**
   * Resolves `(raw value, declared valueType)` for the flag's own catalog
   * value (OPS-2102) — distinct from any assigned variant's
   * `configurationValue`. Soft-null source (`null`) for every typed getter
   * below: unknown feature, or disabled for this context. Evaluates through
   * `isFeatureOn` so hooks and usage recording match the boolean getters.
   */
  async function resolvedValueSource(
    featureKey: string,
    context?: EvaluationContext,
    entity?: EvaluationEntityContext,
    kind?: string,
  ): Promise<{ raw: unknown; declared: FeatureValueType | null } | null> {
    // Evaluate first so usage/hooks run, then re-read the definition so
    // enabled status and value share the same post-await snapshot.
    const enabled = await isFeatureOn(featureKey, context, entity, kind)
    if (!enabled) {
      return null
    }
    const definition = state.definitions.get(featureKey) as ValueTypedDefinition | undefined
    if (!definition) {
      return null
    }
    const raw = definition.value === undefined ? definition.configurationValue : definition.value
    return { raw, declared: definition.valueType ?? null }
  }

  /** Typed getter for `string` flag values. `null` when unknown, disabled, unset, or mistyped. */
  async function getStringValue(
    featureKey: string,
    context?: EvaluationContext,
    entity?: EvaluationEntityContext,
    kind?: string,
  ): Promise<string | null> {
    const source = await resolvedValueSource(featureKey, context, entity, kind)
    if (!source) return null
    return decodeStringValue(source.raw, source.declared)
  }

  /** Typed getter for `number` flag values. `null` when unknown, disabled, unset, or mistyped. */
  async function getNumberValue(
    featureKey: string,
    context?: EvaluationContext,
    entity?: EvaluationEntityContext,
    kind?: string,
  ): Promise<number | null> {
    const source = await resolvedValueSource(featureKey, context, entity, kind)
    if (!source) return null
    return decodeNumberValue(source.raw, source.declared)
  }

  /** Typed getter for `json` flag values (object/array). `null` when unknown, disabled, unset, or mistyped. */
  async function getJsonValue(
    featureKey: string,
    context?: EvaluationContext,
    entity?: EvaluationEntityContext,
    kind?: string,
  ): Promise<unknown> {
    const source = await resolvedValueSource(featureKey, context, entity, kind)
    if (!source) return null
    return decodeJsonValue(source.raw, source.declared)
  }

  /** Typed getter for `datetime` flag values, decoded to a `Date`. `null` when unknown, disabled, unset, or mistyped. */
  async function getDateTimeValue(
    featureKey: string,
    context?: EvaluationContext,
    entity?: EvaluationEntityContext,
    kind?: string,
  ): Promise<Date | null> {
    const source = await resolvedValueSource(featureKey, context, entity, kind)
    if (!source) return null
    return decodeDateTimeValue(source.raw, source.declared)
  }

  /**
   * Set user identity (eval-time only — does not re-fetch definitions)
   */
  async function setIdentity(identity: string): Promise<void> {
    // Execute beforeIdentify hooks
    const hookData = await hookExecutor.executeBeforeIdentify(identity)

    config.identity = identity

    // Execute afterIdentify hooks
    await hookExecutor.executeAfterIdentify(identity, hookData)
  }

  /**
   * Add a hook
   */
  function addHook(hook: Hook): void {
    hookExecutor.addHook(hook)
  }

  /**
   * Remove a hook by name
   */
  function removeHook(name: string): boolean {
    return hookExecutor.removeHook(name)
  }

  function recordUsage(featureKey: string, identity?: string, variant?: string): void {
    telemetry?.recordUsage(featureKey, identity ?? config.identity, variant)
  }

  function recordView(featureKey: string, identity?: string, variant?: string): void {
    telemetry?.recordView(featureKey, identity ?? config.identity, variant)
  }

  function recordUsageError(
    featureKey: string,
    identity?: string,
    variant?: string,
    count?: number,
  ): void {
    telemetry?.recordUsageError(featureKey, identity ?? config.identity, variant, count)
  }

  function recordUsageDuration(
    featureKey: string,
    durationMs: number,
    identity?: string,
    variant?: string,
    failed?: boolean,
  ): void {
    telemetry?.recordUsageDuration(
      featureKey,
      durationMs,
      identity ?? config.identity,
      variant,
      failed,
    )
  }

  function recordUsageScopeOutcome(
    featureKey: string,
    outcome: { failed?: boolean; cancelled?: boolean; durationMs?: number },
    identity?: string,
    variant?: string,
  ): void {
    telemetry?.recordUsageScopeOutcome(
      featureKey,
      outcome,
      identity ?? config.identity,
      variant,
    )
  }

  async function use<T>(
    featureKey: string,
    fn: (scope: import('./telemetry/usage-scope.js').FeatureUsageScope) => Promise<T>,
    identity?: string,
    variant?: string,
  ): Promise<T> {
    if (!telemetry) {
      const scope = { fail() {} }
      return fn(scope)
    }
    return telemetry.use(featureKey, fn, identity ?? config.identity, variant)
  }

  function measure(
    metricKey: string,
    value: number,
    options?: { feature?: string; variant?: string },
  ): void {
    telemetry?.measure(metricKey, value, options)
  }

  function incrementCounter(
    metricKey: string,
    value = 1,
    options?: { feature?: string; variant?: string },
  ): void {
    telemetry?.incrementCounter(metricKey, value, options)
  }

  function observe(
    metricKey: string,
    value: number,
    options?: { feature?: string; variant?: string },
  ): void {
    telemetry?.observe(metricKey, value, options)
  }

  async function flushTelemetry(): Promise<void> {
    await telemetry?.flushAll()
  }

  function startTelemetry(): void {
    if (!config.appKey) {
      return
    }
    if (telemetry) {
      void telemetry.close()
      telemetry = null
    }
    telemetry = new TelemetryRuntime(
      {
        appKey: config.appKey,
        environment: config.environment ?? DEFAULT_CONFIG.environment,
        metricsBaseUrl: config.metricsBaseUrl,
        enableUsageTracking: config.enableUsageTracking,
        enableMetrics: config.enableMetrics,
        systemMetrics: config.systemMetrics,
        usageFlushInterval: config.usageFlushInterval,
        metricsFlushInterval: config.metricsFlushInterval,
        instanceName: config.instanceName,
        appVersion: config.appVersion,
        usageClient: config.usageClient,
        metricsClient: config.metricsClient,
      },
      logger,
    )
    telemetry.start()
  }

  /**
   * Close the client and cleanup
   */
  async function close(): Promise<void> {
    stopRefreshInterval()
    stopStreaming()
    if (telemetry) {
      await telemetry.close()
      telemetry = null
    }
    hookExecutor.clear()
    logger.debug('Toggly client closed')
  }

  // Build and return client
  return {
    get state(): TogglyState {
      return { ...state, wsConnected, definitions: state.definitions }
    },
    get config(): TogglyServerConfig {
      return { ...config }
    },
    get identity(): string | undefined {
      return config.identity
    },
    set identity(value: string | undefined) {
      if (value) {
        setIdentity(value).catch((error) => {
          logger.error('Failed to set identity:', error)
        })
      }
    },
    init,
    refresh,
    clearCache,
    isFeatureOn,
    isFeatureOff,
    evaluateFeatureGate,
    getVariant,
    getVariantValue,
    getStringValue,
    getNumberValue,
    getJsonValue,
    getDateTimeValue,
    registerContext,
    setIdentity,
    addHook,
    removeHook,
    recordUsage,
    recordView,
    recordUsageError,
    recordUsageDuration,
    recordUsageScopeOutcome,
    use,
    measure,
    incrementCounter,
    observe,
    flushTelemetry,
    close,
  }
}

// Singleton instance for convenience
let defaultClient: TogglyClient | null = null

/**
 * Initialize the default Toggly client
 */
export async function initToggly(
  config: TogglyServerConfig
): Promise<TogglyClient> {
  if (defaultClient) {
    await defaultClient.close()
  }

  defaultClient = createTogglyClient(config)
  await defaultClient.init()

  return defaultClient
}

/**
 * Get the default Toggly client
 */
export function getToggly(): TogglyClient | null {
  return defaultClient
}

/**
 * Get the default client or throw if not initialized
 */
export function useToggly(): TogglyClient {
  if (!defaultClient) {
    throw new Error(
      'Toggly client not initialized. Call initToggly() first.'
    )
  }
  return defaultClient
}

/**
 * Close the default client
 */
export function closeToggly(): void | Promise<void> {
  if (defaultClient) {
    const client = defaultClient
    defaultClient = null
    return client.close()
  }
}
