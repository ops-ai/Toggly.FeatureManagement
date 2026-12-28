package toggly

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/ops-ai/Toggly.FeatureManagement/toggly-go/toggly/definitions"
	"github.com/ops-ai/Toggly.FeatureManagement/toggly-go/toggly/eval"
	"github.com/ops-ai/Toggly.FeatureManagement/toggly-go/toggly/featurevalue"
	"github.com/ops-ai/Toggly.FeatureManagement/toggly-go/toggly/metrics"
	"github.com/ops-ai/Toggly.FeatureManagement/toggly-go/toggly/metrics/systemmetrics"
	"github.com/ops-ai/Toggly.FeatureManagement/toggly-go/toggly/usage"
	"github.com/ops-ai/Toggly.FeatureManagement/toggly-go/toggly/variant"
)

// VariantResult is the outcome of catalog-local, Microsoft.FeatureManagement
// 4.7.0-parity variant assignment for a feature.
type VariantResult struct {
	// Name is the assigned variant's name.
	Name string

	// ConfigurationValue is the assigned variant's untyped wire configuration
	// payload (object, array, scalar, or null).
	ConfigurationValue interface{}

	// Enabled is the effective enabled state after the assigned variant's
	// StatusOverride is applied (matches Microsoft.FeatureManagement's
	// GetVariantAsync semantics). IsEnabled remains purely filter-based and
	// does not apply StatusOverride; use this field when you need
	// MF-identical effective-enabled behavior for a variant feature.
	Enabled bool
}

// Client is the main entrypoint for evaluating feature flags.
//
// In this repository we implement local evaluation backed by periodically refreshed definitions.
type Client struct {
	cfg      Config
	provider *definitionsProvider
	engine   *eval.Engine
	registry *eval.Registry

	// identity is the mutable default targeting userId (from Config.Identity,
	// overridable via SetIdentity). Guarded by identityMu.
	identityMu sync.RWMutex
	identity   string

	usage         *usage.Client
	metrics       *metrics.Client
	systemMetrics *systemmetrics.Collector
}

// NewClient creates a new Toggly client.
func NewClient(cfg Config) (*Client, error) {
	cfg.applyDefaults()
	if cfg.AppKey == "" {
		return nil, errors.New("toggly: AppKey is required")
	}

	p := newDefinitionsProvider(cfg, cfg.SnapshotProvider)
	reg := eval.DefaultRegistry()
	eng := eval.NewEngine(reg)
	c := &Client{cfg: cfg, provider: p, engine: eng, registry: reg, identity: cfg.Identity}

	if err := c.configureUsage(); err != nil {
		return nil, err
	}
	if err := c.configureMetrics(); err != nil {
		return nil, err
	}

	if !cfg.DisableBackgroundRefresh {
		p.start()
	}
	go registerEntityContextsAtStartup(cfg)
	return c, nil
}

func (c *Client) configureUsage() error {
	cfg := c.cfg
	if !cfg.EnableUsage {
		return nil
	}
	if cfg.UsageClient != nil {
		c.usage = cfg.UsageClient
	} else {
		u, err := usage.Dial(cfg.MetricsURL, cfg.AppKey, cfg.Environment, cfg.InstanceName, cfg.AppVersion, SDKUserAgent())
		if err != nil {
			return err
		}
		c.usage = u
	}
	c.usage.StartAutoFlush(cfg.UsageFlushInterval)
	c.provider.setDefinitionCacheRecorder(c.usage)
	return nil
}

