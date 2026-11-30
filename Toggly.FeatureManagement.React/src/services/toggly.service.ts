import {
  createTelemetryReporter,
  runFeatureUsageScope,
  type FeatureUsageScope,
  type TelemetryReporter,
} from '@ops-ai/toggly-client-telemetry'
import { attachBrowserLifecycle } from '@ops-ai/toggly-client-telemetry/browser'
import type {
  CacheLruIndex,
  EvaluatedDefinitions,
  Hook,
  TogglyEntityContext,
  TogglyEvaluationContext,
} from '@ops-ai/toggly-hooks-types';
import {
  appendEvaluationContext,
  evaluationContextCacheKey,
  isCacheLruEnabled,
  evaluateStoredFeatureKeys,
  normalizeEntityContext,
  normalizeEvaluationClaims,
  toBooleanDefinitions,
  parseCacheLruIndex,
  registerContext as registerEntityContext,
  removeCacheLruKeys,
  resolveEvaluatedDefinition,
  selectCacheLruKeysToEvict,
  serializeCacheLruIndex,
  touchCacheLruKey,
} from '@ops-ai/toggly-hooks-types';
import {
  applyLocalGate,
  buildFlagGateIndex,
  type FlagGateIndex,
  type LocalGate,
} from '@ops-ai/toggly-local-gates';
import { HookExecutor } from './hooks';
import type { EvaluatedVariantDef, VariantResult } from './variant.types';
import { decodeVariantValue } from '../utils/decode-variant-value';
import {
  decodeDateTimeValue,
  decodeJsonValue,
  decodeNumberValue,
  decodeStringValue,
  type FeatureValueType,
} from '../utils/feature-value-codec';
import {
  buildWebSocketUrl,
  getNextReconnectDelayMs,
  REFRESH_DEBOUNCE_MS,
  appendDefinitionsRevisionParam,
  applyFlagsUpdatedPlan,
  planFlagsUpdatedRefresh,
  shouldFetchOnSync,
  type WsSyncMessage,
} from '../utils/ws-sync';
import { buildDefinitionFetchHeaders } from '../utils/sdk-identity';
import {
  InMemoryJwksCache,
  asVariantDefsRecord,
  fetchEvaluatedSignedDefinitions,
  resolveEvaluatedFetchErrorState,
} from '@ops-ai/toggly-signed-defs';

export type { EvaluatedVariantDef, VariantResult } from './variant.types';
export type { EvaluatedDefinitions, TogglyEntityContext } from '@ops-ai/toggly-hooks-types';
export { isEntityGate, mapEntityContext, normalizeEntityContext, registerContext } from '@ops-ai/toggly-hooks-types';

const canUseStorage = (() => {
  try { return globalThis.window?.localStorage !== undefined }
  catch { return false }
})()
const CACHE_PREFIX = 'toggly:flags:'
const VARIANTS_CACHE_PREFIX = 'toggly:variants:'
const REVISION_CACHE_PREFIX = 'toggly:revision:'
const CACHE_LRU_KEY = 'toggly:cache-lru'

function stripEtagQuotes(revision: string | null | undefined): string | undefined {
  if (revision == null) return undefined

  let start = 0
  let end = revision.length
  while (start < end && revision[start] === '"') start++
  while (end > start && revision[end - 1] === '"') end--
  return revision.slice(start, end)
}

function getCacheKey(appKey: string, environment: string, contextKey = ''): string {
  const suffix = contextKey ? `:${contextKey}` : ''
  return `${CACHE_PREFIX}${appKey}:${environment}${suffix}`
}

function getVariantsCacheKey(appKey: string, environment: string, contextKey = ''): string {
  const suffix = contextKey ? `:${contextKey}` : ''
  return `${VARIANTS_CACHE_PREFIX}${appKey}:${environment}${suffix}`
}

function getRevisionCacheKey(appKey: string, environment: string, scope = ''): string {
  return `${REVISION_CACHE_PREFIX}${appKey}:${environment}${scope ? ':' + scope : ''}`
}

function isTrackedCacheKey(key: string): boolean {
  return key.startsWith(CACHE_PREFIX) || key.startsWith(VARIANTS_CACHE_PREFIX)
}

function loadLruIndex(): CacheLruIndex {
  try {
    return parseCacheLruIndex(localStorage.getItem(CACHE_LRU_KEY))
  } catch {
    return parseCacheLruIndex(null)
  }
}

function saveLruIndex(index: CacheLruIndex): void {
  try {
    localStorage.setItem(CACHE_LRU_KEY, serializeCacheLruIndex(index))
  } catch { /* storage full or unavailable */ }
}

function touchCacheKey(key: string, maxCacheKeys?: number | null): void {
  if (!canUseStorage || !isCacheLruEnabled(maxCacheKeys) || !isTrackedCacheKey(key)) {
    return
  }
  try {
    saveLruIndex(touchCacheLruKey(loadLruIndex(), key))
  } catch { /* ignore LRU failures */ }
}

function enforceMaxCacheKeys(protectKeys: string[], maxCacheKeys?: number | null): void {
  if (!canUseStorage || !isCacheLruEnabled(maxCacheKeys)) {
    return
  }
  try {
    let index = loadLruIndex()
    const toEvict = selectCacheLruKeysToEvict(index, maxCacheKeys as number, { protectKeys }).filter(
      (key) => isTrackedCacheKey(key),
    )
    if (toEvict.length === 0) {
      return
    }
    for (const key of toEvict) {
      try {
        localStorage.removeItem(key)
        // Revisions follow their response-mode bodies without consuming LRU slots.
        const revisionKey = key.replace(
          /^toggly:(?:flags|variants):(.*?):v3:(variants|evaluated):/, 'toggly:revision:$1:v2:$2:',
        )
        if (revisionKey !== key) localStorage.removeItem(revisionKey)
      } catch { /* ignore per-key removal failures */ }
    }
    index = removeCacheLruKeys(index, toEvict)
    saveLruIndex(index)
  } catch { /* ignore LRU failures */ }
}

function removeCacheKeysFromLruIndex(keys: string[], maxCacheKeys?: number | null): void {
  if (!canUseStorage || !isCacheLruEnabled(maxCacheKeys)) {
    return
  }
  try {
    saveLruIndex(removeCacheLruKeys(loadLruIndex(), keys))
  } catch { /* ignore LRU failures */ }
}

