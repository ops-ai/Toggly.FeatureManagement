# Changelog

## Unreleased

### Added
- HTTP definitions API contract evaluation tests: real local `/definitions/`
  payloads (bare array and `{ defs }` envelope) through public
  `TogglyClient.is_enabled` / `refresh` (Node-parity weekly-upkeep coverage).

### Compatibility
- Packed-host / telemetry notes: Python ≥3.10 resolves current grpcio
  (verified with 1.86.0). Open `protobuf>=4.25.0` continues to include
  protobuf 7.x (verified with 7.36.2).

## 1.4.1 - 2026-12-30

### Fixed
- Targeting now matches user IDs case-insensitively when a definition sets
  `IgnoreCase` to `true` or `"true"`. Omitting the setting or setting it to
  `false` preserves case-sensitive matching.

## 1.4.0 - 2026-11-28

### Added
- Catalog `value_type` field on `FeatureDefinition` (wire `valueType`:
  `"boolean" | "string" | "number" | "json" | "datetime"`) plus a flag-level
  `value` (wire `value`, falling back to `configurationValue` for catalogs
  that reuse the variant key). Legacy catalogs without `valueType` still
  attempt the decode [OPS-2106].
- Typed flag getters `get_string_value`, `get_number_value`,
  `get_json_value`, and `get_datetime_value` on `TogglyClient` and
  `AsyncTogglyClient`. Soft-null (return the optional `default`, `None` by
  default) on a missing feature, a disabled flag, a declared `value_type`
  mismatch, or a decode failure — never raise solely for shape mismatch and
  never return a wrong-typed value. `get_datetime_value` parses ISO-8601
  strings. New `toggly.feature_value_codec` module reuses the same soft-null
  shape as the OPS-1365 variant value codecs [OPS-2106].

## 1.3.4 - 2026-11-22

### Fixed
- Country and browser-language checks stay off when the request value is not
  text, instead of raising. A numeric user id does not match a saved audience
  name. Variant assignment treats a finite numeric id, including `0`, as its
  decimal text for percentile hashing and skips a null group slot; a real
  group beside that slot still matches. Booleans stay anonymous.

## 1.3.3 - 2026-11-04

### Fixed
- **Behavior:** Targeting default rollout of **100%** now enables for anonymous
  (no identity) callers, matching `toggly-eval` and
  `targeting-rollout-100-anonymous`. Partial rollouts remain fail-closed without
  identity; 0% stays off (approved by Alexandru, 2026-11-01).

### Compatibility
- Declare Python 3.15 support and exercise it in CI alongside retained 3.8–3.14
  coverage. Declared floor remains `requires-python >=3.8`.
- Document telemetry extras against current grpcio/protobuf lines: Python 3.8
  stays on `grpcio>=1.62,<1.71`, Python 3.9 on `grpcio>=1.80,<1.81`, and
  Python ≥3.10 resolves to current grpcio. Open `protobuf>=4.25.0` continues
  to include protobuf 7.x.
- Keep Python 3.8/3.9 floor CI jobs on `ubuntu-24.04` because
  `ubuntu-latest` (26.04) has no `actions/setup-python` builds for those
  versions; newer Python legs remain on `ubuntu-latest`.

## 1.3.0 - 2026-10-12

### Added

- Opt-in `system_metrics=True` collects process CpuUsage, MemoryWorkingSet
  (`resource.getrusage`), and uncaught ExceptionCount every 10s when metrics
  telemetry is enabled [OPS-1765].
## 1.3.2 - 2026-10-16

### Fixed
- `use` / `use_async` context managers treat `KeyboardInterrupt` and
  `SystemExit` as attempt-only (same as `run_use` / `run_usage_scope`),
  not as recorded failures [OPS-1758].

## 1.3.1 - 2026-10-15

### Fixed
- Usage scopes record failures only for `Exception` subclasses;
  `CancelledError`, `KeyboardInterrupt`, and `SystemExit` keep attempt-only
  semantics [OPS-1758].

