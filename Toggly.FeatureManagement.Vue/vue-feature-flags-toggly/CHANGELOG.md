## Unreleased

### Changed
- Declare `vue` `^3.2.45` as a peer dependency (and keep it as a pinned
  `3.2.45` devDependency for builds) so consumers do not get a second Vue copy.
- Prove packed hosts on Vue **3.2.45** (declared floor) and **3.5.47** (current
  latest) across Node **22 / 24 / 26**; require Node.js `>=22`.
- Bump `@ops-ai/toggly-hooks-types` to `^1.5.0` so evaluated `{ enabled, valueType,
  value }` envelopes resolve correctly for typed flag getters without relying on
  the CI monorepo overlay.
- Bump package toolchain devDependencies (Vite 8, Vitest 5, `@vitejs/plugin-vue`
  6, TypeScript 5.4, jsdom 30, `@types/node` 22) while keeping `vue-tsc` 1.x for
  declaration emit against the Vue 3.2.45 floor. Vitest 5 is required for Node
  26 jsdom `localStorage` in unit tests.

### Added
- Mocked HTTP API-contract evaluation specs for public entry points against
  realistic `/evaluated-signed` and `/evaluated-variants-signed` `{ defs }`
  payloads (`isFeatureOn` / `evaluateFeatureGate` / composables / components).
- Typed flag value getters `getStringValue`, `getNumberValue`, `getJsonValue`,
  and `getDateTimeValue` on `Toggly`, mirroring `getVariantValue`
  [OPS-2102][OPS-2105]. Each soft-nulls (never throws) when the flag is
  disabled, unset, or the declared `valueType` mismatches the getter. Source
  precedence: the evaluated envelope's `value`, else its `configurationValue`,
  else the assigned variant's `configurationValue`.

## 1.12.0

2026-10-11

### Added
- `use()` on the Toggly service for timed feature usage scopes [OPS-1758].

## 1.11.2

2026-09-27

### Fixed
- Recover from malformed definitions URLs so later feature refreshes can proceed.

## 1.11.1

2026-09-27

### Fixed
- Preserve complete HTTP ETag validators, including weak and quoted values, in conditional definitions requests.

## 1.11.0

2026-09-24

### Added
- Typed `getVariantValue<T>(…, isT?)` with soft-null decode and optional runtime type guard.
- Exported `decodeVariantValue` helper for the same soft decode policy.

## 1.10.0

2026-09-20

### Fixed

- Preserve configured definitions URL paths and unrelated query parameters while using only the current context token, including when a token is cleared.

- Make locale-independent UTF-16 group ordering explicit while preserving existing cache keys.

- Apply definitions updates that arrive while a component's evaluation hook is
  pending, without duplicating checks during initial hydration.
- Keep browser imports and in-memory evaluation available when storage access is denied.

- Keep evaluated and variant cache bodies separate, invalidate ambiguous legacy
  validators, and remove paired validators when bounded cache entries are evicted.
  Cached 304 results retain the correct flags and assigned variant in either mode.
- Report the current SDK version in definitions and live-update requests.

### Added

- Optional host-provided `instanceId` for definitions and telemetry; `i` takes
  precedence over client `u`. Client identity acceptance is default-off on the
  server, and HTTP 202 does not establish identity acceptance.

- Aggregate browser feature checks after entity and local gates, with explicit
  usage, view, counter, gauge, and flush APIs. Telemetry defaults on with an app
  key and supports opt-out, a separate collector URL, and a bounded flush interval.
- Flush on page hiding and teardown; keep SSR, keyless, and opted-out clients silent.

### Changed

- Keep queued checks, gauges and retries attributed to their original context.
  Identity updates clear the previous token unless a replacement is supplied.
  Token-scoped caches and revisions prevent previous-user definitions from
  returning during overlapping refreshes or cached HTTP 304 responses.
- Failed context refreshes still reject, but retain the new context and its cache
  or defaults instead of restoring the previous identity, token and definitions.
- Reinitialization cancels pending telemetry before replacing its transport.
  Use `flushTelemetry()` first to await sending pending events.

- Give each plugin app its own service and dispose it on app unmount. The exported
  singleton remains independent for standalone callers. Reinitialization replaces
  configuration and definitions without mixing app/environment telemetry.
- Count variant composable refreshes once and discard superseded reactive results
  and late initialization completions. Initial hydration does not duplicate checks.
- Verify real browser CORS/gzip, aggregation, and app unmount/remount in packed
  Vue 3.2.45 and 3.5.42 hosts; emit declarations using the minimum Vue compiler.

## 1.9.7

2026-09-13

### Changed

- Validate packed consumer builds with the declared Vue 3.2.45 minimum and
  current Vue 3.5.42, and require the current signed-definitions verifier.

## 1.9.6

2026-09-04

### Fixed
- `setContext` withholds prior enables and restores on failed fetch [OPS-900].
- P2 error-envelope hardening via #370; bump `toggly-signed-defs` after merge [OPS-900].

## 1.9.5

2026-08-30

### Fixed
- After WebSocket `flags-updated`, do not cache the message etag before HTTP
  confirms the revision (avoids If-None-Match matching and a stale 304).