function clearCachedFlagsAndVariants(
  appKey: string,
  environment: string,
  contextKey = '',
  maxCacheKeys?: number | null,
): void {
  if (!canUseStorage) return
  try {
    const bodyScopes = [contextKey, `v3:evaluated:${contextKey}`, `v3:variants:${contextKey}`]
    const bodyKeys = bodyScopes.flatMap(scope => [
      getCacheKey(appKey, environment, scope), getVariantsCacheKey(appKey, environment, scope),
    ])
    bodyKeys.forEach(key => localStorage.removeItem(key))
    localStorage.removeItem(getRevisionCacheKey(appKey, environment))
    for (const mode of ['variants', 'evaluated']) {
      localStorage.removeItem(getRevisionCacheKey(appKey, environment, `v2:${mode}:${contextKey}`))
    }
    removeCacheKeysFromLruIndex(bodyKeys, maxCacheKeys)
  } catch { /* ignore */ }
}

function readCachedRevision(appKey: string, environment: string, scope: string): string | null {
  if (!canUseStorage) return null
  try {
    return localStorage.getItem(getRevisionCacheKey(appKey, environment, scope))
  } catch { return null }
}

function writeCachedRevision(appKey: string, environment: string, revision: string, scope: string): void {
  if (!canUseStorage) return
  try {
    localStorage.setItem(getRevisionCacheKey(appKey, environment, scope), revision)
  } catch { /* storage full or unavailable */ }
}

function variantDefsToFlags(defs: { [key: string]: EvaluatedVariantDef }): { [key: string]: boolean } {
  const out: { [key: string]: boolean } = {}
  for (const key of Object.keys(defs)) {
    out[key] = defs[key]?.enabled === true
  }
  return out
}

function readCachedFlags(
  appKey: string,
  environment: string,
  contextKey = '',
  maxCacheKeys?: number | null,
): EvaluatedDefinitions | null {
  if (!canUseStorage) return null
  try {
    const key = getCacheKey(appKey, environment, contextKey)
    const raw = localStorage.getItem(key)
    const parsed = raw ? (JSON.parse(raw) as EvaluatedDefinitions | null) : null
    if (raw != null && parsed != null) {
      touchCacheKey(key, maxCacheKeys)
    }
    return parsed
  } catch { return null }
}

function writeCachedFlags(
  appKey: string,
  environment: string,
  flags: EvaluatedDefinitions,
  contextKey = '',
  maxCacheKeys?: number | null,
): void {
  if (!canUseStorage) return
  try {
    const key = getCacheKey(appKey, environment, contextKey)
    const variantsKey = getVariantsCacheKey(appKey, environment, contextKey)
    localStorage.setItem(key, JSON.stringify(flags))
    touchCacheKey(key, maxCacheKeys)
    enforceMaxCacheKeys([key, variantsKey], maxCacheKeys)
  } catch { /* storage full or unavailable */ }
}

function readCachedVariants(
  appKey: string,
  environment: string,
  contextKey = '',
  maxCacheKeys?: number | null,
): { [key: string]: EvaluatedVariantDef } | null {
  if (!canUseStorage) return null
  try {
    const key = getVariantsCacheKey(appKey, environment, contextKey)
    const raw = localStorage.getItem(key)
    const parsed = raw ? (JSON.parse(raw) as { [key: string]: EvaluatedVariantDef } | null) : null
    if (raw != null && parsed != null) {
      touchCacheKey(key, maxCacheKeys)
    }
    return parsed
  } catch { return null }
}

function writeCachedVariants(
  appKey: string,
  environment: string,
  variants: { [key: string]: EvaluatedVariantDef },
  contextKey = '',
  maxCacheKeys?: number | null,
): void {
  if (!canUseStorage) return
  try {
    const key = getVariantsCacheKey(appKey, environment, contextKey)
    const flagsKey = getCacheKey(appKey, environment, contextKey)
    localStorage.setItem(key, JSON.stringify(variants))
    touchCacheKey(key, maxCacheKeys)
    enforceMaxCacheKeys([flagsKey, key], maxCacheKeys)
  } catch { /* storage full or unavailable */ }
}

/** Partial targeting update; an explicit identity update clears an omitted token. */
export interface TogglyContextUpdate extends TogglyEvaluationContext {
  instanceId?: string
}

interface EvaluationSnapshot {
  owner: Toggly
  features: EvaluatedDefinitions | null
  variants: { [key: string]: EvaluatedVariantDef } | null
  recordCheck?: (featureKey: string, variant: string) => void
}

export interface TogglyOptions {
  /** Aggregate browser telemetry defaults on with an application key. */
  enableTelemetry?: boolean
  /** Independent HTTP(S) collector base URL. Default: https://metrics.toggly.io. */
  metricsBaseUrl?: string
  /** Flush interval from 30000 to 60000 ms, jittered +/-20%. Default: 45000. */
  telemetryFlushIntervalMs?: number
  baseURI?: string
  verifySignatures?: boolean
  /**
   * When verifySignatures is enabled, only accept signatures from these key IDs.
   * Omit / empty = any kid present in JWKS is accepted.
   */
  allowedKeyIds?: string[]
  /**
   * Reject signed envelopes older than this many seconds when verifySignatures is enabled.
   * Omit / null / <=0 = disabled (back-compat).
   */
  maxSignatureAgeSeconds?: number | null
  appKey?: string
  environment?: string
  identity?: string
  /** Opaque instance capability supplied by your trusted backend. */
  instanceId?: string
  groups?: string[]
  claims?: Record<string, string>
  featureDefaults?: EvaluatedDefinitions
  showFeatureDuringEvaluation?: boolean
  /** Hooks to extend SDK behavior at key lifecycle points */
  hooks?: Hook[]
  /** Enable WebSocket live updates (defaults to true when appKey is set) */
  enableLiveUpdates?: boolean
  /** Enable localStorage caching of definitions. Default: true. Set false for SSR-only or privacy-sensitive contexts. */
  persistCache?: boolean
  /** Max identity-scoped cache keys (flags/variants). null/omit = unlimited. */
  maxCacheKeys?: number | null
  /**
   * Use /evaluated-variants-signed and expose {@link Toggly.getVariant} / {@link Toggly.getVariantValue}.
   * Matches @ops-ai/feature-flags-toggly when enableVariants is true.
   */
  enableVariants?: boolean
  /** Device-local gates applied as a read-time AND on worker-evaluated booleans */
  localGates?: LocalGate[]
  /** Optional SDK error callback for reporting fetch/cache/evaluation failures. */
  onError?: (message: string, error?: unknown) => void
}