func (c *Client) configureMetrics() error {
	cfg := c.cfg
	if !cfg.EnableMetrics {
		return nil
	}
	if cfg.MetricsClient != nil {
		c.metrics = cfg.MetricsClient
	} else {
		m, err := metrics.Dial(cfg.MetricsURL, cfg.AppKey, cfg.Environment, cfg.InstanceName, SDKUserAgent())
		if err != nil {
			return err
		}
		c.metrics = m
	}
	c.metrics.StartAutoFlush(cfg.MetricsFlushInterval)
	if cfg.SystemMetrics {
		opts := []systemmetrics.Option{}
		if cfg.SystemMetricsInterval > 0 {
			opts = append(opts, systemmetrics.WithInterval(cfg.SystemMetricsInterval))
		}
		if cfg.SystemMetricsSampler != nil {
			opts = append(opts, systemmetrics.WithSampler(cfg.SystemMetricsSampler))
		}
		collector := systemmetrics.New(func(metric string, value float64) {
			c.metrics.Observe(metric, value, nil, "")
		}, opts...)
		collector.Start()
		c.systemMetrics = collector
	}
	return nil
}

// GetVariant assigns a feature variant locally from the cached definitions
// catalog, replaying the Microsoft.FeatureManagement 4.7.0 allocator
// (disabled → DefaultWhenDisabled only; enabled → User → Group → Percentile →
// DefaultWhenEnabled). Returns nil when the feature is unknown or has no
// Variants configured.
//
// Targeting identity resolution (first non-empty wins):
//  1. per-call evalCtx.Identity
//  2. ambient WithEvalContext / togglyctx.With on ctx
//  3. Config.Identity / Client.SetIdentity
//
// Groups come only from ambient or per-call Context (never Config). Prefer
// GetVariant(r.Context(), key, Context{}) after HTTP middleware, or
// SetIdentity / Config.Identity for non-HTTP hosts — not a hand-built
// Identity on every call.
func (c *Client) GetVariant(ctx context.Context, featureKey string, evalCtx Context) (*VariantResult, error) {
	if featureKey == "" {
		return nil, errors.New("toggly: featureKey is required")
	}
	if c == nil || c.provider == nil {
		return nil, nil
	}

	evalCtx = c.resolveTargetingContext(ctx, evalCtx)

	def, ok := c.provider.get(featureKey)
	if !ok || len(def.Variants) == 0 {
		return nil, nil
	}

	baseEnabled, err := c.variantBaseEnabled(ctx, featureKey, def, evalCtx)
	if err != nil {
		return nil, err
	}

	assignment := variant.Assign(def, baseEnabled, variant.TargetingContext{
		UserID: evalCtx.Identity,
		Groups: evalCtx.Groups,
	}, c.cfg.VariantIgnoreCase)

	if assignment.Variant == nil {
		return nil, nil
	}
	return &VariantResult{
		Name:               assignment.Variant.Name,
		ConfigurationValue: assignment.Variant.ConfigurationValue,
		Enabled:            assignment.Enabled,
	}, nil
}

func (c *Client) variantBaseEnabled(ctx context.Context, featureKey string, def definitions.FeatureDefinitionModel, evalCtx Context) (bool, error) {
	baseEnabled, err := c.engine.Evaluate(def, toEvalContext(evalCtx))
	if err != nil || !baseEnabled {
		return baseEnabled, err
	}
	// Match IsEnabled: secure features require authorization before an enabled
	// variant is assigned.
	return c.authorizeFeature(ctx, featureKey, evalCtx)
}

func (c *Client) authorizeFeature(ctx context.Context, featureKey string, evalCtx Context) (bool, error) {
	if c.cfg.AuthorizationService == nil || !c.provider.isSecure(featureKey) {
		return true, nil
	}
	return c.cfg.AuthorizationService.IsAllowed(ctx, featureKey, evalCtx)
}

// GetVariantValue returns the configuration payload for the assigned variant,
// or nil when no variant was assigned. See GetVariant.
func (c *Client) GetVariantValue(ctx context.Context, featureKey string, evalCtx Context) (interface{}, error) {
	v, err := c.GetVariant(ctx, featureKey, evalCtx)
	if err != nil || v == nil {
		return nil, err
	}
	return v.ConfigurationValue, nil
}

