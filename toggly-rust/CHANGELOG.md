# Changelog

## 0.13.1

2026-12-30

### Fixed
- Targeting now matches user IDs case-insensitively when a definition sets
  `IgnoreCase` to `true` or `"true"`. Omitting the setting or setting it to
  `false` preserves case-sensitive matching. Unicode IDs such as `K` now match
  `k` in either direction when case is ignored.

## 0.13.0

2026-11-28

### Added
- Catalog `valueType` field on `FeatureDefinition` (new
  `definitions::FeatureValueType`: `Boolean | String | Number | Json |
  Datetime`), plus a flag-level `value` (wire `value`, falling back to
  `configuration_value`/`configurationValue` for catalogs that reuse the
  variant key); `FeatureDefinition::resolved_value()` reads either. Legacy
  catalogs without `valueType` still attempt the typed decode [OPS-2106].
- Typed flag getters `get_string_value`, `get_number_value`,
  `get_json_value`, and `get_datetime_value` on `TogglyClient`. Soft-null
  (`None`) on a missing feature, a disabled flag, a declared `valueType`
  mismatch, or a decode failure — never panic solely for shape mismatch and
  never return a wrong-typed value. `get_datetime_value` parses ISO-8601
  into `chrono::DateTime<FixedOffset>`. New `toggly::feature_value` module
  reuses the same soft-null shape as `get_variant_value_as` (OPS-1365)
  [OPS-2106].

## 0.11.1

2026-10-23

### Fixed
- Clear the per-identity evaluation cache whenever the definitions provider applies a new revision (WebSocket / background refresh), so flags that go from targeted filters to empty filters re-evaluate OFF instead of serving a stale ON [OPS-2012].
- Bump a shared definitions generation counter on apply and include it in evaluation cache keys so in-flight `is_enabled` calls cannot repopulate the cache after a refresh.

## 0.11.0

2026-10-12

### Added
- Opt-in `system_metrics` on `TogglyConfig` samples `CpuUsage`,
  `MemoryWorkingSet`, and `ExceptionCount` (panic hook chains the previous
  hook) every 10s when business metrics are enabled [OPS-1765].
2026-10-11

### Added
- Feature usage scopes: `TogglyClient::use_feature`, `FeatureUsageScope::fail`, and
  `VariantStats` wire fields `errorCount`, `durationSumMs`, and `errorDurationSumMs`
  [OPS-1758].

### Fixed
- `use_feature` no longer holds the usage-batcher mutex across the user closure
  (nested telemetry deadlocks), and panics inside the scope record as failures
  [OPS-1758].

## 0.10.0

2026-10-04

### Added
- `SegmentMembershipClient` for Backend-key targeting-list membership updates.

## 0.9.1

2026-09-28

### Fixed
- Always apply HTTP 200 definition bodies when the storage revision matches.
  Same-revision responses still count as cache hits for telemetry after the
  body is applied [OPS-1568].

## 0.9.0

### Added
- `TogglyClient::get_variant_value_as<T: DeserializeOwned>` soft-decodes the
  assigned variant configuration. Returns `Ok(None)` on missing assignment or
  serde decode failure — never a wrong-typed value. Untyped
  `get_variant_value` is unchanged [OPS-1365].

## 0.12.0

### Breaking

- **`reqwest` 0.12 → 0.13.** `Error::Http(reqwest::Error)` and
  `From<reqwest::Error>` expose `reqwest` types in the public API, so this is
  a semver-major bump for `toggly` (and workspace adapters sharing
  `0.12.0`). The public Cargo feature name `rustls-tls` is unchanged; it now
  enables reqwest's renamed `rustls` feature.
- **`toggly-axum` now targets axum 0.8** (was 0.7). Middleware / extractor
  public API is unchanged aside from the axum major. The temporary
  `toggly-axum08` crate is retired from the workspace (migrate imports from
  `toggly_axum08` → `toggly_axum`).
- **`actix-web` floor raised to `>=4.7, <5`** (`GuardContext::app_data` is
  required by `FeatureGuard`). CI proves 4.7.0 and latest 4.18.1.

### Changed

- Dependency maintenance:
  - `dashmap` 5.5 → 6
  - `tonic` 0.12 → 0.14 with `prost`/`prost-types` 0.13 → 0.14, plus
    `tonic-prost` / `tonic-prost-build` (tonic 0.14 prost split); TLS features
    now `tls-ring` + `tls-native-roots`
  - workspace `tower` 0.4 → 0.5
  - `tokio-tungstenite` 0.24 → 0.30
  - `toggly-axum` dev-dep `axum-test` 14 → 17.3 (axum 0.8 line)
- MSRV raised to **Rust 1.89** so the workspace resolves current
  `actix-server` releases (`2.10+` requires rustc 1.89).

