# Changelog

## 0.8.0 — 2026-11-28

### Added
- Catalog `"valueType"` field on feature definition maps (`"boolean" |
  "string" | "number" | "json" | "datetime"`), plus a flag-level `"value"`.
  Legacy catalogs without `"valueType"` still attempt the decode [OPS-2106].
- Typed flag getters `Toggly.get_string_value/3`, `get_number_value/3`,
  `get_json_value/3`, and `get_datetime_value/3`. Soft-null (`nil`) on a
  missing feature, a disabled flag, a declared `"valueType"` mismatch, or a
  decode failure — never raise solely for shape mismatch and never return a
  wrong-typed value. `get_datetime_value/3` parses ISO-8601 into `DateTime`.
  New `Toggly.FeatureValueCodec` module reuses the same soft-null shape as
  the OPS-1365-era variant value decoding in `get_variant_value/4`
  [OPS-2106].

## 0.7.3 — 2026-11-22

### Fixed
- Variant assignment no longer turns the flag off when the user id is a number
  or a group list contains `nil`. A finite numeric id is hashed as its decimal
  text, including `0`. A boolean is anonymous, not `"true"` or `"false"`.
  A nil group slot does not match, and a real group beside it still does.

## 0.7.2 — 2026-11-18

### Changed
- Republish with Elixir requirement `~> 1.18` (OTP 27+) so Hex consumers pick up
  the floor widened on develop in #913. Hex cannot overwrite 0.7.1, which still
  declares `~> 1.20`. No public API or flag-evaluation behavior changes.

## 0.7.1

2026-10-15

### Fixed
- `with_usage` catches `:exit` and `:throw` so process exits and throws record
  error duration instead of leaving a dangling attempt [OPS-1758].

## 0.7.0

2026-10-12

### Added
- `Toggly.metric/5` now batches measurements, counters, and observations and
  uploads them on flush via `POST api/metrics` (same JSON shape as Next/Nuxt).
  Set `metrics: false` to keep only the `[:toggly, :metric, kind]` Telemetry
  event. Failed metrics uploads retain the batch independently of usage uploads
  [OPS-1765].
- Opt-in `system_metrics: true` (default `false`, requires `metrics: true`) samples
  `CpuUsage`, `GCHeapSize`, `ProcessCount`, `ExceptionCount`, and Linux
  `MemoryWorkingSet` every 10s into the metrics batch. Override with
  `:system_metrics_sampler` for tests.

## 0.7.0

2026-10-11

### Added
- Feature usage scopes via `Toggly.with_usage/4`, `Toggly.use/4`, and flush fields
  `errorCount`, `durationSumMs`, and `errorDurationSumMs` on variant stats [OPS-1758].

## 0.6.0

2026-10-04

### Added
- `Toggly.Segments` for Backend-key targeting-list membership updates.

## 0.5.0

### Added
- Soft-typed `get_variant_value/4` via `as: Module` (struct or `new/1`) or
  `as: &decoder/1`. Missing assignment or decode failure returns `nil` —
  never raises solely for shape mismatch. Untyped calls unchanged [OPS-1365].
- `Toggly.Phoenix.Plug.get_variant_value/3` forwards `as:` to the core API.

## 0.4.0

### Added
- Client-held targeting identity: `:identity` start option, `Toggly.set_identity/2`,
  and `Toggly.identity/1`. When `get_variant/4` / `get_variant_value/4` receive
  an empty context identity, the client default is merged so
  `get_variant(client, key)` works after config or `set_identity` [OPS-1407].

### Fixed
- `get_variant/4` treats a `nil` context like `%{}` when merging client identity.
- `set_identity/2` ignores maps/lists/other non-stringable values instead of
  crashing the client GenServer via `String.Chars`.

## 0.3.0

### Added
- Catalog-local feature variants: `Toggly.get_variant/4` /
  `Toggly.get_variant_value/4` and `Toggly.Variant` /
  `Toggly.Variant.Assignment`. Assignment (user → group → percentile →
  `DefaultWhenEnabled` / `DefaultWhenDisabled`, percentile SHA-256 hash,
  `statusOverride` applied to the effective enabled state) matches
  `Microsoft.FeatureManagement` 4.7.0 (`IVariantFeatureManager`) bit-for-bit;
  verified against the shared `variant-allocator-corpus` gold corpus (18/18
  cases). No dual-rail network call — variants are read from the same
  definitions catalog map that already drives `enabled?/4` [OPS-1395].
- `:ignore_case` option on `get_variant/4` for case-insensitive user/group
  targeting, mirroring `TargetingEvaluationOptions.IgnoreCase` (default
  `false`) [OPS-1395].
- `Toggly.record_usage/4` and `Toggly.record_view/4` accept an optional
  variant name to attribute usage/view counters to that variant instead of
  the `enabled`/`disabled` label [OPS-1395].

## 0.2.1 — 2026-09-17

### Fixed
- Default `usage_base_url` for `POST /api/usage/stats` is `https://metrics.toggly.io`.

## 0.2.0 — 2026-09-16

### Added
- Report definition-refresh cache hits and misses (`definitionCacheHits` /
  `definitionCacheMisses`) on `POST /api/usage/stats`. Counts one outcome per
  refresh attempt, including 304, same-revision 200, snapshot restore, and
  last-good network errors. Cache counters alone still flush.

### Fixed
- Send `User-Agent: toggly-elixir/{mix version}` on definition and usage
  requests instead of a stale `0.1.0` literal.

## 0.1.1 — 2026-09-14

### Fixed
- Accept optional filter parameters serialized as `null`, normalizing them to an
  empty map only after signature verification. Preserve original signed bytes
  for cold offline restoration, and keep malformed arrays/scalars rejected
  without replacing accepted definitions or persisted snapshots [OPS-1224].

## 0.1.0 — 2026-09-12

### Added
- Initial supervised Elixir feature evaluation and Phoenix/LiveView integration family.
- Optional validated `max_signature_age_seconds` rejects stale signed remote definitions and trusted snapshots while preserving active last-known-good state and ETags.

### Fixed
- Restore verified signed definitions before network access on a fresh client, retaining accepted public JWKS in a bounded, versioned application/environment/endpoint-scoped file. Configured keys, pins, expiry and age restrictions remain authoritative; corrupt snapshots fall back safely.