export interface TogglyService {
  shouldShowFeatureDuringEvaluation: boolean
  _loadFeatures: () => Promise<{ [key: string]: boolean } | null>
  _featuresLoaded: () => Promise<{ [key: string]: boolean } | null>
  _evaluateFeatureGate: (
    gate: string[],
    requirement: string,
    negate: boolean,
    context?: TogglyEntityContextInput,
    kind?: string,
  ) => Promise<boolean>
  evaluateFeatureGate: (
    featureKeys: string[],
    requirement: string,
    negate: boolean,
    context?: TogglyEntityContextInput,
    kind?: string,
  ) => Promise<boolean>
  isFeatureOn: (
    featureKey: string,
    context?: TogglyEntityContextInput,
    kind?: string,
  ) => Promise<boolean>
  isFeatureOff: (
    featureKey: string,
    context?: TogglyEntityContextInput,
    kind?: string,
  ) => Promise<boolean>
  getVariant: (featureKey: string) => VariantResult | null
  getVariantValue: <T = unknown>(
    featureKey: string,
    isT?: (v: unknown) => v is T,
  ) => T | null
  getStringValue: (
    featureKey: string,
    context?: TogglyEntityContextInput,
    kind?: string,
  ) => Promise<string | null>
  getNumberValue: (
    featureKey: string,
    context?: TogglyEntityContextInput,
    kind?: string,
  ) => Promise<number | null>
  getJsonValue: (
    featureKey: string,
    context?: TogglyEntityContextInput,
    kind?: string,
  ) => Promise<unknown>
  getDateTimeValue: (
    featureKey: string,
    context?: TogglyEntityContextInput,
    kind?: string,
  ) => Promise<Date | null>
  /** @internal Silent projection for cached UI state or an already evaluated component gate. */
  _getVariantSnapshot?: (featureKey: string) => VariantResult | null
  recordUsage: (featureKey: string, variant?: string) => void
  use: <T>(
    featureKey: string,
    fn: (scope: FeatureUsageScope) => Promise<T>,
    variant?: string,
  ) => Promise<T>
  recordView: (featureKey: string, variant?: string) => void
  incrementCounter: (metricKey: string, value?: number) => void
  setGauge: (metricKey: string, value: number) => void
  flushTelemetry: () => Promise<void>
  dispose: () => void
  subscribeFeaturesRefresh: (listener: () => void) => () => void
  setLocalGates: (gates: LocalGate[]) => void
  notifyLocalGatesChanged: () => void
  subscribeLocalGatesChanged: (listener: () => void) => () => void
  setContext: (context: TogglyContextUpdate) => Promise<void>
  registerContext: <T>(kind: string, mapper: (entity: T) => TogglyEntityContext) => void
}

type TogglyEntityContextInput = TogglyEntityContext | Record<string, unknown> | null

export class Toggly implements TogglyService {
  private _config: TogglyOptions = {
    baseURI: 'https://definitions.toggly.io',
    verifySignatures: false,
    showFeatureDuringEvaluation: false,
    hooks: []
  }
  private _features: EvaluatedDefinitions | null = null
  /** Evaluated-signed defs when enableVariants (entity gates + per-call context). */
  private _entityEvaluatedFeatures: EvaluatedDefinitions | null = null
  /** Avoid skipping entity-rail fetch when variant flags were hydrated from cache. */
  private _entityEvaluatedFeaturesSynced = false
  private _entityEvaluatedFeaturesLoadPromise: Promise<boolean> | null = null
  private _variants: { [key: string]: EvaluatedVariantDef } | null = null
  private _loadingFeatures: boolean = false
  private readonly _hookExecutor = new HookExecutor()
  private readonly _featuresRefreshListeners = new Set<() => void>()
  private _localGates: LocalGate[] = []
  private _localGateIndex: FlagGateIndex = new Map()
  private readonly _localGatesChangedListeners = new Set<() => void>()
  private _lastError: string | undefined
  private _groups: string[] = []
  private _claims: Record<string, string> = {}
  private _telemetry?: TelemetryReporter
  private _detachTelemetry?: () => void
  private _generation = 0
  private _disposed = false
  private readonly _isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined'

  _ws: WebSocket | null = null
  _wsConnected: boolean = false
  _wsReconnectTimer: any = null
  _wsReconnectAttempt = 0
  _refreshDebounceTimer: any = null
  _cachedDefinitionsRevision: string | null = null
  _pendingDefinitionsPin: string | null = null
  _lastFallbackRefresh: number = 0
  private readonly _jwks = new InMemoryJwksCache()

  static readonly FALLBACK_REFRESH_INTERVAL = 20 * 60 * 1000

  shouldShowFeatureDuringEvaluation: boolean = false

  get lastError(): string | undefined {
    return this._lastError
  }

  private _reportError(message: string, error?: unknown): void {
    this._lastError = message
    this._config.onError?.(message, error)
  }

  private _applyInitialDefaults(config: TogglyOptions): void {
    if (!config.appKey) {
      this._applyFeatureDefaults(config)
      return
    }
    this._applyDefaultEnvironment(config)
  }

  private _applyFeatureDefaults(config: TogglyOptions): void {
    if (config.featureDefaults) {
      this._features = config.featureDefaults
      console.warn(
        'Toggly --- Using feature defaults as no application key provided when initializing the Toggly',
      )
      return
    }
    console.warn(
      'Toggly --- A valid application key is required to connect to your Toggly.io application for evaluating your features.',
    )
  }

  private _applyDefaultEnvironment(config: TogglyOptions): void {
    if (config.environment) return
    config.environment = 'Production'
    console.warn(
      'Toggly --- Using Production environment as no environment provided when initializing the Toggly',
    )
  }

  private _initializeConfiguredState(config: TogglyOptions): void {
    this._config = { ...this._config, ...config, instanceId: config.instanceId?.trim() || undefined }
    this.shouldShowFeatureDuringEvaluation = this._config.showFeatureDuringEvaluation!
    this._config.hooks?.forEach(hook => this._hookExecutor.addHook(hook))
    if (this._config.localGates) this.setLocalGates(this._config.localGates)
    this._groups = this._config.groups ? [...this._config.groups] : []
    this._claims = this._config.claims ? { ...this._config.claims } : {}
  }