### Fixed

- Live-update `wss://` connects name an explicit `aws-lc-rs` rustls
  `ClientConfig` instead of `tokio_tungstenite::connect_async`'s default
  builder. With `telemetry` enabled, both `ring` (tonic `tls-ring`) and
  `aws-lc-rs` (reqwest) are linked; the default builder panics without a
  process-level provider. Libraries must not call
  `CryptoProvider::install_default()` (would override the host app).
- Commit the workspace `Cargo.lock` so SonarCloud security analysis sees pinned
  dependency versions (clears `text:S8570` on member `Cargo.toml` files).
- Align Rust Sonar scans with Java/JS: suppress `rust:S4790` only on
  `jwks.rs` where SHA-1 is required for ES256 JWK `kid` validation
  (`hex(sha1(x||y)) + "ES256"`), so `new_security_rating` can pass without
  changing the wire protocol.

## 0.8.0

### Added
- Ambient / config identity for catalog-local variants: `TogglyConfig::identity`,
  `TogglyClientBuilder::identity`, `TogglyClient::set_identity` /
  `identity` / `clear_identity`. When `EvalContext` has no identity,
  `get_variant` / `get_variant_value` fill from the client default so
  `get_variant(key, EvalContext::default())` works after config or
  `set_identity` [OPS-1407].
- HTTP adapters: request-scoped `Feature` continues to extract identity from
  headers into `EvalContext`; call
  `client.get_variant(key, feature.context().clone())` (Actix: pair with
  `TogglyData`, which derefs to the client) so empty ambient identity falls
  through to config / `set_identity` [OPS-1407].

## 0.7.0

### Added
- Catalog-local feature variants: `TogglyClient::get_variant` /
  `get_variant_value`, `toggly::definitions::{Variant, Allocation,
  UserAllocation, GroupAllocation, PercentileAllocation, StatusOverride}`,
  and `toggly::eval::{assign_variant, AssignmentReason, VariantAssignment}`.
  Assignment (user → group → percentile → `DefaultWhenEnabled` /
  `DefaultWhenDisabled`, percentile SHA-256 hash, `StatusOverride` applied to
  the effective enabled state) matches `Microsoft.FeatureManagement` 4.7.0
  (`IVariantFeatureManager`) bit-for-bit; verified against the shared
  `variant-allocator-corpus` gold corpus (18/18 cases). No dual-rail network
  call — variants are parsed from the same definitions catalog that already
  drives `is_enabled` [OPS-1395].
- `TogglyConfig::variant_ignore_case` /
  `TogglyClientBuilder::variant_ignore_case` for case-insensitive user/group
  targeting, mirroring `TargetingEvaluationOptions.IgnoreCase` (default
  `false`) [OPS-1395].

## 0.6.3

2026-09-17

### Fixed
- Default usage/metrics gRPC host is `https://metrics.toggly.io/`.

## 0.6.2

2026-09-17

### Changed
- `reqwest` bumped from 0.11 to 0.12 and `tokio-tungstenite` from 0.21 to
  0.24, moving both off `rustls` 0.21/0.22 and their vulnerable
  `rustls-webpki` 0.101.7 / 0.102.8 (RUSTSEC-2026-0049, -0098, -0099,
  -0104) onto `rustls-webpki` 0.103.15. `cargo-audit` 0.22.2 (which, unlike
  0.21.2, can parse the current advisory DB) now flags these correctly;
  `reqwest::Client` and `tokio_tungstenite::connect_async` usage in the
  definitions provider is unchanged (no public API impact).
- `.cargo/audit.toml` now documents one remaining, deliberately-ignored
  advisory (`RUSTSEC-2026-0258` for `h2` 0.3.27). That `h2` line is
  unrelated to `reqwest`/`tokio-tungstenite` — it comes from
  `actix-http`/`rocket_http`'s `hyper` 0.14 dependency in `toggly-actix` /
  `toggly-rocket`, and no patched `h2` 0.3.x release exists upstream
  [OPS-1258].

## 0.6.1

2026-09-16

### Changed
- `toggly-actix` now accepts Actix-web 4.15. The supported range is
  `actix-web >=4.4, <4.16` (0.6.0 stopped at `<4.13`).

## 0.6.0

2026-09-08

### Added
- Definition-refresh cache hits and misses (`definitionCacheHits` /
  `definitionCacheMisses`) on `Usage.SendStats` [OPS-991].
- In-flight refresh guard; concurrent skip does not count. Scheduled poll
  skip (live WS) counts as a hit; WebSocket-forced refresh is not suppressed
  by poll skip and counts a miss when a new revision applies.
- Shared `definition_cache` helpers for ETag / Last-Modified / signed
  timestamp classification.

