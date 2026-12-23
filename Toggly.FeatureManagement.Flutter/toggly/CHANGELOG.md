## 2.1.0

2026-11-28

### Added
- Typed flag getters `Toggly.getStringValue`, `getNumberValue`, `getJsonValue<T>`
  (optional `fromJson`), and `getDateTimeValue` (ISO-8601) soft-decode the
  flag's value by its declared `valueType`, soft-nulling on a disabled
  feature, missing value, or a type mismatch [OPS-2107]. Without
  `enableVariants` they read the evaluated envelope
  `{enabled, valueType, value}`; with it they use the assigned variant's
  `configurationValue` (variant-less flags fall back to the envelope `value`).

### Fixed
- `{enabled, valueType, value}` evaluated envelopes are now parsed as boolean
  flags (previously fail-closed to `false`) [OPS-2102].
- A null slot in the targeting groups list no longer throws during `init` or
  `setContext`. The slot is ignored. A real group beside it is still sent.
  Identity stays a string, so a numeric user id cannot be passed [OPS-2093].

## 2.0.0

2026-11-04

### Changed
- **Breaking:** drop Dart 2 / Flutter &lt;3.22 support. Declared floors are now `sdk: '>=3.4.0 <4.0.0'` and `flutter: '>=3.22.0'`.
- Dependency: `equatable` `^2.0.5` → `^3.0.0` (unused transitively by public API; aligns with Dart ≥3.4).
- Dev tooling: `flutter_lints`/`lints` widened to span the Dart 3.4 floor through current 6.x (`>=3.0.0 <7.0.0` / `>=2.1.1 <7.0.0`); resolves to 6.x on current stable.
- CI floor probe pins Flutter **3.22.0** (matches declared floor; `crypto` ^3.0.6 needs Dart ≥3.4) alongside stable.
- Example host SDK ceiling widened to `<4.0.0` with Dart floor raised to `>=3.4.0`.
- Added `api_contract_evaluation_test.dart`: mocked evaluated-signed HTTP + public `isFeatureOn`/`evaluateFeatureGate` coverage.

## 1.13.2

2026-10-12

### Added
- Opt-in `TogglyConfig.systemMetrics` publishes chained `ExceptionCount` gauges
  every 10 seconds when frontend telemetry is enabled.
## 1.14.2

2026-10-16

### Fixed
- `use()` measures duration with a monotonic stopwatch so NTP / manual clock
  changes cannot inflate or zero `durationSumMs` / `errorDurationSumMs`
  (wall clock stays for Retry-After only) [OPS-1758].

## 1.14.1

2026-10-15

### Fixed
- `use()` pins attribution at scope start so mid-flight `setContext` cannot
  split attempt vs duration metrics across identities [OPS-1758].

## 1.14.0

2026-10-11

### Added
- Feature usage scopes via `Toggly.use` and telemetry compact-array slots for
  `errorCount`, `durationSumMs`, and `errorDurationSumMs` [OPS-1758].

## 1.13.1

2026-09-27

### Fixed
- Reject malformed or unverifiable signed flag caches before exposing their
  values. Offline signed cache use requires a usable persisted or fetched JWK;
  a matching persisted JWK still permits verified offline definitions.
- Preserve signed caches that cannot currently be verified when an error
  callback fails during JWK retrieval, so they can be verified later.
- Remove identity-mismatched flag caches before notifying an error callback.
- Keep flag-loading recovery when a consumer `onError` callback throws.
- Preserve signed variant caches when JWKs are temporarily unavailable,
  matching signed feature-flag offline behavior.
- Retry retained signed variant caches in the same session after JWKs become
  available, instead of retaining an empty fallback in memory.

## 1.13.0

2026-09-24

### Added
- Typed `getVariantValue<T>(featureKey, [fromJson])` with soft-null decode when a mapper is supplied.

## 1.12.0

2026-09-19

### Added
- Frontend telemetry reports aggregated feature checks and explicit usage,
  views, counters, and gauges when an application key is configured. It is
  enabled by default and can be disabled with `TogglyConfig.enableTelemetry`.
- `Toggly.flushTelemetry()` awaits a best-effort send; app backgrounding and
  disposal also trigger a bounded final send.
- Configure `metricsBaseUrl` and `telemetryFlushIntervalMs` independently of
  the definitions endpoint.

- Host-minted `instanceId` targeting and telemetry attribution, atomic token
  replacement through `setIdentity`, and explicit rotation/clearing through
  `setInstanceId`. Minted IDs take precedence over client identities.
