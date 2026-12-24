## Unreleased

## 0.6.0

2026-12-02

### Changed

- Widen `@ops-ai/toggly-node-core` dependency to `^0.11.0 || ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0` so apps can resolve published 0.15.x without npm overrides while keeping 0.14.x consumers working for existing APIs.

### Added

- Request-scoped typed flag value getters on `TogglyService`: `getStringValue`, `getNumberValue`, `getJsonValue`, and `getDateTimeValue` — pure passthroughs to node-core 0.15+ (no behavior change to existing APIs). Calling these methods requires `@ops-ai/toggly-node-core` `>=0.15.0` at runtime.

## 0.5.3

2026-11-18

### Changed

- Require Node `>=22.12.0` (drop Node 18/20). Release compat matrix now runs Node 22.12.0 (floor), 24, and 26 against Nest 10 / 11 / 12 latest releases.
- Default/dev Nest host bumped to Nest 12.3.x; peer range remains `^10 || ^11 || ^12`.
- Bump rxjs/devDependencies to current stable within supported majors (`rxjs` 7.8.2, Nest 12.3.2, vitest/tsup/typescript 3/8/5 lines, `ws` 8.22.1).
- Widen `@ops-ai/toggly-node-core` dependency to `^0.11.0 || ^0.12.0 || ^0.13.0 || ^0.14.0` so apps can resolve published 0.14.x without npm overrides.

### Added

- API-contract evaluation tests through public Nest entry points (`TogglyModule` / `TogglyService`) against mocked `definitions-signed` payloads (bare array and `{ defs }` envelopes).

## 0.5.2

2026-10-16

### Changed

- Widen `@ops-ai/toggly-node-core` dependency to `^0.11.0 || ^0.12.0 || ^0.13.0` so apps can use 0.13.x (system metrics) without npm overrides [OPS-1765].

## 0.5.1

2026-10-11

### Changed

- Widen `@ops-ai/toggly-node-core` dependency to `^0.11.0 || ^0.12.0` so apps can use 0.11.x or 0.12.x without npm overrides [OPS-1756].

## 0.5.0

2026-10-04

### Added

- Re-export `createSegmentMembershipClient` from `@ops-ai/toggly-segments`.

## 0.4.1

2026-10-04

### Fixed

- Require Node 20.19.x or Node 22.12.0 or later so CommonJS applications can load NestJS 12's ESM packages.

## 0.4.0

2026-09-28

### Changed

- Peer range for `@nestjs/common` and `@nestjs/core` is now
  `^10.0.0 || ^11.0.0 || ^12.0.0` so Nest 12 hosts are supported alongside
  Nest 10 and 11 [OPS-1565].
- Release compat matrix installs Nest 10, 11, and 12 [OPS-1565].

## 0.3.0

2026-09-24

### Added

- Typed `getVariantValue<T>(…, isT?)` with soft-null decode and optional runtime type guard.
- Exported `decodeVariantValue` helper for the same soft decode policy.

### Notes

- Requires `@ops-ai/toggly-node-core` 0.11.0 or newer (typed soft-null `getVariantValue` / `decodeVariantValue`).

# Changelog

## 0.2.0 — 2026-09-23

### Added

- `TogglyService.getVariant(key, overrides?)` and `getVariantValue(key, overrides?)` assign feature variants catalog-locally (no server round trip), bound to the request-scoped evaluation context, mirroring `isFeatureOn`/`evaluateFeatureGate` [OPS-1395].
- Re-export `VariantResult` from `@ops-ai/toggly-node-core` [OPS-1395].

### Notes

- Requires `@ops-ai/toggly-node-core` 0.10.0 or newer once published; bump the dependency range in a fast-follow after that release lands.

## 0.1.0 — 2026-09-12

### Added

- NestJS 10/11 HTTP module with synchronous and asynchronous configuration.
- Request-scoped evaluation service, feature guards, decorators and parameter injection.
- Application-owned Node core initialization/shutdown, snapshots, signatures, live updates and telemetry.

### Fixed

- Require Node core 0.9.1 or newer so canonical Worker signatures are accepted before request-scoped evaluation.
- Verify canonical signature acceptance, tamper rejection and key rotation with independent public WebCrypto fixtures and installed adapter artifacts.