### Changed
- Usage batcher restores the full batch (feature stats, hashes, cache
  counters) on `SendStats` failure, merging with in-flight records.
- Cache-only usage batches still flush when only cache counters are pending.
- Equal signed timestamp / ETag / Last-Modified on refresh counts as a hit
  (`<=`, not only older).
- Error-path hits require a previously loaded revision (empty `{}` still
  counts as loaded).
- Workspace package version bumped to 0.6.0; path dependency pins updated.
- User-Agent is `toggly-rust/0.6.0`.

## 0.5.0

2026-09-06

### Added
- Optional Cargo feature `telemetry` (tonic/prost) for batched
  `Usage.SendStats` and `Metrics.SendMetrics` gRPC export to Toggly.
- In-process usage/metrics batchers with ~1 minute flush, flush on
  `close` / `flush_telemetry`, multi-variant `variantStats` /
  `variantValues`, FNV-1a UTF-8 signed int32 identity hashes, and `UA`
  metadata (`toggly-rust/{version}`).
- Config opt-in: `enable_usage_tracking`, `enable_metrics`,
  `metrics_base_url`, flush intervals; auto `record_check` from
  `is_enabled` when usage tracking is on.
- Soft-fail send errors (eval unaffected); restore unique maps/counters
  into batchers after a failed send.

### Changed
- Workspace package version bumped to 0.5.0; path dependency pins updated.
- Existing Cargo feature `metrics` remains local Prometheus only — distinct
  from Toggly gRPC telemetry.
- Without the `telemetry` feature, usage/metrics tracking defaults off and
  recording is a no-op (no unbounded identity buffering). Enable
  `toggly/telemetry` (or inject senders in tests) to record and export.
- `tonic-build` is an optional build-dependency gated by `telemetry`, so
  feature-off builds do not pull prost/tonic build tooling.

## 0.4.0

2026-09-04

### Added
- EvalContext fields `claims` and `request` (`userAgent` / `user_agent`,
  `acceptLanguage` / `accept_language`, `country`) plus `RequestContext` and
  `HttpRequestMapper` (headers → request; country order `cf-ipcountry` →
  `x-vercel-ip-country` → `cloudfront-viewer-country`).
- Segment filters: `BrowserFamily`, `BrowserLanguage`, `Country` /
  `CountryFamily`, `DeviceType`, `OS` / `OperatingSystem` with indexed params
  and Percentage fail-closed gating.
- `UserClaims` filter (`Claim` + `Value`).
- `Microsoft.Percentage`, `Microsoft.TimeWindow`, and `Microsoft.Targeting`
  aliases; golden fixtures under `docs/filter-parity/fixtures/`.

### Changed
- Sticky percentage hashing now uses Definitions / toggly-eval SHA-256
  (`featureKey + "\n" + userId`, little-endian uint32 / `0xFFFFFFFF * 100`)
  instead of identity+feature big-endian digest. Existing sticky cohorts shift
  when upgrading from 0.3.x.
- Percentage missing or `≤0` fails closed; anonymous Percentage fails closed
  (aligned with filter-parity contract).
- Targeting accepts Definitions `Audience.Users:` / `Audience.Groups:` indexed
  params and related default rollout keys.
- Unknown filter names fail closed.
- Workspace package version bumped to 0.4.0; path dependency pins updated.

## 0.3.1

2026-08-28

### Changed
- Public crates.io metadata: author `Toggly <support@toggly.io>`, repository URL to `ops-ai/Toggly.FeatureManagement`.
- Release workflow uses crates.io Trusted Publishing (OIDC) via `rust-lang/crates-io-auth-action`, with `CARGO_REGISTRY_TOKEN` fallback until Trusted Publishers are configured on each crate.

## 0.3.0

2026-08-21

### Added
- ContextProperty entity filters (`context_kind` / `context_requirement_type`) with operators eq, neq, gt, gte, lt, lte, in, contains. Fail closed. User filters AND entity filters; percentage stays user-only.
- `TogglyEntityContext`, schema registration, and optional startup PUT `sdk/{appKey}/contexts` (`disable_entity_context_registration` to opt out).

## 0.2.0

2026-07-11

### Added
- ES256 signed definitions verification using exact raw `defs` JSON bytes + timestamp (double SHA-256), matching Go `crypto/verify.go`.
- In-memory JWKS cache with refresh on `signing-key-updated` WebSocket messages.
- `clear_cache()` now clears evaluation cache, in-memory definitions, ETag/revision, and JWKS.
- `on_error` callback, `last_error()`, and last-known-good preservation on refresh/verify failure.
- Persist and use ETag / `X-Definitions-Revision` for conditional fetches and WebSocket `?rev=`.

### Changed
- Workspace package version bumped to 0.2.0.