// GetVariantValueAs soft-binds the assigned variant configuration as T.
// Returns (zero, false) when no variant is assigned, GetVariant errors, or
// the payload cannot be decoded as T (JSON round-trip). Never returns a
// wrong-typed value.
func GetVariantValueAs[T any](c *Client, ctx context.Context, featureKey string, evalCtx Context) (T, bool) {
	var zero T
	if c == nil {
		return zero, false
	}
	raw, err := c.GetVariantValue(ctx, featureKey, evalCtx)
	if err != nil || raw == nil {
		return zero, false
	}
	if typed, ok := raw.(T); ok {
		return typed, true
	}
	data, err := json.Marshal(raw)
	if err != nil {
		return zero, false
	}
	var out T
	if err := json.Unmarshal(data, &out); err != nil {
		return zero, false
	}
	return out, true
}

// resolvedValueSource returns the flag's (raw value, declared ValueType) for
// the typed getters below, or (nil, "", false) on an unknown feature or a
// disabled flag (OPS-2102). Soft-null source — never errors.
func (c *Client) resolvedValueSource(ctx context.Context, featureKey string, evalCtx Context) (interface{}, definitions.ValueType, bool) {
	if c == nil || c.provider == nil || featureKey == "" {
		return nil, "", false
	}
	def, ok := c.provider.get(featureKey)
	if !ok {
		return nil, "", false
	}
	evalCtx = c.resolveTargetingContext(ctx, evalCtx)
	enabled, err := c.engine.Evaluate(def, toEvalContext(evalCtx))
	if err != nil {
		return nil, "", false
	}
	if !enabled {
		if c.usage != nil {
			c.usage.RecordCheck(featureKey, false, evalCtx.Identity)
		}
		return nil, "", false
	}

	// Match IsEnabled: secure features require authorization before a typed
	// value is returned for an enabled flag (OPS-2102 review finding).
	allowed, err := c.authorizeFeature(ctx, featureKey, evalCtx)
	if err != nil || !allowed {
		return nil, "", false
	}

	if c.usage != nil {
		c.usage.RecordCheck(featureKey, true, evalCtx.Identity)
	}

	return def.ResolvedValue(), def.ValueType, true
}

// GetStringValue returns the flag's value as a string. Soft-nulls ("", false)
// on a missing feature, a disabled flag, a declared valueType mismatch, or a
// non-string value (OPS-2102).
func (c *Client) GetStringValue(ctx context.Context, featureKey string, evalCtx Context) (string, bool) {
	raw, declared, ok := c.resolvedValueSource(ctx, featureKey, evalCtx)
	if !ok {
		return "", false
	}
	return featurevalue.DecodeString(raw, declared)
}

// GetNumberValue returns the flag's value as a finite float64. Soft-nulls
// (0, false) on a missing feature, a disabled flag, a declared valueType
// mismatch, or a non-numeric value (OPS-2102).
func (c *Client) GetNumberValue(ctx context.Context, featureKey string, evalCtx Context) (float64, bool) {
	raw, declared, ok := c.resolvedValueSource(ctx, featureKey, evalCtx)
	if !ok {
		return 0, false
	}
	return featurevalue.DecodeNumber(raw, declared)
}

// GetJSONValue returns the flag's value as a parsed JSON object/array.
// Soft-nulls (nil, false) on a missing feature, a disabled flag, a declared
// valueType mismatch, or an undecodable value (OPS-2102).
func (c *Client) GetJSONValue(ctx context.Context, featureKey string, evalCtx Context) (interface{}, bool) {
	raw, declared, ok := c.resolvedValueSource(ctx, featureKey, evalCtx)
	if !ok {
		return nil, false
	}
	return featurevalue.DecodeJSON(raw, declared)
}

// GetDateTimeValue returns the flag's value as a time.Time parsed from an
// ISO-8601 string. Soft-nulls (zero time, false) on a missing feature, a
// disabled flag, a declared valueType mismatch, or an unparsable value
// (OPS-2102).
func (c *Client) GetDateTimeValue(ctx context.Context, featureKey string, evalCtx Context) (time.Time, bool) {
	raw, declared, ok := c.resolvedValueSource(ctx, featureKey, evalCtx)
	if !ok {
		return time.Time{}, false
	}
	return featurevalue.DecodeDateTime(raw, declared)
}