  private _seedCachedFeatures(): void {
    if (this._features !== null || !this._canPersist || !this._config.appKey) return

    const appKey = this._config.appKey
    const env = this._config.environment ?? 'Production'
    const contextKey = this._bodyCacheKey()
    if (this._config.enableVariants) {
      const variants = readCachedVariants(appKey, env, contextKey, this._config.maxCacheKeys)
      if (variants) {
        this._variants = variants
        this._features = variantDefsToFlags(variants)
      }
    }
    if (this._features !== null) return

    const flags = readCachedFlags(appKey, env, contextKey, this._config.maxCacheKeys)
    if (flags) this._features = flags
  }

  constructor(config: TogglyOptions) {
    this._applyInitialDefaults(config)
    this._initializeConfiguredState(config)
    this._seedCachedFeatures()
  }

  private _ensureTelemetry(): TelemetryReporter | undefined {
    if (!this._disposed && !this._telemetry && this._isBrowser && this._config.appKey && this._config.enableTelemetry !== false) {
      this._telemetry = createTelemetryReporter({
        appKey: this._config.appKey,
        identity: this._config.identity,
        instanceId: this._config.instanceId,
        environment: this._config.environment,
        metricsBaseUrl: this._config.metricsBaseUrl,
        telemetryFlushIntervalMs: this._config.telemetryFlushIntervalMs,
        onDiagnostic: diagnostic => this._reportError(`Toggly telemetry: ${diagnostic}`),
      })
      this._detachTelemetry = attachBrowserLifecycle(this._telemetry)
    }
    return this._telemetry
  }

  private get _definitionsRevision(): string | null {
    if (this._cachedDefinitionsRevision) {
      return this._cachedDefinitionsRevision
    }
    if (!this._canPersist || !this._config.appKey) {
      return null
    }
    const appKey = this._config.appKey
    const env = this._config.environment ?? 'Production'
    const scope = this._bodyCacheKey()
    if (readCachedFlags(appKey, env, scope) === null ||
      (this._config.enableVariants && readCachedVariants(appKey, env, scope) === null)) return null
    return readCachedRevision(appKey, env, this._revisionScope())
  }

  private _cacheDefinitionsRevision(revision: string | null | undefined): void {
    if (!revision || !this._config.appKey) {
      return
    }
    this._cachedDefinitionsRevision = revision
    if (this._canPersist) {
      const appKey = this._config.appKey
      const env = this._config.environment ?? 'Production'
      const scope = this._bodyCacheKey()
      // Another live owner can evict our persisted snapshot while memory remains valid.
      if (readCachedFlags(appKey, env, scope) === null ||
        (this._config.enableVariants && readCachedVariants(appKey, env, scope) === null)) return
      writeCachedRevision(appKey, env, revision, this._revisionScope())
    }
  }

  private _scheduleDebouncedRefresh(forceJwksRefresh = false): void {
    if (this._refreshDebounceTimer) {
      clearTimeout(this._refreshDebounceTimer)
    }
    const generation = this._generation
    this._refreshDebounceTimer = setTimeout(() => {
      if (this._disposed || generation !== this._generation) return
      this._refreshDebounceTimer = null
      if (forceJwksRefresh) {
        this._cachedDefinitionsRevision = null
        if (this._config.verifySignatures) {
          this._jwks.clear()
        }
      }
      void this._refreshFeatures()
    }, REFRESH_DEBOUNCE_MS)
  }

  private _handleWsSyncMessage(message: WsSyncMessage): void {
    const previousRevision = this._definitionsRevision
    if (shouldFetchOnSync(message, previousRevision)) {
      // Do not cache WS etag before HTTP confirms — avoids conditional 304 with stale defs.
      this._scheduleDebouncedRefresh()
      return
    }
    if (message.etag) {
      this._cacheDefinitionsRevision(message.etag)
    }
  }

  private _beginPinnedDefinitionsRefresh(pin: string | null): void {
    this._pendingDefinitionsPin = pin
    this._cachedDefinitionsRevision = null
    this._scheduleDebouncedRefresh()
  }

  private _handleWsUpdateMessage(message: WsSyncMessage): void {
    applyFlagsUpdatedPlan(
      planFlagsUpdatedRefresh(message, this._definitionsRevision),
      message,
      {
        refreshJwks: () => this._scheduleDebouncedRefresh(true),
        refreshPinned: (pin) => this._beginPinnedDefinitionsRefresh(pin),
        cacheEtagIfPresent: (etag) => this._cacheDefinitionsRevision(etag),
      },
    )
  }

  private get _canPersist(): boolean {
    return this._config.persistCache !== false && canUseStorage
  }

  private _getEvaluationContext(): TogglyEvaluationContext {
    return {
      identity: this._config.identity || undefined,
      groups: this._groups.length ? [...this._groups] : undefined,
      claims: Object.keys(this._claims).length ? { ...this._claims } : undefined,
    }
  }

  private _contextCacheKey(): string {
    if (this._config.instanceId) return `i:${encodeURIComponent(this._config.instanceId)}`
    const context = this._getEvaluationContext()
    if (!context.groups && !context.claims && !context.identity?.includes('|')) return evaluationContextCacheKey(context)
    const groups = [...(context.groups ?? [])].sort((left, right) => {
      if (left === right) return 0
      return left < right ? -1 : 1
    })
    const claims = Object.entries(normalizeEvaluationClaims(context.claims) ?? {})
      .sort(([left], [right]) => left.localeCompare(right))
    return `v2:${encodeURIComponent(JSON.stringify([context.identity ?? '', groups, claims]))}`
  }

  private _bodyCacheKey(): string {
    // Legacy bodies were shared across modes and cannot validate a scoped revision.
    return `v3:${this._config.enableVariants ? 'variants' : 'evaluated'}:${this._contextCacheKey()}`
  }

  private _revisionScope(): string {
    return `v2:${this._config.enableVariants ? 'variants' : 'evaluated'}:${this._contextCacheKey()}`
  }

  private _buildDefinitionsUrl(
    endpoint: 'evaluated-signed' | 'evaluated-variants-signed',
    appKey: string,
    env: string,
  ): URL {
    const parsed = new URL(this._config.baseURI ?? 'https://definitions.toggly.io')
    parsed.pathname = `${parsed.pathname.replace(/\/$/, '')}/${endpoint}/${appKey}/${env}`
    parsed.searchParams.delete('i')
    const mode = endpoint === 'evaluated-variants-signed' ? 'variants' : 'evaluated'
    if (this._config.instanceId) {
      const keys: string[] = []
      parsed.searchParams.forEach((_value, key) => keys.push(key))
      for (const key of keys) {
        if (key === 'u' || key === 'userId' || key === 'g' || key.startsWith('claim.')) {
          parsed.searchParams.delete(key)
        }
      }
      parsed.searchParams.set('i', this._config.instanceId)
    } else {
      appendEvaluationContext(parsed, this._getEvaluationContext(), mode)
    }
    return parsed
  }

