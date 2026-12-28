# Changelog

## 0.1.3 - 2026-11-04

### Compatibility
- Declare Python 3.15 support and add it to the cache CI matrix. Declared
  floor remains Python 3.8+ with optional `redis>=4` / `pymemcache>=4`.
  Packed-host current row validates redis-py 8.2.x.

## 0.1.2 - 2026-09-12

### Changed
- Declare Python 3.14 compatibility and validate packed Redis snapshot
  persistence with redis-py 8.1. The package-version module now matches the
  published project version.

## 0.1.1

2026-07-11

### Changed
- Compatible with `toggly` 0.2.0 signed snapshot fields (`signed_defs_json`, signature metadata).