// SetIdentity updates the client's default targeting userId used when neither
// ambient nor per-call Context supplies Identity.
func (c *Client) SetIdentity(identity string) {
	if c == nil {
		return
	}
	c.identityMu.Lock()
	c.identity = identity
	c.identityMu.Unlock()
}

// Identity returns the client's current default targeting userId.
func (c *Client) Identity() string {
	if c == nil {
		return ""
	}
	c.identityMu.RLock()
	defer c.identityMu.RUnlock()
	return c.identity
}

// resolveTargetingContext merges ambient → per-call, then fills empty Identity
// from the client default (Config.Identity / SetIdentity).
func (c *Client) resolveTargetingContext(ctx context.Context, perCall Context) Context {
	merged := ResolveEvalContext(ctx, perCall)
	if merged.Identity == "" && c != nil {
		c.identityMu.RLock()
		id := c.identity
		c.identityMu.RUnlock()
		if id != "" {
			merged.Identity = id
		}
	}
	return merged
}

// Close stops background refresh (if enabled) and closes optional gRPC clients.
func (c *Client) Close() error {
	if c.provider != nil {
		c.provider.close()
	}
	if c.usage != nil {
		_ = c.usage.Close()
	}
	if c.systemMetrics != nil {
		c.systemMetrics.Stop()
		c.systemMetrics = nil
	}
	if c.metrics != nil {
		_ = c.metrics.Close()
	}
	return nil
}

// IsEnabled evaluates a feature flag.
//
// When ctx carries ambient evaluation context (via WithEvalContext / togglyctx.With),
// empty or nil per-call fields are filled from ambient; non-empty per-call fields win.
func (c *Client) IsEnabled(ctx context.Context, featureKey string, evalCtx Context) (bool, error) {
	if featureKey == "" {
		return false, errors.New("toggly: featureKey is required")
	}

	evalCtx = c.resolveTargetingContext(ctx, evalCtx)

	def, ok := c.provider.get(featureKey)
	if !ok {
		if c.cfg.EnableUndefinedOnDevelopment {
			return true, nil
		}
		return false, nil
	}

	// Session stickiness for non-deterministic rollouts.
	if value, found := c.cachedSessionValue(ctx, featureKey, evalCtx, def); found {
		return value, nil
	}

	res, err := c.engine.Evaluate(def, toEvalContext(evalCtx))
	if err != nil {
		return false, err
	}

	// Secure features require an additional authorization check when enabled.
	if res {
		allowed, err := c.authorizeFeature(ctx, featureKey, evalCtx)
		if err != nil {
			return false, err
		}
		if !allowed {
			return false, nil
		}
	}

	if c.usage != nil {
		c.usage.RecordCheck(featureKey, res, evalCtx.Identity)
	}

	if c.cfg.SessionStore != nil && evalCtx.Identity != "" && shouldUseSession(def) {
		_ = c.cfg.SessionStore.Set(ctx, evalCtx.Identity, featureKey, res, c.cfg.SessionTTL)
	}

	return res, nil
}

func (c *Client) cachedSessionValue(ctx context.Context, featureKey string, evalCtx Context, def definitions.FeatureDefinitionModel) (bool, bool) {
	if c.cfg.SessionStore == nil || evalCtx.Identity == "" || !shouldUseSession(def) {
		return false, false
	}
	value, err := c.cfg.SessionStore.Get(ctx, evalCtx.Identity, featureKey)
	if err != nil || value == nil {
		return false, false
	}
	return *value, true
}