## 1.3.0 - 2026-10-11

### Added
- Feature usage scope APIs (`use`, `run_use`, `use_async`) with attempt,
  `errorCount`, `durationSumMs`, and `errorDurationSumMs` on `VariantStats`
  (wire fields 5–7). Cancellation via `asyncio.CancelledError` records attempt
  only [OPS-1758].

## 1.2.0 - 2026-10-04

### Added
- `SegmentMembershipClient` for Backend-key targeting-list membership updates.

## 1.1.1 - 2026-09-28

### Fixed
- Always apply HTTP 200 definition bodies when the storage revision matches.
  Same-revision responses still count as cache hits for telemetry after the
  body is applied, so evaluated payloads that flip under one ETag update
  in-memory flags [OPS-1568].

## 1.1.0 - 2026-09-24

### Added
- Optional typed soft-bind on `get_variant_value(..., type=T)` for sync and
  async clients. Without `type`, behavior is unchanged (untyped `Any`). With
  `type`, binds via pydantic `TypeAdapter` when pydantic is importable,
  otherwise a best-effort local decode. Missing assignment or decode/bind
  failure returns `None` — never raises solely for shape mismatch [OPS-1365].

## 1.0.0 - 2026-09-23

### Breaking Changes
- Feature variants are now assigned **locally** from cached feature
  definitions instead of fetched from a separate `evaluated-variants-signed`
  endpoint. Assignment matches Microsoft.FeatureManagement 4.7.0 exactly:
  disabled features only resolve `DefaultWhenDisabled`; enabled features
  resolve via per-user allocation, then per-group allocation, then
  percentile allocation, then `DefaultWhenEnabled`.
- Removed `TogglyConfig.enable_variants`, `variant_groups`, and
  `variant_claims`. There is no longer a separate "variants mode" — variant
  assignment is always available for any feature that defines `variants` and
  an `allocation` in its definition.
- Removed the `EvaluatedVariantDef` model, the `VariantsSnapshot` cache
  entry, and the snapshot-provider `load_variants` / `save_variants` hooks.
  Custom `SnapshotProvider` implementations no longer need to implement
  those methods.

### Added
- `get_variant(feature_key, *, user_id=None, groups=None)` and
  `get_variant_value(...)` on both `TogglyClient` and `AsyncTogglyClient`,
  with an optional per-call targeting overload (falls back to
  `TogglyConfig.identity` when `user_id` is omitted).