  private _entityRailRevision(pin: string | null): string | null {
    if (pin) return null
    if (!this._entityEvaluatedFeatures) return null
    return this._definitionsRevision
  }

  private async _loadEntityEvaluatedFeatures(
    generation: number,
    appKey: string,
    env: string,
    pin: string | null,
  ): Promise<boolean> {
    if (!this._config.enableVariants || !this._config.appKey) {
      this._entityEvaluatedFeatures = null
      return false
    }
    const fetchUrl = appendDefinitionsRevisionParam(
      this._buildDefinitionsUrl('evaluated-signed', appKey, env).toString(),
      pin,
    )
    const previousEntityDefs = this._entityEvaluatedFeatures
    try {
      const loaded = await fetchEvaluatedSignedDefinitions(
        fetchUrl,
        this._jwks,
        {
          ...this._config,
          baseURI: this._config.baseURI ?? 'https://definitions.toggly.io',
        },
        {
          // Do not reuse the variants etag until entity defs were loaded once.
          revision: this._entityRailRevision(pin),
          headers: buildDefinitionFetchHeaders(),
        },
      )
      if (generation !== this._generation || this._disposed) return false
      if (loaded.notModified) {
        return this._entityEvaluatedFeatures !== null
      }
      this._entityEvaluatedFeatures = (loaded.defs ?? {}) as EvaluatedDefinitions
      return true
    } catch (error) {
      if (generation === this._generation && !this._disposed) {
        this._entityEvaluatedFeatures = previousEntityDefs
        this._reportError('Error fetching entity-evaluated features', error)
      }
      return false
    }
  }

  private async _runEntityEvaluatedFeaturesLoad(
    generation: number,
    appKey: string,
    env: string,
    pin: string | null,
  ): Promise<boolean> {
    const loaded = await this._loadEntityEvaluatedFeatures(generation, appKey, env, pin)
    if (loaded && generation === this._generation && !this._disposed) {
      this._entityEvaluatedFeaturesSynced = true
    }
    return loaded
  }

  private async _syncEntityEvaluatedFeaturesIfNeeded(
    generation: number,
    appKey: string,
    env: string,
    pin: string | null,
  ): Promise<void> {
    if (
      !this._config.enableVariants ||
      this._entityEvaluatedFeaturesSynced ||
      generation !== this._generation ||
      this._disposed
    ) {
      return
    }
    if (this._entityEvaluatedFeaturesLoadPromise) {
      await this._entityEvaluatedFeaturesLoadPromise
      return
    }
    this._entityEvaluatedFeaturesLoadPromise = this._runEntityEvaluatedFeaturesLoad(
      generation,
      appKey,
      env,
      pin,
    )
    try {
      await this._entityEvaluatedFeaturesLoadPromise
    } finally {
      this._entityEvaluatedFeaturesLoadPromise = null
    }
  }

  setContext = async (context: TogglyContextUpdate): Promise<void> => {
    if (this._disposed) return
    this._generation++
    this._loadingFeatures = false
    this.stopWebSocket()
    if (context.identity !== undefined) {
      this._config.identity = context.identity || undefined
      if (context.instanceId === undefined) this._config.instanceId = undefined
    }
    if (context.instanceId !== undefined) this._config.instanceId = context.instanceId.trim() || undefined
    if (context.groups !== undefined) this._groups = [...context.groups]
    if (context.claims !== undefined) this._claims = { ...context.claims }
    this._cachedDefinitionsRevision = null
    this._pendingDefinitionsPin = null
    this._lastFallbackRefresh = 0
    this._entityEvaluatedFeatures = null
    this._entityEvaluatedFeaturesSynced = false
    this._entityEvaluatedFeaturesLoadPromise = null
    const appKey = this._config.appKey ?? ''
    const env = this._config.environment ?? 'Production'
    const scope = this._bodyCacheKey()
    this._variants = this._canPersist && this._config.enableVariants
      ? readCachedVariants(appKey, env, scope, this._config.maxCacheKeys)
      : null
    if (this._variants) {
      this._features = variantDefsToFlags(this._variants)
    } else {
      this._features = this._canPersist
        ? readCachedFlags(appKey, env, scope, this._config.maxCacheKeys)
        : null
      this._features ??= { ...this._config.featureDefaults }
    }
    this._telemetry?.setContext({instanceId: this._config.instanceId, identity: this._config.identity})
    const generation = this._generation
    this.notifyFeaturesRefresh()
    if (generation !== this._generation || this._disposed) return
    // Failure retains this context and its scoped cache/defaults, never the previous user.
    await this._loadFeatures(true, { strict: true })
  }

