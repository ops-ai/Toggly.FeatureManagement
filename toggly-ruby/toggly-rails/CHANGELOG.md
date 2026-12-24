# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- CI Rails hosts bumped to latest patches: 8.0.5.2 and 8.1.4.1 (7.0.10, 7.1.6,
  and 7.2.4 remain current). Declared floor remains `railties >= 7.0`.
- CI Ruby hosts bumped to 3.3.14 / 3.4.13 / 4.0.10 (declared floor remains
  Ruby `>= 3.3.0`).
- Pin development/test `json` to `~> 2.7` so Rails 7.0 / 7.1 / 8.0 hosts keep
  working (ActiveSupport still passes `quirks_mode` removed in json 3).

## [0.5.0] - 2026-10-25

### Changed

- Require Ruby 3.3 or newer. Ruby 3.2 reached end of life on April 1, 2026.
- Require `toggly` 2.x.

## [0.4.0] - 2026-09-23

### Added

- `feature_variant(key)` / `feature_variant_value(key)` controller and view
  helpers. They use the same ambient `toggly_context` as `feature_enabled?`,
  so callers need not pass a targeting context for catalog-local variants.

## [0.3.1] - 2026-09-16

### Fixed

- Forward telemetry options (`enable_usage_tracking`, `enable_metrics`,
  flush intervals) onto core `Toggly::Config`. A live `app_key` with no
  `TOGGLY_DISABLE_TELEMETRY=1` now enables usage with the core ~60s flush.

## [0.3.0] - 2026-09-12

### Added

- Add the canonical `feature(feature_key, context: nil, negate: false)` view helper, capturing only the selected ActionView block.

### Changed

- Keep `when_feature_enabled` and `when_feature_disabled` as deprecated compatibility adapters to `feature`.

## [0.2.1] - 2026-09-03

### Changed

- Raise required Ruby version to 3.2+ (matches Gemfile.lock Bundler and CI).
- Use anonymous block forwarding in Rails testing and view helpers (RuboCop for Ruby 3.2+).

## [0.2.0] - 2026-08-21

### Added

- Pass entity context from `request.env["toggly.entity"]` or `user.toggly_entity` into `Toggly::Context` for ContextProperty filters.

## [0.1.0] - 2024-XX-XX

### Added

- Initial release of Toggly Ruby SDK
- `toggly` - Core SDK with zero dependencies
  - Client for feature flag evaluation
  - Context for user identity, groups, and traits
  - Evaluation engine with multiple rule types
  - Percentage rollouts with consistent hashing
  - User and group targeting
  - Contextual targeting with operators
  - Time window rules
  - Memory and file snapshot providers
  - Background refresh support
  - Offline mode with defaults

- `toggly-rails` - Rails integration
  - Railtie for auto-configuration
  - Controller concern with `feature_enabled?` helper
  - View helpers (`when_feature_enabled`, `feature_switch`)
  - Rack middleware for request context
  - Context builder from current_user
  - Rails.cache snapshot provider
  - Generator for initializer
  - Rake tasks (list, check, refresh, config)
  - RSpec and Minitest helpers

- `toggly-cache` - Redis caching support
  - Redis snapshot provider
  - Connection pool support
  - TTL configuration
  - Touch/extend TTL support