- Client identities, including generated ephemeral identities, are sent as `u`
  when no minted ID is configured. Acceptance depends on the application's
  default-off server setting; a 202 does not confirm identity acceptance.

### Fixed
- Conditional requests reuse a revision only with its validated flags or variant
  body for the same application, environment, identity, and response mode.
  Missing or older cache metadata triggers a full fetch while retaining offline
  fallback; flags revisions cannot suppress the first variant assignment fetch.
- Identity changes seal accepted telemetry without relabeling queued or retried
  events. Definitions and revisions reject late responses from previous contexts,
  including token rotation back to an earlier value.
- Flutter Web uses credential-free fetch, native browser gzip with plain JSON
  fallback, and bounded plain keepalive sends on hidden/pagehide/disposal.
- Checks evaluated during a reentrant local/entity callback retain the original
  flags, variant, and attribution while recording the final gate outcome.

## 1.11.1

2026-08-30

### Fixed
- After WebSocket `flags-updated`, do not set the definitions revision from the
  WS etag before HTTP refresh (avoids If-None-Match matching and a stale 304).
- Pin post-notify definitions GETs with `?rev=` and omit If-None-Match until
  the HTTP response updates the cached revision.

2026-08-21

### Added
- Client-side entity-gate evaluation (eq, neq, gt, gte, lt, lte, in, contains)
  with fail-closed missing attributes, unknown operators, and empty rules.
- `Toggly.registerContext` (local mapper only; no schema PUT),
  `Toggly.isFeatureOn(key, context:)` and `Feature(..., context: entity)`.
- Mixed boolean + entity-gate definitions are stored internally; the public
  `Map<String, bool>` snapshot still flattens gates to `false` without context.

### Fixed
- Definitions parsing no longer uses `Map<String, bool>.from` on `defs`, which
  threw when the payload contained entity-gate objects.

2026-07-13

### Breaking
- Removed `TogglyConfig.verifySignatures`. Signature verification is always
  performed when `useSignedDefinitions` is enabled (including when loading
  flags/variants from a persistence backend).
- `useSignedDefinitions` now defaults to `true`. Pass
  `useSignedDefinitions: false` only when you intentionally want unsigned
  definitions.

### Added
- `TogglyConfig.jwksCacheDuration` (default 30 days, minimum 1 minute) to
  configure JWKS cache TTL.

### Changed
- `Toggly.debug()` masks `appKey` (last 6 characters) so secrets are not
  exposed in debug/diagnostics surfaces.

### Fixed
- Invalid persisted signatures fail closed: cache is cleared and
  `flagDefaults` are used instead of applying tampered flags.
- Raw `defs`/`data` extraction for signature verification is **top-level
  only**, matching the JS SDKs — nested keys cannot be used to swap verified
  bytes for unsigned outer fields.
- Empty `signature` or `kid` values are rejected during verification.

## 1.11.0

## 1.9.2

2026-07-13

### Fixed
- Signature verification now applies the Web Crypto ES256 **double SHA-256**
  digest (`SHA256(SHA256(utf8(defs|timestamp)))`), matching Toggly.Definitions,
  Go, and .NET. A single hash rejected every production signed payload and left
  apps stuck on `flagDefaults` with `Last Error: Signature verification failed`.
- Signed definitions/variants requests keep the raw response body and verify
  against the exact `defs` JSON substring the server signed (not a re-encoded
  map), matching .NET `GetRawText()` / Go raw `Defs` bytes.

## 1.9.1

2026-07-13

### Fixed
- Guaranteed first HTTP definitions fetch when live updates are enabled: WebSocket
  connectivity and `sync` messages with `unchanged: true` no longer suppress
  polling or refresh until `_lastSynced` is set. Prevents cold starts (e.g. iOS
  inactive splash) from remaining forever on seeded `flagDefaults`.
- Clearing in-memory evaluation state on identity/context change also clears
  `_lastSynced` / `_lastChecked` so a follow-up fetch is required for the new
  context.

## 1.9.0

2026-07-11

### Added
- `TogglyConfig.maxCacheKeys` opt-in LRU eviction for identity-scoped flags,
  variants, and revision cache entries (sidecar index via
  `TogglyCacheProvider.readCacheLruIndex` / `writeCacheLruIndex`).
- `LruTogglyCacheProvider` wrapper applied automatically in `Toggly.init` when
  `maxCacheKeys` is a positive integer and a `cacheProvider` is supplied.
