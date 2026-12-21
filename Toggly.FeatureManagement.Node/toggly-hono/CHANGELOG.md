# Changelog

## 0.6.0

2026-12-20

### Added
- Use the same middleware, request context and feature gates in Hono 4 and
  Hono 5 applications. Hono 5 requires Node.js 22.12 or later.

### Changed
- The adapter now uses `@ops-ai/toggly-node-core` 0.15.x. If you also install
  the core package directly, use 0.15.x to avoid installing two versions.

## 0.5.0

2026-11-04

### Changed
- Declare Node `>=22` (Node 18 and 20 dropped as EOL), matching `@ops-ai/toggly-node-core` 0.14 (#857).


## 0.4.0

2026-09-23

### Added
- Ambient `c.get('toggly').getVariant(key)` and `getVariantValue(key)` bound to
  the middleware-attached evaluation context (identity from `x-toggly-identity`
  or custom extractors), mirroring NestJS request-scoped variants [OPS-1407].
- Re-export `VariantResult` from `@ops-ai/toggly-node-core` [OPS-1407].


## 0.3.1

2026-09-12

### Changed
- Resolve the current `@ops-ai/toggly-node-core` 0.9 line on publication and
  validate packed ESM/CommonJS consumers against the current Hono 4 host
  [OPS-1175].

## 0.3.0

2026-09-04

### Added
- Optional `getGroups` / `getClaims` config and ambient EvalContext merge:
  providers bind identity/groups/claims per request; missing `request` is
  still filled from headers via `fromHttpRequest` even when `getContext`
  is used [OPS-887].

## 0.2.0

2026-09-03

### Added
- Set `EvalContext.request` via `fromHttpRequest` (UA / Accept-Language /
  country) while keeping UA in traits for BC [OPS-874].

## 0.1.4

2026-09-02

### Changed

- Pin `@ops-ai/toggly-node-core` with `workspace:^` so publish resolves a compatible semver range instead of an exact snapshot that can strand sibling packages on two core copies.

## 0.1.3

- Normalize public npm metadata for provenance and docs links (no API change).

## 0.1.2

2026-08-28

### Fixed

- Republish so npm resolves `@ops-ai/toggly-node-core` as a concrete version.
  Prior releases shipped an unresolved `workspace:*` dependency.
