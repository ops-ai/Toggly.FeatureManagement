import { Inject, Injectable, Scope } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import type {
  EvaluationContext,
  FeatureRequirement,
  VariantResult,
} from '@ops-ai/toggly-node-core';
import { decodeVariantValue } from '@ops-ai/toggly-node-core';
import { TogglyProvider } from './provider.js';
import { TOGGLY_OPTIONS, type EvaluationOverrides, type TogglyModuleOptions } from './types.js';

/** REQUEST scope caches context once without sharing mutable identity across users. */
@Injectable({ scope: Scope.REQUEST })
export class TogglyService {
  private resolved?: Promise<EvaluationContext>;
  constructor(
    @Inject(TogglyProvider) private readonly provider: TogglyProvider,
    @Inject(TOGGLY_OPTIONS) private readonly options: TogglyModuleOptions,
    @Inject(REQUEST) private readonly request: unknown,
  ) {}

  /** Resolve once after authentication and return defensive copies to callers. */
  async context(): Promise<EvaluationContext> {
    this.resolved ??= Promise.resolve().then(async () => {
      const value = await this.options.contextFactory?.(this.request);
      // An explicit anonymous identity prevents fallback to the process identity.
      return structuredClone({ ...value, identity: value?.identity ?? 'anonymous' });
    });
    return structuredClone(await this.resolved);
  }

  private async evaluationContext(overrides: EvaluationOverrides): Promise<EvaluationContext> {
    return { ...(await this.context()), ...structuredClone(overrides.context) };
  }

  /** Evaluate locally against backend definitions with this request and optional entity. */
  async isFeatureOn(key: string, overrides: EvaluationOverrides = {}): Promise<boolean> {
    return this.provider.client.isFeatureOn(
      key,
      await this.evaluationContext(overrides),
      overrides.entity,
      overrides.kind,
    );
  }

  /** Negate the same request-bound evaluation without changing its context. */
  async isFeatureOff(key: string, overrides: EvaluationOverrides = {}): Promise<boolean> {
    return !(await this.isFeatureOn(key, overrides));
  }

  /** Combine feature decisions using the shared core evaluator. */
  async evaluateFeatureGate(
    keys: string[],
    requirement: FeatureRequirement = 'all',
    negate = false,
    overrides: EvaluationOverrides = {},
  ): Promise<boolean> {
    return this.provider.client.evaluateFeatureGate(
      keys,
      requirement,
      negate,
      await this.evaluationContext(overrides),
      overrides.entity,
      overrides.kind,
    );
  }

  /**
   * Assign a variant for `key` catalog-locally from cached definitions
   * (no server round trip), bound to this request's evaluation context.
   * `null` when the feature is unknown, disabled for this context, or has
   * no assignable variant.
   */
  async getVariant(
    key: string,
    overrides: EvaluationOverrides = {},
  ): Promise<VariantResult | null> {
    return this.provider.client.getVariant(
      key,
      await this.evaluationContext(overrides),
      overrides.entity,
      overrides.kind,
    );
  }

  /** Convenience wrapper: the assigned variant's `configurationValue`, or `null`. */
  async getVariantValue<T = unknown>(
    key: string,
    overrides: EvaluationOverrides = {},
    isT?: (v: unknown) => v is T,
  ): Promise<T | null> {
    const value = await this.provider.client.getVariantValue(
      key,
      await this.evaluationContext(overrides),
      overrides.entity,
      overrides.kind,
    );
    return decodeVariantValue(value, isT);
  }

  /**
   * Typed getter for the flag's own catalog `string` value (OPS-2102) —
   * distinct from any assigned variant's `configurationValue`. Pure
   * request-scoped passthrough to node-core (`>=0.15.0`). Soft-nulls when
   * the feature is unknown, disabled, unset, or mistyped.
   */
  async getStringValue(key: string, overrides: EvaluationOverrides = {}): Promise<string | null> {
    return this.provider.client.getStringValue(
      key,
      await this.evaluationContext(overrides),
      overrides.entity,
      overrides.kind,
    );
  }

  /**
   * Typed getter for the flag's own catalog `number` value (OPS-2102). Pure
   * request-scoped passthrough to node-core (`>=0.15.0`). See
   * {@link getStringValue}.
   */
  async getNumberValue(key: string, overrides: EvaluationOverrides = {}): Promise<number | null> {
    return this.provider.client.getNumberValue(
      key,
      await this.evaluationContext(overrides),
      overrides.entity,
      overrides.kind,
    );
  }

  /**
   * Typed getter for the flag's own catalog `json` value (OPS-2102). Pure
   * request-scoped passthrough to node-core (`>=0.15.0`). See
   * {@link getStringValue}.
   */
  async getJsonValue(key: string, overrides: EvaluationOverrides = {}): Promise<unknown> {
    return this.provider.client.getJsonValue(
      key,
      await this.evaluationContext(overrides),
      overrides.entity,
      overrides.kind,
    );
  }

  /**
   * Typed getter for the flag's own catalog `datetime` value, decoded to a
   * `Date` (OPS-2102). Pure request-scoped passthrough to node-core
   * (`>=0.15.0`). See {@link getStringValue}.
   */
  async getDateTimeValue(key: string, overrides: EvaluationOverrides = {}): Promise<Date | null> {
    return this.provider.client.getDateTimeValue(
      key,
      await this.evaluationContext(overrides),
      overrides.entity,
      overrides.kind,
    );
  }

  /** Attribute usage to this request identity rather than the process identity. */
  async recordUsage(key: string, variant?: string): Promise<void> {
    this.provider.client.recordUsage(key, (await this.context()).identity, variant);
  }

  /** Record a view with the same resolved identity used for feature evaluation. */
  async recordView(key: string, variant?: string): Promise<void> {
    this.provider.client.recordView(key, (await this.context()).identity, variant);
  }
}