  _loadFeatures = async (
    forceRefresh = false,
    options?: { strict?: boolean },
  ) => {
    if (this._disposed) return this._booleanFeatures()
    const generation = this._generation
    // Feature are currently being loaded
    if (this._loadingFeatures) {
      await new Promise<void>((resolve) => {
        const checkIfApiCallFinished = () => {
          if (!this._loadingFeatures || generation !== this._generation || this._disposed) {
            resolve()
          } else {
            setTimeout(checkIfApiCallFinished, 100)
          }
        }
        checkIfApiCallFinished()
      })
    }

    if (generation !== this._generation || this._disposed) return this._booleanFeatures()

    const appKey = this._config.appKey ?? ''
    const env = this._config.environment ?? 'Production'

    // Features already loaded
    if (this._features !== null && !forceRefresh) {
      await this._syncEntityEvaluatedFeaturesIfNeeded(generation, appKey, env, null)
      if (generation !== this._generation || this._disposed) return this._booleanFeatures()
      // When WebSocket is connected, throttle HTTP refreshes to fallback interval
      if (this._wsConnected) {
        const now = Date.now()
        if (now - this._lastFallbackRefresh < Toggly.FALLBACK_REFRESH_INTERVAL) {
          return this._booleanFeatures()
        }
        this._lastFallbackRefresh = now
      }

      return this._booleanFeatures()
    }

    this._loadingFeatures = true

    const isInitialLoad = this._ws === null && !this._wsConnected

    const contextKey = this._bodyCacheKey()

    try {
      const url = this._buildDefinitionsUrl(
        this._config.enableVariants ? 'evaluated-variants-signed' : 'evaluated-signed',
        appKey,
        env,
      ).toString()
      const pin = this._pendingDefinitionsPin
      this._pendingDefinitionsPin = null
      const fetchUrl = appendDefinitionsRevisionParam(url, pin)

      const loaded = await fetchEvaluatedSignedDefinitions(
        fetchUrl,
        this._jwks,
        {
          ...this._config,
          baseURI: this._config.baseURI ?? 'https://definitions.toggly.io',
        },
        {
          revision: pin ? null : this._definitionsRevision,
          headers: buildDefinitionFetchHeaders(),
        },
      )
      if (generation !== this._generation || this._disposed) return this._booleanFeatures()
      if (loaded.notModified) {
        this._cacheDefinitionsRevision(stripEtagQuotes(loaded.revision))
        if (isInitialLoad) this.startWebSocket()
        if (this._config.enableVariants) {
          const entityLoaded = await this._runEntityEvaluatedFeaturesLoad(generation, appKey, env, pin)
          if (entityLoaded && this._features) {
            await this._hookExecutor.executeAfterRefresh(toBooleanDefinitions(this._features))
            this.notifyFeaturesRefresh()
          }
        }
        return this._booleanFeatures()
      }
      const parsedDefs = loaded.defs

      if (this._config.enableVariants) {
        const defs = asVariantDefsRecord<EvaluatedVariantDef>(parsedDefs)
        this._variants = defs
        this._features = variantDefsToFlags(defs)
        if (this._features && this._canPersist) {
          writeCachedVariants(appKey, env, defs, contextKey, this._config.maxCacheKeys)
          writeCachedFlags(appKey, env, this._features, contextKey, this._config.maxCacheKeys)
        }
        await this._runEntityEvaluatedFeaturesLoad(generation, appKey, env, pin)
      } else {
        this._variants = null
        this._entityEvaluatedFeatures = null
        this._features = (parsedDefs ?? {}) as EvaluatedDefinitions
        if (this._features && this._canPersist) {
          writeCachedFlags(appKey, env, this._features, contextKey, this._config.maxCacheKeys)
        }
      }

      this._cacheDefinitionsRevision(stripEtagQuotes(loaded.revision))

      if (this._features) {
        await this._hookExecutor.executeAfterRefresh(toBooleanDefinitions(this._features))
      }
      if (generation !== this._generation || this._disposed) return this._booleanFeatures()
      this.notifyFeaturesRefresh()
    } catch (error) {
      if (generation !== this._generation || this._disposed) return this._booleanFeatures()
      this._reportError('Error fetching feature flags', error)
      if (generation !== this._generation || this._disposed) return this._booleanFeatures()
      const recovered = resolveEvaluatedFetchErrorState({
        enableVariants: !!this._config.enableVariants,
        featuresAlreadyLoaded: this._features !== null,
        readVariants: () =>
          this._canPersist
            ? readCachedVariants(appKey, env, contextKey, this._config.maxCacheKeys)
            : null,
        readFlags: () =>
          this._canPersist
            ? readCachedFlags(appKey, env, contextKey, this._config.maxCacheKeys)
            : null,
        defaults: this._config.featureDefaults ?? {},
        variantsToFlags: variantDefsToFlags,
      })
      if (recovered) {
        this._variants = recovered.variants
        this._features = recovered.features
      }
      if (options?.strict) {
        throw error
      }
      console.warn(
        'Toggly --- Using cached/default features as features could not be loaded from the Toggly API',
      )
      if (this._features) {
        await this._hookExecutor.executeAfterRefresh(toBooleanDefinitions(this._features))
      }
      if (generation !== this._generation || this._disposed) return this._booleanFeatures()
      this.notifyFeaturesRefresh()
    } finally {
      if (generation === this._generation) this._loadingFeatures = false
    }

    // Start WebSocket live updates after initial feature load
    if (generation !== this._generation || this._disposed) return this._booleanFeatures()
    if (isInitialLoad) {
      this.startWebSocket()
    }

    return this._features ? toBooleanDefinitions(this._features) : null
  }

  private _booleanFeatures(): { [key: string]: boolean } | null {
    return this._features ? toBooleanDefinitions(this._features) : null
  }

  _featuresLoaded = async () => {
    if (this._features) {
      const generation = this._generation
      const appKey = this._config.appKey ?? ''
      const env = this._config.environment ?? 'Production'
      await this._syncEntityEvaluatedFeaturesIfNeeded(generation, appKey, env, null)
      if (this._generation !== generation || this._disposed) {
        return this._booleanFeatures()
      }
      return toBooleanDefinitions(this._features)
    }
    return await this._loadFeatures()
  }

  private _captureEvaluation(): EvaluationSnapshot {
    return {owner: this, features: this._features, variants: this._variants, recordCheck: this._ensureTelemetry()?.captureCheck()}
  }

  private _getEffectiveFlagValue(
    flagKey: string,
    entityContext?: TogglyEntityContext | null,
    snapshot = this._captureEvaluation(),
  ): boolean {
    if (snapshot.owner !== this) return false
    const variant = snapshot.variants?.[flagKey]?.variant || 'enabled'
    const definition =
      this._entityEvaluatedFeatures && flagKey in this._entityEvaluatedFeatures
        ? this._entityEvaluatedFeatures[flagKey]
        : snapshot.features?.[flagKey]
    const remote = resolveEvaluatedDefinition(definition, entityContext)
    const enabled = applyLocalGate(remote, flagKey, this._localGates, this._localGateIndex)
    snapshot.recordCheck?.(flagKey, enabled ? variant : 'disabled')
    return enabled
  }

  _evaluateFeatureGate = async (
    gate: string[], requirement = 'all', negate = false,
    context?: TogglyEntityContextInput, kind?: string,
    snapshot?: EvaluationSnapshot,
  ) => {
    if (!snapshot) { await this._featuresLoaded(); snapshot = this._captureEvaluation() }
    const captured = snapshot
    const entityContext = normalizeEntityContext(context, kind)
    return evaluateStoredFeatureKeys(captured.features, gate.map(String),
      requirement === 'any' ? 'any' : 'all', negate,
      key => this._getEffectiveFlagValue(key, entityContext, captured))
  }