- `VariantResult.enabled` (effective enabled state after the assigned
  variant's `StatusOverride`) and `VariantResult.assignment_reason`
  (`"User"`, `"Group"`, `"Percentile"`, `"DefaultWhenEnabled"`,
  `"DefaultWhenDisabled"`, or `"None"`).
- `Variant`, `Allocation`, `UserAllocation`, `GroupAllocation`, and
  `PercentileAllocation` models parsed from the `variants` / `allocation`
  fields on feature definitions.
- `assign_variant` / `VariantAssignment` in `toggly.variants`, validated
  against the shared cross-SDK Microsoft.FeatureManagement parity corpus
  (100% of cases pass).

### Migration
- Replace `TogglyConfig(enable_variants=True, identity=..., variant_groups=...,
  variant_claims=...)` with plain `TogglyConfig(identity=...)`, and call
  `client.get_variant(feature_key, user_id=..., groups=[...])` per request
  instead of relying on client-wide variant context.
- Feature variants must be defined on the feature itself (`variants` +
  `allocation`) rather than fetched separately; this matches how variants are
  authored in the Toggly dashboard.

## 0.7.2 - 2026-09-17

### Fixed
- Default usage/metrics gRPC host is `https://metrics.toggly.io`.

## 0.7.1 - 2026-09-12

### Changed
- Declare Python 3.14 compatibility and add packed-host validation for the
  core package and optional WebSocket and gRPC transports. Python 3.8 remains
  the declared minimum.

## 0.7.0 - 2026-09-08

### Added
- Initial application-wide variant groups and string claims, alongside identity.

### Fixed
- Snapshot startup targeting, encode the full variants query, partition cached results and validators by complete context, and discard responses from superseded identities.


## 0.6.0

2026-09-07

### Added
- Report `definitionCacheHits` / `definitionCacheMisses` on usage `SendStats`
  for definition-refresh outcomes (304, skipped poll, durable snapshot, network
  keep-last-good → hit; new revision applied → miss), matching Node/.NET.
- In-flight refresh guard so concurrent skips are not counted.
- On `SendStats` failure, restore the full usage batch (feature stats, unique
  hashes, and cache counters), merging with any in-flight records.

## 0.5.0

2026-09-06

### Added
- Batched gRPC telemetry for feature usage (`Usage.SendStats`) and business
  metrics (`Metrics.SendMetrics`), matching .NET / Go / Node payload shape
  (`variantStats` / `variantValues`, UTF-8 FNV-1a identity hashes, `ua`
  metadata — same semantics as .NET/Go/Node `UA`; lowercase for grpcio).
- Public APIs: `record_usage`, `record_view`, `measure`, `increment_counter`,
  `observe`, `flush_telemetry`; automatic check recording from `is_enabled`
  when usage tracking is enabled.
- Optional `telemetry` extra (`grpcio` + `protobuf`) so core evaluate stays
  zero-dependency; install with `pip install toggly[telemetry]`
  (`grpcio>=1.80` on Python ≥3.9; `grpcio>=1.62,<1.71` on Python 3.8).
  Generated stub floor is `1.62.0` so both install lines can import the
  native path.
- Config: `enable_metrics` (default on), `metrics_base_url`, flush intervals,
  `instance_name`, `app_version`.

## 0.4.0

2026-09-04

### Added
- Server-side filter parity with `@ops-ai/toggly-eval` / Definitions: segment filters
  (`BrowserFamily`, `BrowserLanguage`, `Country`/`CountryFamily`, `DeviceType`,
  `OS`/`OperatingSystem`), `UserClaims`, and `AlwaysOff`.
- `EvaluationContext` claims + `RequestContext` (user_agent, accept_language, country)
  and `HttpRequestMapper.from_http_headers` for CF/Vercel/CloudFront country headers.
- Microsoft.* aliases for Percentage, TimeWindow, and Targeting.
- Golden fixture tests loading `docs/filter-parity/fixtures/`.

### Changed
- Percentage / segment sticky buckets now use Definitions SHA-256
  (`featureKey\nuserId`) instead of FNV-1a (cohort shift for identified rollouts).

## 0.3.0

2026-08-21

### Added
- ContextProperty entity filters (`context_kind` / `context_requirement_type`) with operators eq, neq, gt, gte, lt, lte, in, contains. Fail closed. User filters AND entity filters; percentage stays user-only.
- `TogglyEntityContext`, `register_context`, and optional startup PUT `sdk/{appKey}/contexts` (`register_contexts_on_startup`, default True).

## 0.2.1

2026-07-12

### Fixed
- Ruff lint: import sorting, unused import, nested `with` in `FileSnapshotProvider.clear_jwks`.

## 0.2.0

2026-07-11

### Added
- Real ES256 signed-definitions verification (double SHA-256 + ECDSA P-256, IEEE P1363 or DER).
- `signed_defs_json` on `DefinitionsSnapshot` for cache re-verification from raw bytes.
- `on_error` config callback and last-known-good behavior on transient failures.
- WebSocket `signing-key-updated` clears JWKS and forces refresh.
- `clear_jwks()` on snapshot providers; `clear_cache()` clears definitions + JWKS.

### Fixed
- `use_signed_definitions` previously fetched the signed endpoint without verifying signatures.