- Pin post-notify definitions GETs with `?rev=` and omit If-None-Match until
  the HTTP response updates the cached revision.

## 1.9.4

- Normalize public npm metadata for provenance and docs links (no API change).

2026-08-28

### Fixed
- Publish installable semver ranges for `@ops-ai/toggly-hooks-types`,
  `@ops-ai/toggly-local-gates`, and `@ops-ai/toggly-signed-defs` instead of
  `file:` paths that leave unmet dependencies after `npm install`.

## 1.9.3

## 1.9.2

2026-08-23

### Changed
- Variant fetch-error fallback and defs-map coercion use shared
  `@ops-ai/toggly-signed-defs` helpers.

## 1.9.1

2026-08-21

### Changed
- Signed-definitions fetch now uses shared `@ops-ai/toggly-signed-defs`
  `InMemoryJwksCache`, `readAndParseEvaluatedResponse`, and
  `signedDefsClientOptions` instead of a per-SDK JWKS cache.

## 1.9.0

2026-08-19

### Added
- Entity context evaluation for mixed `evaluated-signed` definitions (`boolean |
  EntityGate`) via shared `@ops-ai/toggly-hooks-types` helpers.
- Optional `context` / `contextKind` on `isFeatureOn`, `evaluateFeatureGate`,
  `getEffectiveFlagValue`, `useFeatureGate`, and `<Feature>`.
- `registerContext(kind, mapper)` for domain-object → `TogglyEntityContext`
  mapping.
- Entity gates fail closed when no context is supplied.

## 1.8.1

2026-07-14

### Added
- Optional `maxSignatureAgeSeconds` freshness check when `verifySignatures` is
  enabled (rejects stale signed envelopes; omit / <=0 keeps prior behavior).
- Optional `allowedKeyIds` allowlist passed through to signature verification.
- Uses shared `@ops-ai/toggly-signed-defs` for ES256 verification (single source of truth).

## 1.8.0

2026-07-13

### Fixed
- Reject empty `signature`/`kid` in signed envelopes.
- Harden signed-defs verification: top-level-only `defs` extraction, apply
  verified raw bytes (not `envelope.defs`), and accept DER→P1363 on WebCrypto.
- Implemented `verifySignatures` for evaluated-signed responses: read raw body text, verify ES256 via Web Crypto double-hash over exact defs bytes, cache JWKS, and clear JWKS on `signing-key-updated`.

## 1.7.0

2026-07-11

### Added
- `maxCacheKeys` opt-in LRU eviction for identity-scoped flags/variants localStorage entries (sidecar index at `toggly:cache-lru`).
- `clearFeatureFlagsCache()` to remove the current context's flags/variants cache keys and update the LRU index.

## 1.6.1

2026-07-07

### Changed
- `useFeatureGate` now accepts a single options object (`{ featureKey?, featureKeys?, requirement?, negate?, toggly? }`) or a `computed()` when options depend on reactive props, instead of positional arguments.

### Fixed
- `<Feature>` no longer wraps slotted content in an extra `<div>` when visible.

## 1.6.0

2026-07-07

### Added
- `FeatureGateBuilder` component with scoped slot `{ enabled }` for conditional styling and behavior.
- `useFeatureFlag` and `useFeatureGate` composables mirroring the builder evaluation path.

## 1.5.0

2026-07-05

### Added
- `setContext({ identity?, groups?, claims? })` to update evaluation context at runtime and reload flags.
- `groups` and `claims` options on init for server-side evaluated definitions.

### Changed
- Evaluated-signed fetch URLs and localStorage cache keys use `@ops-ai/toggly-hooks-types@^1.3.0` (`appendEvaluationContext`, `evaluationContextCacheKey`).

## 1.4.1

2026-07-05

### Added
- SDK identity on definitions traffic: `User-Agent` on server HTTP, `X-Toggly-Sdk` / `X-Toggly-Sdk-Version` on browser HTTP, `sdk` + `sdkVersion` query params on WebSocket connect.

# Changelog

## 1.4.0

2026-07-05

### Changed

- WebSocket sync uses ETag-based revision tracking (`toggly:revision:{appKey}:{env}`) with `?rev=` on connect, conditional HTTP fetches (`If-None-Match` / `X-Definitions-Revision`), 304 handling, debounced refresh (300ms), and exponential reconnect backoff.
- Handles `sync`, etag-aware `flags-updated`, and `signing-key-updated` WebSocket messages.

## 1.3.0

2026-07-03

### Added

- `onError` reports feature refresh failures to Vue SDK consumers.

### Fixed

- Preserved loaded features on transient refresh failures instead of clearing UI state.
- `Feature` components re-evaluate when refreshed flags arrive.
- Failed closed for non-empty gates when no valid flags are available.

## 1.2.0

2026-06-28

### Added

- Device-local post-filter gates: `setLocalGates`, `notifyLocalGatesChanged`, and `subscribeLocalGatesChanged` apply a read-time AND on worker-evaluated booleans via `@ops-ai/toggly-local-gates`.
- `Feature` component and `useVariant` subscribe to local gate changes.