  evaluateFeatureGate = async (
    featureKeys: string[], requirement = 'all', negate = false,
    context?: TogglyEntityContextInput, kind?: string,
  ) => {
    await this._featuresLoaded()
    const snapshot = this._captureEvaluation()
    if (featureKeys.length > 0) {
      const dataMap = await this._hookExecutor.executeBeforeEvaluation(featureKeys[0])
      const result = await this._evaluateFeatureGate(featureKeys, requirement, negate, context, kind, snapshot)
      await this._hookExecutor.executeAfterEvaluation(featureKeys[0], dataMap, result)
      return result
    }
    return this._evaluateFeatureGate(featureKeys, requirement, negate, context, kind, snapshot)
  }

  isFeatureOn = async (
    featureKey: string, context?: TogglyEntityContextInput, kind?: string,
  ) => this.evaluateFeatureGate([featureKey], 'all', false, context, kind)

  isFeatureOff = async (
    featureKey: string, context?: TogglyEntityContextInput, kind?: string,
  ) => this.evaluateFeatureGate([featureKey], 'all', true, context, kind)

  registerContext = <T>(kind: string, mapper: (entity: T) => TogglyEntityContext): void => {
    registerEntityContext(kind, mapper)
  }

  /**
   * Current variant assignment for a feature (requires {@link TogglyOptions.enableVariants} and loaded data).
   */
  getVariant(featureKey: string): VariantResult | null {
    if (!this._config.enableVariants || !this._variants) return null
    const snapshot = this._captureEvaluation()
    const entry = snapshot.variants?.[featureKey]
    const enabled = this._getEffectiveFlagValue(featureKey, undefined, snapshot)
    return enabled && entry?.variant ? {name: entry.variant, configurationValue: entry.configurationValue} : null
  }

  /** @internal Silent projection for cached UI state or an already evaluated component gate. */
  _getVariantSnapshot(featureKey: string): VariantResult | null {
    const entry = this._variants?.[featureKey]
    if (!this._config.enableVariants || !entry?.variant || !applyLocalGate(entry.enabled === true, featureKey, this._localGates, this._localGateIndex)) return null
    return {name: entry.variant, configurationValue: entry.configurationValue}
  }

  /**
   * Configuration payload for the assigned variant, if any.
   * Optional `isT` type guard soft-fails to null on mismatch.
   */
  getVariantValue<T = unknown>(
    featureKey: string,
    isT?: (v: unknown) => v is T,
  ): T | null {
    const variant = this.getVariant(featureKey)
    return decodeVariantValue(variant?.configurationValue, isT)
  }

  /**
   * Resolve one typed flag value (OPS-2102).
   *
   * - Not enabled → `null`.
   * - Declared `valueType` (from the evaluated envelope; legacy catalogs omit
   *   it) mismatching `decode`'s own type soft-nulls instead of throwing.
   * - Source value: the evaluated envelope's `value`, else its
   *   `configurationValue`, else the assigned variant's `configurationValue`.
   */
  private readonly _resolveTypedValue = async <T>(
    featureKey: string,
    decode: (raw: unknown, declared?: FeatureValueType | null) => T | null,
    context?: TogglyEntityContextInput,
    kind?: string,
  ): Promise<T | null> => {
    const enabled = await this.isFeatureOn(featureKey, context, kind)
    if (!enabled) {
      return null
    }
    const snapshot = this._captureEvaluation()
    const definition =
      this._entityEvaluatedFeatures && featureKey in this._entityEvaluatedFeatures
        ? this._entityEvaluatedFeatures[featureKey]
        : snapshot.features?.[featureKey]
    // Include hybrid EntityGate + value envelopes (OPS-2102 wire). Pure gates
    // have no top-level value/configurationValue and soft-null below.
    const carrier =
      definition !== null && typeof definition === 'object'
        ? (definition as unknown as Record<string, unknown>)
        : undefined
    // enableVariants reduces snapshot.features to plain booleans
    // (see variantDefsToFlags), which drops the catalog's declared
    // valueType. Fall back to the variant envelope's own valueType so
    // typed getters still see it (OPS-2102 review finding).
    const declaredValueType =
      (carrier?.['valueType'] as FeatureValueType | undefined) ??
      snapshot.variants?.[featureKey]?.valueType ??
      null
    let sourceValue: unknown
    if (carrier) {
      sourceValue =
        carrier['value'] === undefined
          ? carrier['configurationValue']
          : carrier['value']
    } else {
      // Prefer the variants-rail payload directly. getVariant requires a
      // variant name; enabled flags can still carry configurationValue/value
      // without one (or after clients strip the default projection).
      const variantEntry = snapshot.variants?.[featureKey] as
        | { value?: unknown; configurationValue?: unknown }
        | undefined
      sourceValue =
        variantEntry?.value === undefined
          ? variantEntry?.configurationValue
          : variantEntry.value
    }
    return decode(sourceValue, declaredValueType)
  }

  /** Typed getter for `string` flag values. Returns `null` when disabled, unset, or mistyped. */
  getStringValue = (
    featureKey: string,
    context?: TogglyEntityContextInput,
    kind?: string,
  ): Promise<string | null> => this._resolveTypedValue(featureKey, decodeStringValue, context, kind)

  /** Typed getter for `number` flag values. Returns `null` when disabled, unset, or mistyped. */
  getNumberValue = (
    featureKey: string,
    context?: TogglyEntityContextInput,
    kind?: string,
  ): Promise<number | null> => this._resolveTypedValue(featureKey, decodeNumberValue, context, kind)

  /** Typed getter for `json` flag values (object/array). Returns `null` when disabled, unset, or mistyped. */
  getJsonValue = (
    featureKey: string,
    context?: TogglyEntityContextInput,
    kind?: string,
  ): Promise<unknown> => this._resolveTypedValue(featureKey, decodeJsonValue, context, kind)

  /** Typed getter for `datetime` flag values, decoded to a `Date`. Returns `null` when disabled, unset, or mistyped. */
  getDateTimeValue = (
    featureKey: string,
    context?: TogglyEntityContextInput,
    kind?: string,
  ): Promise<Date | null> => this._resolveTypedValue(featureKey, decodeDateTimeValue, context, kind)

  /**
   * Subscribe to feature (and variant) data updates after HTTP refresh or WebSocket-driven reload.
   * @returns Unsubscribe function.
   */
  subscribeFeaturesRefresh(listener: () => void): () => void {
    this._featuresRefreshListeners.add(listener)
    return () => {
      this._featuresRefreshListeners.delete(listener)
    }
  }

