# frozen_string_literal: true

require_relative "client/cache_telemetry"
require_relative "client/snapshot_support"

module Toggly
  # Main client for interacting with Toggly feature flags.
  #
  # @example Basic usage
  #   client = Toggly::Client.new(
  #     app_key: "your-app-key",
  #     environment: "Production"
  #   )
  #
  #   if client.enabled?("my-feature")
  #     # Feature is enabled
  #   end
  #
  # @example With configuration object
  #   config = Toggly::Config.new(
  #     app_key: "your-app-key",
  #     environment: "Production",
  #     refresh_interval: 60
  #   )
  #   client = Toggly::Client.new(config)
  class Client
    UNHANDLED_VARIANT_VALUE = Object.new.freeze

    include CacheTelemetry
    include SnapshotSupport

    # @return [Config] Client configuration
    attr_reader :config

    # @return [Hash<String, FeatureDefinition>] Current definitions
    attr_reader :definitions

    # @return [Boolean] Whether the client is ready
    attr_reader :ready

    # Create a new client
    #
    # @param config_or_options [Config, Hash] Configuration object or options hash
    def initialize(config_or_options = {})
      @config = config_or_options.is_a?(Config) ? config_or_options : Config.new(**config_or_options)
      @config.validate!

      @definitions = {}
      # True once a revision (including empty) or durable snapshot was applied.
      @definitions_loaded = false
      @mutex = Mutex.new
      @identity = normalize_client_identity(@config.identity)
      @ready = false
      @closed = false

      @engine = EvaluationEngine.new(logger: @config.logger)
      @provider = DefinitionsProvider.new(
        config: @config,
        logger: @config.logger,
        on_definitions_updated: -> { refresh(force: true, from_websocket: true) }
      )

      @refresh_thread = nil
      @refresh_in_flight = false
      @pending_ws_refresh = false
      @telemetry = nil

      # Start telemetry before the first refresh so cache outcomes can be recorded.
      start_telemetry
      initialize_definitions
      Toggly.register_entity_contexts_at_startup(@config) unless @config.disable_entity_context_registration
      start_background_refresh unless @config.disable_background_refresh
    end

    # Check if a feature is enabled
    #
    # @param feature_key [String, Symbol] The feature key
    # @param context [Context, nil] Optional evaluation context
    # @param default [Boolean] Default value if feature not found
    # @return [Boolean]
    def enabled?(feature_key, context: nil, default: nil)
      key = feature_key.to_s

      definition = @mutex.synchronize { @definitions[key] }

      # `enabled?` stays filter-based only (definitions/definitions-signed).
      # It never reflects a variant's StatusOverride — see `get_variant`
      # (`VariantResult#enabled`) for MF-identical effective-enabled semantics.
      result = if definition.nil?
                 if !default.nil?
                   default
                 elsif @config.defaults.key?(key)
                   @config.defaults[key]
                 elsif development?
                   @config.enable_undefined_in_dev
                 else
                   false
                 end
               else
                 @engine.evaluate(definition, context)
               end

      record_check(key, result, context)
      result
    end

    # Check if a feature is disabled
    #
    # @param feature_key [String, Symbol] The feature key
    # @param context [Context, nil] Optional evaluation context
    # @param default [Boolean] Default value if feature not found
    # @return [Boolean]
    def disabled?(feature_key, context: nil, default: nil)
      !enabled?(feature_key, context: context, default: default.nil? ? nil : !default)
    end

    # Get the assigned variant for a feature, computed locally from the
    # feature's catalog `variants` / `allocation` (MF-parity, bit-for-bit
    # with `Microsoft.FeatureManagement`'s `IVariantFeatureManager`). Returns
    # nil when the feature is unknown, has no variants configured, or no
    # variant resolves for this context (see {VariantAllocator}).
    #
    # There is no network round-trip here — this superseded the
    # `enable_variants` / `evaluated-variants-signed` dual-rail removed in
    # 1.0 (see CHANGELOG).
    #
    # Targeting identity resolution (first non-empty wins):
    # 1. per-call `context.identity`
    # 2. {#identity} from Config / {#set_identity}
    # 3. empty (MF anonymous)
    #
    # Groups come only from the per-call context (never Config). Prefer
    # Rails `feature_variant` / ambient `toggly_context`, or
    # `set_identity` / `Config#identity` for non-HTTP hosts — not a
    # hand-built identity on every call.
    #
    # NOTE: this is the actual A/B assignment. It is unrelated to the
    # `variant:` telemetry label on `record_usage` / `record_view`, which is
    # a free-form usage tag (defaults to "enabled"/"disabled").
    #
    # @param feature_key [String, Symbol] The feature key
    # @param context [Context, nil] Optional targeting context (userId + groups)
    # @return [VariantResult, nil]
    def get_variant(feature_key, context: nil)
      key = feature_key.to_s
      definition = @mutex.synchronize { @definitions[key] }
      return nil if definition.nil?

      enabled = @engine.evaluate(definition, context)
      assignment = VariantAllocator.assign(
        definition,
        enabled: enabled,
        identity: variant_user_id(context),
        groups: context&.groups || []
      )
      return nil if assignment.variant_name.nil?

      VariantResult.new(
        name: assignment.variant_name,
        configuration_value: assignment.configuration_value,
        enabled: assignment.enabled,
        reason: assignment.reason
      )
    end

    # Get the configuration value for the assigned variant, if any.
    #
    # @param feature_key [String, Symbol] The feature key
    # @param context [Context, nil] Optional targeting context (userId + groups)
    # @return [Object, nil]
    def get_variant_value(feature_key, context: nil, as: nil, &block)
      value = get_variant(feature_key, context: context)&.configuration_value
      return value if as.nil? && !block

      return nil if value.nil?

      decode_variant_configuration(value, as, &block)
    end

    # ========== Typed Flag Value Getters (OPS-2102) ==========
    #
    # Soft-decode a flag's own catalog value (FeatureDefinition#value) by its
    # declared FeatureDefinition#value_type, distinct from the variant
    # configuration getters above (#get_variant / #get_variant_value).
    # Soft-null (+nil+) on an unknown feature, a disabled flag, a
    # declared-type mismatch, or a decode failure — never raise solely for
    # shape mismatch and never return a wrong-typed value.

    # Returns the flag's value as a +String+.
    #
    # Soft-nulls (+nil+) on a missing feature, a disabled flag, a declared
    # +value_type+ mismatch, or a non-string value.
    #
    # @param feature_key [String, Symbol] The feature key
    # @param context [Context, nil] Optional evaluation context
    # @return [String, nil]
    def get_string_value(feature_key, context: nil)
      raw, declared = resolved_value_source(feature_key, context)
      return nil if declared.equal?(UNHANDLED_VARIANT_VALUE)

      FeatureValueCodec.decode_string_value(raw, declared)
    end

    # Returns the flag's value as a finite +Float+.
    #
    # Soft-nulls (+nil+) on a missing feature, a disabled flag, a declared
    # +value_type+ mismatch, or a non-numeric value.
    #
    # @param feature_key [String, Symbol] The feature key
    # @param context [Context, nil] Optional evaluation context
    # @return [Float, nil]
    def get_number_value(feature_key, context: nil)
      raw, declared = resolved_value_source(feature_key, context)
      return nil if declared.equal?(UNHANDLED_VARIANT_VALUE)

      FeatureValueCodec.decode_number_value(raw, declared)
    end

    # Returns the flag's value as a parsed JSON object/array.
    #
    # Soft-nulls (+nil+) on a missing feature, a disabled flag, a declared
    # +value_type+ mismatch, or an undecodable value.
    #
    # @param feature_key [String, Symbol] The feature key
    # @param context [Context, nil] Optional evaluation context
    # @return [Hash, Array, nil]
    def get_json_value(feature_key, context: nil)
      raw, declared = resolved_value_source(feature_key, context)
      return nil if declared.equal?(UNHANDLED_VARIANT_VALUE)

      FeatureValueCodec.decode_json_value(raw, declared)
    end

    # Returns the flag's value as a +Time+ parsed from an ISO-8601 string.
    #
    # Soft-nulls (+nil+) on a missing feature, a disabled flag, a declared
    # +value_type+ mismatch, or an unparsable value.
    #
    # @param feature_key [String, Symbol] The feature key
    # @param context [Context, nil] Optional evaluation context
    # @return [Time, nil]
    def get_datetime_value(feature_key, context: nil)
      raw, declared = resolved_value_source(feature_key, context)
      return nil if declared.equal?(UNHANDLED_VARIANT_VALUE)

      FeatureValueCodec.decode_datetime_value(raw, declared)
    end

    # Default targeting userId used by {#get_variant} / {#get_variant_value}
    # when the per-call context has no identity.
    #
    # @return [String, nil]
    def identity
      @mutex.synchronize { @identity }
    end

    # Set the default targeting userId (overrides Config#identity at runtime).
    # Pass +nil+ or an empty string to clear.
    #
    # Named +set_identity+ (not +identity=+) to match Python/Java/Go SDK APIs.
    #
    # @param value [String, nil]
    # @return [String, nil]
    def set_identity(value) # rubocop:disable Naming/AccessorMethodName
      @mutex.synchronize { @identity = normalize_client_identity(value) }
    end

    # Get detailed evaluation result
    #
    # @param feature_key [String, Symbol] The feature key
    # @param context [Context, nil] Optional evaluation context
    # @return [EvaluationResult]
    def evaluate(feature_key, context: nil)
      key = feature_key.to_s
      definition = @mutex.synchronize { @definitions[key] }

      @engine.evaluate_with_details(definition, context)
    end

    # Get a feature definition
    #
    # @param feature_key [String, Symbol] The feature key
    # @return [FeatureDefinition, nil]
    def feature(feature_key)
      @mutex.synchronize { @definitions[feature_key.to_s] }
    end

    # Get all feature keys
    #
    # @return [Array<String>]
    def feature_keys
      @mutex.synchronize { @definitions.keys }
    end

    # Get all features
    #
    # @return [Array<FeatureDefinition>]
    def features
      @mutex.synchronize { @definitions.values }
    end

    # Manually refresh definitions
    #
    # @param force [Boolean] Force refresh even if not modified
    # @param from_websocket [Boolean] True when triggered by a live WS notify
    # @return [Boolean] Whether definitions were updated
    def refresh(force: false, from_websocket: false)
      return false if @config.offline_mode?

      # Concurrent refresh skipped (in flight) — do not count.
      @mutex.synchronize do
        if @refresh_in_flight
          @pending_ws_refresh = true if from_websocket
          return false
        end
        @refresh_in_flight = true
      end

      begin
        refresh_definitions_rail(force: force)
      ensure
        drain_pending = false
        @mutex.synchronize do
          @refresh_in_flight = false
          if @pending_ws_refresh
            @pending_ws_refresh = false
            drain_pending = true
          end
        end
        refresh(force: true, from_websocket: true) if drain_pending
      end
    end

    # Record a feature used/interaction event
    #
    # @param feature_key [String, Symbol]
    # @param identity [String, nil]
    # @param variant [String]
    def record_usage(feature_key, identity: nil, variant: "enabled")
      return unless @telemetry&.usage_enabled?

      @telemetry.record_usage(feature_key.to_s, identity, variant: variant)
    end

    # Run a block inside a usage scope (attempt + duration + errors). Does not evaluate the flag.
    #
    # @yieldparam scope [Telemetry::FeatureUsageScope]
    def use(feature_key, identity: nil, variant: "enabled", &)
      key = feature_key.to_s
      resolved_identity = identity.nil? ? variant_user_id(nil) : identity
      handlers = [
        -> { @telemetry&.record_usage(key, resolved_identity, variant: variant) },
        ->(ms) { @telemetry&.record_usage_scope_success(key, ms, variant: variant) },
        ->(ms) { @telemetry&.record_usage_scope_failure(key, ms, variant: variant) }
      ]
      if @telemetry.nil? || !@telemetry.usage_enabled?
        scope = Telemetry::FeatureUsageScope.new
        return yield scope
      end
      Telemetry::UsageScopeRunner.run(handlers, &)
    end

    # Record a feature viewed/rendered event
    #
    # @param feature_key [String, Symbol]
    # @param identity [String, nil]
    # @param variant [String]
    def record_view(feature_key, identity: nil, variant: "enabled")
      return unless @telemetry&.usage_enabled?

      @telemetry.record_view(feature_key.to_s, identity, variant: variant)
    end

    # Aggregate a business measurement (sum over the flush window)
    #
    # @param metric [String]
    # @param value [Numeric]
    # @param options [Hash, Telemetry::MetricsFeatureOptions, nil]
    def measure(metric, value, options = nil, **kwargs)
      return unless @telemetry&.metrics_enabled?

      @telemetry.measure(metric, value, options || (kwargs.empty? ? nil : kwargs))
    end

    # Increment a business counter
    #
    # @param metric [String]
    # @param value [Numeric]
    # @param options [Hash, Telemetry::MetricsFeatureOptions, nil]
    def increment_counter(metric, value = 1.0, options = nil, **kwargs)
      return unless @telemetry&.metrics_enabled?

      @telemetry.increment_counter(metric, value, options || (kwargs.empty? ? nil : kwargs))
    end

    # Record a point-in-time business observation
    #
    # @param metric [String]
    # @param value [Numeric]
    # @param options [Hash, Telemetry::MetricsFeatureOptions, nil]
    def observe(metric, value, options = nil, **kwargs)
      return unless @telemetry&.metrics_enabled?

      @telemetry.observe(metric, value, options || (kwargs.empty? ? nil : kwargs))
    end

    # Flush pending usage and metrics batches
    def flush_telemetry
      @telemetry&.flush_all
    end

    # Close the client and stop background refresh
    def close
      @closed = true
      @provider.stop_websocket
      @refresh_thread&.kill
      @refresh_thread = nil
      @telemetry&.close
      @telemetry = nil
    end

    # Check if client is closed
    #
    # @return [Boolean]
    def closed?
      @closed
    end

    # Wait for client to be ready
    #
    # @param timeout [Numeric] Maximum wait time in seconds
    # @return [Boolean] Whether client became ready
    def wait_for_ready(timeout: 5)
      start_time = Time.now

      until @ready
        return false if (Time.now - start_time) > timeout

        sleep(0.01)
      end

      true
    end

    private

    def decode_variant_configuration(value, as, &block)
      return block.call(value) if block
      return nil if as.nil?

      scalar_value = decode_scalar_variant_value(value, as)
      return scalar_value unless scalar_value.equal?(UNHANDLED_VARIANT_VALUE)

      # is_a? requires a Module; symbols like :boolean are handled above.
      return value if as.is_a?(Module) && value.is_a?(as)

      decode_variant_object(value, as)
    rescue StandardError
      nil
    end

    # Scalars / :boolean before Class#new — String.new({}) would soft-fail to "".
    def decode_scalar_variant_value(value, as)
      return value.is_a?(String) ? value : nil if as == String
      return numeric_variant_value(value, Integer) if as == Integer
      return numeric_variant_value(value, Float) if as == Float
      return [true, false].include?(value) ? value : nil if [TrueClass, FalseClass, :boolean].include?(as)

      UNHANDLED_VARIANT_VALUE
    end

    def numeric_variant_value(value, type)
      return nil if value.is_a?(TrueClass) || value.is_a?(FalseClass)
      return value if type == Integer && value.is_a?(Integer)
      return value.to_f if type == Float && value.is_a?(Numeric)

      nil
    end

    def decode_variant_object(value, as)
      return nil unless value.is_a?(Hash)
      return as.new(**value.transform_keys(&:to_sym)) if as.respond_to?(:new)
      return as.json_create(value) if as.respond_to?(:json_create)

      nil
    end

    # `definitions` / `definitions-signed` → local rule eval. The sole
    # source of truth for `enabled?`; also carries `variants` / `allocation`
    # for the catalog-local `get_variant` assignment.
    def refresh_definitions_rail(force:)
      refresh_definitions(force: force)
    rescue StandardError => e
      log_error("Failed to refresh definitions: #{e.message}")
      # Network error / timeout keeping last-good revision (incl. empty) — hit.
      record_definition_cache_hit if definitions_cached?
      false
    end

    def refresh_definitions(force:)
      result = @provider.fetch(force: force)
      record_refresh_cache_outcome(result.cache_outcome)

      if result.definitions
        @mutex.synchronize do
          @definitions = result.definitions
          @definitions_loaded = true
          @ready = true
        end

        save_definitions_snapshot
        log_info("Definitions refreshed (#{result.definitions.size} features)")
        true
      else
        false
      end
    end

    def initialize_definitions
      # Startup served from durable snapshot before first network — cache hit.
      # Distinct from the subsequent refresh() network outcome (no double-count
      # inside one refresh invocation; snapshot load is its own attempt).
      record_definition_cache_hit if load_snapshot

      # Initialize with defaults if in offline mode
      if @config.offline_mode?
        @config.defaults.each do |key, value|
          @definitions[key] = FeatureDefinition.new(
            feature_key: key,
            enabled: value
          )
        end
        @ready = true
        return
      end

      # Fetch from API
      refresh(force: true)
    rescue StandardError => e
      log_error("Failed to initialize definitions: #{e.message}")

      # Use snapshot or defaults as fallback
      @ready = true if @definitions.any? || @config.defaults.any?
    end

    def start_background_refresh
      return if @config.disable_background_refresh
      return if @config.offline_mode?
      return if @config.refresh_interval <= 0

      @refresh_thread = Thread.new do
        loop do
          break if @closed

          sleep(@config.refresh_interval)
          break if @closed

          # When WebSocket is connected, skip HTTP refresh unless
          # the fallback interval has elapsed. Skipped poll = cache hit.
          if @provider.should_skip_refresh?
            record_definition_cache_hit
            next
          end

          refresh
        end
      end

      @refresh_thread.abort_on_exception = false

      # Start WebSocket live updates after background refresh is set up
      start_live_updates
    end

    def start_live_updates
      return unless @config.enable_live_updates
      return if @config.offline_mode?

      @provider.start_websocket
    end

    def development?
      env = ENV["RACK_ENV"] || ENV["RAILS_ENV"] || ENV["APP_ENV"] || "development"
      env.downcase == "development"
    end

    def start_telemetry
      return if @config.app_key.nil? || @config.app_key.empty?
      return if ENV["TOGGLY_DISABLE_TELEMETRY"] == "1"
      return unless @config.enable_usage_tracking || @config.enable_metrics

      usage_provided = !@config.usage_client.nil?
      metrics_provided = !@config.metrics_client.nil?
      @telemetry = Telemetry::Runtime.new(
        app_key: @config.app_key,
        environment: @config.environment,
        metrics_base_url: @config.metrics_base_url,
        enable_usage_tracking: @config.enable_usage_tracking,
        enable_metrics: @config.enable_metrics,
        usage_flush_interval: @config.usage_flush_interval,
        metrics_flush_interval: @config.metrics_flush_interval,
        instance_name: @config.instance_name,
        app_version: @config.app_version,
        usage_client: @config.usage_client,
        metrics_client: @config.metrics_client,
        usage_client_provided: usage_provided,
        metrics_client_provided: metrics_provided,
        system_metrics: @config.system_metrics,
        logger: @config.logger
      )
      @telemetry.start
    end

    def record_check(feature_key, enabled, context)
      return unless @telemetry&.usage_enabled?

      identity = context&.identity
      @telemetry.record_check(feature_key, enabled, identity)
    end

    # Returns [raw_value, declared_value_type] for a flag, or
    # [nil, UNHANDLED_VARIANT_VALUE] on an unknown feature or a disabled flag
    # (soft-null source for every typed getter — OPS-2102).
    def resolved_value_source(feature_key, context)
      key = feature_key.to_s
      definition = @mutex.synchronize { @definitions[key] }
      return [nil, UNHANDLED_VARIANT_VALUE] if definition.nil?

      enabled = @engine.evaluate(definition, context)
      record_check(key, enabled, context)
      return [nil, UNHANDLED_VARIANT_VALUE] unless enabled

      [definition.value, definition.value_type]
    end

    # Allocator userId: per-call context identity when present, else client identity.
    def variant_user_id(context)
      return context.identity if context&.identity?

      identity
    end

    def normalize_client_identity(value)
      return nil if value.nil?

      text = value.to_s
      text.empty? ? nil : text
    end

    def log_info(message)
      @config.logger&.info("[Toggly] #{message}")
    end

    def log_debug(message)
      @config.logger&.debug("[Toggly] #{message}")
    end

    def log_warn(message)
      @config.logger&.warn("[Toggly] #{message}")
    end

    def log_error(message)
      @config.logger&.error("[Toggly] #{message}")
    end
  end
end