- Shared `cache_lru` helpers matching the JS `@ops-ai/toggly-hooks-types`
  index JSON shape.

### Changed
- `TogglyCacheProvider` adds `readCacheLruIndex` / `writeCacheLruIndex` with
  no-op defaults; official cache providers override them to persist the sidecar
  index.

## 1.8.0

2026-07-07

### Changed
- Definitions revision (ETag) persistence is scoped per evaluation identity
  (user, groups, claims — same key as flags/variants) so multiple users on
  one app each retain their own `If-None-Match` value across cold starts and
  user switches.
- `setIdentity` / `setContext` clear in-memory evaluation state only; persisted
  flags, variants, and revisions for other users are kept for switch-back.
- `TogglyRevisionCacheProvider` read/write/delete methods now take an
  `identity` parameter (breaking change for custom cache backends).
- Rejected definition rollbacks are logged in debug mode only; they no longer
  invoke `TogglyConfig.onError` while the SDK keeps cached flags.

### Note
- Upgrading from pre-1.8.0 revision storage (`appKey`/`environment` only):
  official cache providers migrate legacy revision keys on first read. Custom
  backends should do the same or expect one extra full fetch per identity.

## 1.7.1

2026-07-07

### Fixed
- Anti-rollback for signed definitions now rejects only strictly **older**
  timestamps (`<`), not equal ones. Equal timestamps are the same
  definitions re-served (e.g. cold start without a persisted ETag) and are
  accepted instead of wiping flags back to `flagDefaults`.
- On a genuine rollback attempt, the SDK keeps the newer cached flags (or
  variants), re-emits them to the stream, and returns `cached` — it no longer
  calls `clearFeatureFlagsCache()` and downgrade to defaults.

## 1.7.0

2026-07-07

### Added
- `FeatureGateBuilder` widget exposes the resolved gate boolean via a `builder`
  callback for conditional UI (styling, taps) without duplicating
  `StreamBuilder` + `evaluateFeatureGateSync` boilerplate.
- `Feature.builder` named constructor as sugar over the same evaluation path.

## 1.6.0

2026-07-05

### Added
- `setContext({ identity, groups, claims })` for evaluated-signed targeting (User Claims, group rules).
- Context-aware cache keys including groups and claims.

## 1.5.1

2026-07-05

### Added
- SDK identity on definitions traffic: User-Agent on server HTTP, custom headers on browser/web HTTP, sdk + sdkVersion query params on WebSocket.

## 1.5.0

2026-07-05

### Added
- ETag-based WebSocket sync: merged definitions revision for all definition fetches (`If-None-Match`), `?rev=` on WebSocket connect, and handling for `sync`, `flags-updated`, and `signing-key-updated` messages.
- Optional `TogglyRevisionCacheProvider` for persisting definitions revision across restarts when a cache backend supports it.

### Changed
- WebSocket reconnect uses exponential backoff (5s base, 60s cap) and coalesces refresh callbacks with a 300ms debounce.
- Timer polling is suppressed while the WebSocket is reconnecting.

## 1.4.0

2026-07-03

### Added
- `TogglyConfig.onError` reports cache, signature, JWKS, and refresh failures to SDK consumers.
- `featureFlagsStream` and a synchronous feature flag snapshot make Feature widgets reactive to refreshed flag data.

### Fixed
- Preserved last-known-good cached flags during transient signature/JWKS failures so feature content does not disappear silently.
- Reported fresh signed-definition verification failures while clearing invalid fresh data.

## 1.3.0

2026-06-28

### Added
- Device-local post-filter gates (`LocalGate`, `setLocalGates`, `notifyLocalGatesChanged`, `onLocalGatesChanged`) that AND worker booleans at read time
- `TogglyConfig.localGates` for init-time registration
- `Feature` widget re-evaluates when local gates change
- Pure helpers in `local_gates.dart` (`applyLocalGate`, `buildFlagGateIndex`, etc.)

## 1.2.2

2026-06-16

### Fixed
- Targeting: pass `identity` to `/evaluated-signed` via Dio `queryParameters`
  (`u=`) so values are URL-encoded. Embedding raw identity in the request URL
  could corrupt identities containing `+`, `@`, `/`, or other reserved
  characters, so targeted users were not matched on the edge worker.

## 1.2.1

2026-06-15

