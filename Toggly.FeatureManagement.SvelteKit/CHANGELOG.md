# Changelog

## 0.5.5 — 2026-12-07

### Changed

- Widen `@ops-ai/toggly-node-core` dependency to `^0.11.0 || ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0` so apps can resolve published 0.14.x / 0.15.x without npm overrides.
- Bump packed host fixtures: SvelteKit 3 host `@sveltejs/kit` `3.4.0` → `3.5.0`; both hosts `svelte` `5.59.1` → `5.60.2` (Kit 2 host remains at latest `2.70.4`).

## 0.5.4 — 2026-10-23

### Fixed

- Always debounce a signed refresh on `flags-updated` / `update` WebSocket messages, even when the announced revision matches the cached one, so evaluated-signed snapshots pick up body changes (e.g. targeting filters cleared) without waiting for a revision bump [OPS-2012].

## 0.5.3 — 2026-10-19

### Fixed

- Restore browser `pagehide` / hidden keepalive telemetry when `storage` is configured by replaying the last verified envelope write synchronously, then flushing keepalive telemetry in the same handler (no `pagehide` timers) [OPS-1932].

### Changed

- Widen `@sveltejs/kit` peer dependency to `^2.0.0 || ^3.0.0` for SvelteKit 3 consumers [OPS-1932].
- Prove SvelteKit 3.1.0 compatibility via an additional packed host fixture in CI [OPS-1932].

## 0.5.2 — 2026-10-16

### Changed

- Widen `@ops-ai/toggly-node-core` dependency to `^0.11.0 || ^0.12.0 || ^0.13.0` so apps can use 0.13.x (system metrics) without npm overrides [OPS-1765].

## 0.5.1 — 2026-10-11

### Fixed

- After restoring verified signed envelopes from persistence, always attempt the network refresh so cold offline browsers still observe denied transport while serving cached flags [OPS-1756].
- ~~Skip browser lifecycle telemetry flushes when `storage` is configured~~ superseded in 0.5.3 by deferred exit flushes [OPS-1932]; originally addressed live-acceptance cold signed persistence [OPS-1756].

### Changed

- Widen `@ops-ai/toggly-node-core` dependency to `^0.11.0 || ^0.12.0` so apps can use 0.11.x or 0.12.x without npm overrides [OPS-1756].
- Drop `createSegmentMembershipClient` re-export from `./server` (requires unpublished node-core 0.12 APIs); import it from `@ops-ai/toggly-node-core` when on 0.12+ [OPS-1756].

## 0.5.0 — 2026-10-04

### Added

- `./server` re-exports `createSegmentMembershipClient` from `@ops-ai/toggly-node-core`.

## 0.4.2 — 2026-09-27

### Fixed

- Keep browser telemetry and refresh startup checks safe during server-side rendering.

## 0.4.1 — 2026-09-27

### Fixed

- Keep host-minted instance targeting isolated from legacy browser evaluation parameters during signed refreshes.

## 0.4.0 — 2026-09-24

### Added

- Typed `getVariantValue<T>(…, isT?)` with soft-null decode and optional runtime type guard.
- Exported `decodeVariantValue` helper for the same soft decode policy.

## 0.3.0 — 2026-09-22

### Added

- Opt-in `enableVariants` on both browser (`createToggly`) and server (`ServerOptions.frontend`) configuration. When set, the SDK fetches `/evaluated-variants-signed` instead of `/evaluated-signed` for the frontend snapshot, carrying `{ enabled, variant?, configurationValue? }` per exposed key.
- `getVariant(key)` and `getVariantValue(key)` on the browser store: return the assigned variant name/configuration only when variants are enabled, the flag is effectively on (after local gates) and a variant name was assigned; otherwise `null`.
- `TogglySnapshot.variants` carries the raw exposed variant entries alongside the existing boolean `definitions` (still derived from `enabled === true`), so `isEnabled` / `gate` / `Feature.svelte` keep working unchanged.

## 0.2.0 — 2026-09-18

### Fixed

- Retire requests, sockets and polling created during a callback that disposes the browser store or replaces its route context.

### Added

- Accept an optional host-minted instance token through the explicit public server snapshot projection and browser context; otherwise use identity attribution. Context updates preserve queued attribution and clear omitted tokens.
- Capture direct and composite gate definitions, local callbacks and attribution before reentrant evaluation. Minted definitions requests suppress client targeting, and signed caches remain isolated by the complete context URL.
- Aggregate browser telemetry for effective feature checks, explicit usage/views, counters and gauges, with opt-out and configurable collector/flush interval.
- Keep one layout-owned telemetry queue across navigation and refresh reconnects, with bounded lifecycle flushing and terminal cleanup. SSR and keyless stores remain silent.

## 0.1.0 — 2026-09-12

### Changed

- Remove the provisional Feature fallback slot. Render disabled content in a separate Feature with the same gate options and `negate: true`; SSR and browser rendering still use the current snapshot immediately.

### Added

- Keep failed key-retirement persistence disabled across navigation and reconnects in the same layout.
- SvelteKit Node hook with one copied evaluation context per request and server load/action guards using Node core.
- Explicitly allowlisted signed frontend hydration that preserves entity gates and never serializes backend configuration.
- Layout-owned Svelte store, declarative Feature component, all/any/negate/defaults, local gates, navigation replacement and disposal.
- Layout-owned refresh and WebSocket lifecycle around shared signed transport, with unconditional invalidations, verified conditional polling, key rotation, cancellation and in-memory recovery.
- Isolate throwing or rejecting error observers so server defaults, browser recovery and cleanup remain reliable.
- Validate the complete signed evaluated map before serialization or revision adoption; malformed entity rules retain server defaults or the browser's last verified state.

### Fixed

- Restore verified signed frontend definitions after offline restart with optional scoped envelope/public-key storage and current trust/freshness/schema checks.
- Preserve authoritative SSR/live state above older persistent records, retain observed key trust across layout navigation, and isolate retired in-flight key responses.
- Include only the verified selected public key and timestamp in server hydration metadata; current browser key pins still constrain signed seeds.
