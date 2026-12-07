# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Packed-host CI now exercises Redis client 4.8.1 (latest 4.x), 5.4.1 (latest
  5.x), and 6.1.1 (latest 6.x). Declared floor remains `redis >= 4.0`.
- CI Ruby hosts bumped to 3.3.14 / 3.4.13 / 4.0.10 (declared floor remains
  Ruby `>= 3.3.0`).

## [0.2.0] - 2026-10-25

### Changed

- Require Ruby 3.3 or newer. Ruby 3.2 reached end of life on April 1, 2026.
- Require `toggly` 2.x.

## [0.1.1] - 2026-09-03

### Changed

- Raise required Ruby version to 3.2+ (matches Gemfile.lock Bundler and CI).
- Use anonymous argument forwarding in cache helpers (RuboCop for Ruby 3.2+).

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