  private notifyFeaturesRefresh(): void {
    this._featuresRefreshListeners.forEach((listener) => {
      try {
        listener()
      } catch (e) {
        console.error('[Toggly] Error in features refresh listener:', e)
      }
    })
  }

  setLocalGates(gates: LocalGate[]): void {
    this._localGates = [...gates]
    this._localGateIndex = buildFlagGateIndex(this._localGates)
  }

  notifyLocalGatesChanged(): void {
    this._localGatesChangedListeners.forEach((listener) => {
      try {
        listener()
      } catch (e) {
        console.error('[Toggly] Error in local gates listener:', e)
      }
    })
  }

  subscribeLocalGatesChanged(listener: () => void): () => void {
    this._localGatesChangedListeners.add(listener)
    return () => {
      this._localGatesChangedListeners.delete(listener)
    }
  }

  startWebSocket = () => {
    if (this._disposed || !this._config.appKey) {
      return
    }

    if (this._config.enableLiveUpdates === false) {
      return
    }

    this.stopWebSocket()

    const wsUrl = buildWebSocketUrl(
      this._config.baseURI ?? 'https://definitions.toggly.io',
      this._config.appKey,
      this._definitionsRevision,
    )

    const ws = new WebSocket(wsUrl)
    const generation = this._generation
    const current = () => !this._disposed && generation === this._generation && this._ws === ws

    ws.onopen = () => {
      if (!current()) return
      this._wsConnected = true
      this._wsReconnectAttempt = 0
      this._lastFallbackRefresh = Date.now()
    }

    ws.onmessage = (event) => {
      if (!current()) return
      const data = event.data

      if (typeof data === 'string') {
        if (data === 'update' || data === 'flags-updated') {
          this._scheduleDebouncedRefresh()
          return
        }

        try {
          const message = JSON.parse(data) as WsSyncMessage
          if (message.type === 'ping') {
            return
          }
          if (message.type === 'sync') {
            this._handleWsSyncMessage(message)
            return
          }
          if (message.type === 'flags-updated' || message.type === 'update' || message.type === 'signing-key-updated') {
            this._handleWsUpdateMessage(message)
          }
        } catch (e) {
          // Unrecognized message, ignore
        }
      }
    }

    ws.onclose = () => {
      if (!current()) return
      this._wsConnected = false
      this._ws = null

      const delay = getNextReconnectDelayMs(this._wsReconnectAttempt)
      this._wsReconnectAttempt += 1
      this._wsReconnectTimer = setTimeout(() => {
        if (this._disposed || generation !== this._generation) return
        this.startWebSocket()
      }, delay)
    }

    ws.onerror = (error) => {
      if (!current()) return
      console.error('[Toggly] WebSocket error:', error)
    }

    this._ws = ws
  }

  stopWebSocket = () => {
    if (this._wsReconnectTimer) {
      clearTimeout(this._wsReconnectTimer)
      this._wsReconnectTimer = null
    }

    if (this._refreshDebounceTimer) {
      clearTimeout(this._refreshDebounceTimer)
      this._refreshDebounceTimer = null
    }

    if (this._ws) {
      this._ws.onopen = null
      this._ws.onmessage = null
      this._ws.onclose = null
      this._ws.onerror = null
      this._ws.close()
      this._ws = null
    }

    this._wsConnected = false
  }

  /**
   * Force-refresh features from the API (bypasses the loaded cache).
   * Used by WebSocket handlers to pull fresh definitions on update signals.
   */
  private _refreshFeatures = async () => {
    const generation = this._generation
    await this._loadFeatures(true)
    if (generation !== this._generation || this._disposed) return
    if (this._features && this._canPersist) {
      writeCachedFlags(
        this._config.appKey ?? '',
        this._config.environment ?? 'Production',
        this._features,
        this._bodyCacheKey(),
        this._config.maxCacheKeys,
      )
    }
  }

  /**
   * Clear current identity-scoped flags/variants localStorage entries and update the LRU index.
   */
  clearFeatureFlagsCache(): void {
    this._cachedDefinitionsRevision = null
    if (!this._config.appKey || !this._canPersist) {
      this._features = null
      this._variants = null
      return
    }
    clearCachedFlagsAndVariants(
      this._config.appKey,
      this._config.environment ?? 'Production',
      this._contextCacheKey(),
      this._config.maxCacheKeys,
    )
    this._features = null
    this._variants = null
  }

  /** Record explicit usage without evaluating a feature. */
  recordUsage(featureKey: string, variant = 'enabled'): void {
    this._ensureTelemetry()?.recordUsage(featureKey, variant)
  }

  use<T>(
    featureKey: string,
    fn: (scope: FeatureUsageScope) => Promise<T>,
    variant = 'enabled',
  ): Promise<T> {
    const reporter = this._ensureTelemetry()
    if (reporter) return reporter.use(featureKey, fn, variant)
    return runFeatureUsageScope(
      { recordAttempt: () => {}, recordSuccessDuration: () => {}, recordFailure: () => {} },
      fn,
    )
  }

  /** Record a view without evaluating a feature. */
  recordView(featureKey: string, variant = 'enabled'): void {
    this._ensureTelemetry()?.recordView(featureKey, variant)
  }

  incrementCounter(metricKey: string, value = 1): void {
    this._ensureTelemetry()?.incrementCounter(metricKey, value)
  }

  setGauge(metricKey: string, value: number): void {
    this._ensureTelemetry()?.setGauge(metricKey, value)
  }

  flushTelemetry(): Promise<void> {
    return this._telemetry?.flush() ?? Promise.resolve()
  }

  /** Synchronously release resources and attempt one final telemetry flush. */
  dispose(): void {
    this._disposed = true
    this._generation++
    this._loadingFeatures = false
    this._detachTelemetry?.()
    this._telemetry?.dispose()
    this._detachTelemetry = undefined
    this._telemetry = undefined
    this.stopWebSocket()
    this._featuresRefreshListeners.clear()
    this._localGatesChangedListeners.clear()
  }

  /**
   * Add a hook dynamically
   */
  addHook(hook: Hook): void {
    this._hookExecutor.addHook(hook)
  }

  /**
   * Remove a hook by name
   * @returns true if hook was found and removed, false otherwise
   */
  removeHook(name: string): boolean {
    return this._hookExecutor.removeHook(name)
  }
}

export default Toggly