// toEvalContext maps the public Context to the internal eval.Context used by
// the filter engine, shared by IsEnabled and GetVariant.
func toEvalContext(evalCtx Context) eval.Context {
	inner := eval.Context{
		Identity: evalCtx.Identity,
		Groups:   evalCtx.Groups,
		Traits:   evalCtx.Traits,
		Claims:   evalCtx.Claims,
	}
	if evalCtx.Request != nil {
		inner.Request = &eval.RequestContext{
			UserAgent:      evalCtx.Request.UserAgent,
			AcceptLanguage: evalCtx.Request.AcceptLanguage,
			Country:        evalCtx.Request.Country,
		}
	}
	if evalCtx.Entity != nil {
		inner.Entity = &eval.EntityContext{
			Kind:       evalCtx.Entity.Kind,
			Key:        evalCtx.Entity.Key,
			Attributes: evalCtx.Entity.Attributes,
		}
	}
	return inner
}

// Requirement controls how a feature gate of multiple features is evaluated.
type Requirement string

const (
	RequirementAny Requirement = "Any"
	RequirementAll Requirement = "All"
)

// EvaluateGate evaluates a feature gate: Any/All over multiple features.
func (c *Client) EvaluateGate(ctx context.Context, featureKeys []string, req Requirement, evalCtx Context, negate bool) (bool, error) {
	if len(featureKeys) == 0 {
		return false, nil
	}

	switch req {
	case RequirementAll:
		for _, k := range featureKeys {
			enabled, err := c.IsEnabled(ctx, k, evalCtx)
			if err != nil {
				return false, err
			}
			if negate {
				enabled = !enabled
			}
			if !enabled {
				return false, nil
			}
		}
		return true, nil
	case RequirementAny:
		fallthrough
	default:
		for _, k := range featureKeys {
			enabled, err := c.IsEnabled(ctx, k, evalCtx)
			if err != nil {
				return false, err
			}
			if negate {
				enabled = !enabled
			}
			if enabled {
				return true, nil
			}
		}
		return false, nil
	}
}

// RegisterFilter registers a custom feature filter evaluator.
// The name must match the filter Name returned in definitions (e.g., "Targeting").
func (c *Client) RegisterFilter(name string, evaluator eval.Evaluator) {
	if c == nil || c.registry == nil {
		return
	}
	c.registry.Register(name, evaluator)
}

// RecordUsage increments the "used" counter for a feature.
// This is separate from IsEnabled checks.
func (c *Client) RecordUsage(featureKey string, enabled bool, evalCtx Context) {
	if c == nil || c.usage == nil {
		return
	}
	c.usage.RecordUsed(featureKey, enabled, evalCtx.Identity)
}

// Use runs fn inside a usage scope (attempt + duration + errors). Does not evaluate the flag.
// An already-cancelled or expired ctx returns without recording an attempt.
// Cancellation from fn (context.Canceled / DeadlineExceeded) records attempt only.
func (c *Client) Use(ctx context.Context, featureKey string, evalCtx Context, fn func(usage.FeatureUsageScope) error) error {
	// Skip the attempt when the caller already cancelled before Use starts.
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return err
		}
	}
	wrapped := func(scope usage.FeatureUsageScope) error {
		// Pre-check only: a deadline that expires after a successful fn must not
		// rewrite success into DeadlineExceeded (which is recorded as cancellation).
		if ctx != nil {
			if err := ctx.Err(); err != nil {
				return err
			}
		}
		return fn(scope)
	}
	if c == nil || c.usage == nil {
		return usage.RunUsageScope(
			func() { /* no-op: usage client unavailable */ },
			func(int64) { /* no-op: usage client unavailable */ },
			func(int64) { /* no-op: usage client unavailable */ },
			wrapped,
		)
	}
	return c.usage.RunUsageScope(featureKey, evalCtx.Identity, wrapped)
}

// RecordView increments the "viewed" counter for a feature (rendered/displayed).
// This is separate from IsEnabled checks and RecordUsage.
func (c *Client) RecordView(featureKey string, evalCtx Context) {
	if c == nil || c.usage == nil {
		return
	}
	c.usage.RecordView(featureKey, evalCtx.Identity)
}

// MetricsClient returns the underlying metrics client (if enabled).
func (c *Client) MetricsClient() *metrics.Client {
	if c == nil {
		return nil
	}
	return c.metrics
}