### Fixed
- Packaging: `.pubignore` now excludes `build/` and other transient artifacts so
  the published archive no longer bundles the local build cache (which had
  pushed it past pub.dev's 100 MB limit).

### Changed
- Added the `repository` field pointing to
  https://github.com/ops-ai/Toggly.FeatureManagement.

## 1.2.0

2026-05-30

### Breaking
- The SDK no longer bundles `flutter_secure_storage` and is now memory-only by default. The internal `SecureStorageService`/`SecureStorageKeys` (previously exported) have been removed.
- Anonymous device identity is no longer persisted. When no `identity` is provided to `init`/`setIdentity`, an ephemeral in-memory id is used; pass a stable `identity` for consistent targeting and offline restart.

### Added
- New typed `TogglyCacheProvider` contract and `TogglyConfig.cacheProvider`. Supply an implementation to persist flags, variants, and JWKS across app restarts. The controlling app owns where data is stored.
- Companion persistence packages: `feature_flags_toggly_secure_storage`, `feature_flags_toggly_disk`, `feature_flags_toggly_sqlite`, `feature_flags_toggly_isar`.
- `TogglyFeatureFlagsCache`/`TogglyVariantsCache` cache models are now exported for provider implementations.

### Changed
- ETags are kept in memory only and are no longer persisted (first fetch after a cold start is a full, non-304 response).
- Removed secure-storage background/foreground guards that are no longer needed; memory access is always safe.

### Migration
- Apps needing offline support across restarts should add one of the `feature_flags_toggly_*` companion packages (or implement `TogglyCacheProvider`) and pass it via `TogglyConfig(cacheProvider: ...)`, along with a stable `identity`.

## 1.1.16

2026-04-08

### Maintenance
- Satisfied pub.dev publish checks: bounded runtime dependency versions, `.pubignore` for the local benchmark app (not shipped on pub.dev), top-level `benchmarks/` renamed to `benchmark/` for layout consistency, and minor analyzer cleanups in `toggly.dart`.

## 1.1.15

2025-05-15

### Reliability
- Fixed features being cached in some cases when switching identities

## 1.1.14

2025-03-28

### Reliability
- Simplified state check

## 1.1.13

2025-03-20

### Reliability
- Added more info to debug method

## 1.1.12

2025-03-19

### Reliability
- Added debug method for visibility into current state

## 1.1.11

2025-03-13

### Reliability
- Added more background state checks before any secure storage operations

### Breaking Changes
- None

## 1.1.10

2025-03-13

### Reliability
- Added background state checks before any secure storage operations

### Breaking Changes
- None

## 1.1.9

2025-03-10

### Reliability
- Added app lifecycle state monitoring to only refresh features when app is in the foreground

### Breaking Changes
- None

## 1.1.8

2025-02-19

### Reliability
- Improved offline support by properly handling cached feature flags
- Added fallback to default values when cache is invalid or missing
- Added better error handling for signature verification
- Added debug logging for troubleshooting

### Breaking Changes
- None

## 1.1.7

2025-02-15

* Fixed bug in check when identity changes.

## 1.1.6

2025-02-15

* Added logic to clear cached feature flags if identity changes.

## 1.1.5

2025-02-15

* Fixed clearing etag as well if deserialization fails or verification fails.

## 1.1.4

2025-02-14

* Clear cached feature flags if cache deserialization or verification fails.

## 1.1.3

2025-02-12

* Return cached feature flags if the API call fails

## 1.1.2

2025-02-07

* Added timestamp verification for signed definitions.
* Added certificate whitelist for signed definitions.
* Added benchmarks for API evaluation.
* Performance improvements.

## 1.1.1

2025-02-05

* Updated documentation to include key rotation information.

## 1.1.0

2025-02-05

* Added support for offline validation of signed definitions.

## 1.0.9

2025-01-25

* Added support for signed definitions.

## 1.0.8

2025-01-23

* Added support for multiple children in Feature widget.

## 1.0.5

2023-06-01

* Better dependencies support.

## 1.0.4

2023-06-01

* Better dependencies support.

## 1.0.3

2022-11-22

* Added static "dispose" method to clear timers & cancel streams.

## 1.0.2

2022-11-22

* More doc comments

## 1.0.1

2022-11-22

* Doc comments
* Fixed Lint issues
* Cleaned unused methods *.featureGateFuture and replaced with *.evaluateFeatureGate

## 1.0.0

2022-11-13

* Toggly & Feature classes
* Allow usage without Toggly service (by providing flagDefaults)
* Allow usage with Toggly service (by providing your App Key & Environment name)
* Feature Gate unit tests
* Documentation
* License
