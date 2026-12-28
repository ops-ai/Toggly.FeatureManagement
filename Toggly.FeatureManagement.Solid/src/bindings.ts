import { createMemo, type Accessor } from 'solid-js';
import type {
  ClientState,
  EvaluatedDefinitions,
  TogglyClient,
  TogglyEntityContext,
  TogglyOptions,
  VariantResult,
} from './client.js';
import type { TogglySnapshot } from './snapshot.js';

export interface TogglySession {
  client: TogglyClient;
  recordUsage: TogglyClient['recordUsage'];
  use: TogglyClient['use'];
  recordView: TogglyClient['recordView'];
  incrementCounter: TogglyClient['incrementCounter'];
  setGauge: TogglyClient['setGauge'];
  flushTelemetry: TogglyClient['flushTelemetry'];
  hydrate(snapshot: TogglySnapshot): void;
  flags: Accessor<EvaluatedDefinitions>;
  loading: Accessor<boolean>;
  error: Accessor<Error | undefined>;
  evaluate: (
    keys: readonly string[],
    requirement?: 'all' | 'any',
    negate?: boolean,
    entity?: TogglyEntityContext,
  ) => boolean;
  /** Requires {@link TogglyOptions.enableVariants}. Null when off/disabled/missing. */
  getVariant: (featureKey: string) => VariantResult | null;
  getVariantValue: <T = unknown>(featureKey: string, isT?: (v: unknown) => v is T) => T | null;
}

export function bindClient(
  created: TogglyClient,
  state: Accessor<ClientState>,
  definitions: Accessor<EvaluatedDefinitions>,
  hydrate: TogglySession['hydrate'],
): TogglySession {
  return {
    hydrate,
    client: created,
    recordUsage: created.recordUsage,
    use: created.use,
    recordView: created.recordView,
    incrementCounter: created.incrementCounter,
    setGauge: created.setGauge,
    flushTelemetry: created.flushTelemetry,
    flags: definitions,
    loading: () => state().loading,
    error: () => state().error,
    evaluate(keys, requirement, negate, entity) {
      definitions();
      return created.evaluate(keys, requirement, negate, entity);
    },
    getVariant(featureKey) {
      definitions();
      return created.getVariant(featureKey);
    },
    getVariantValue(featureKey, isT) {
      definitions();
      return isT === undefined
        ? created.getVariantValue(featureKey)
        : created.getVariantValue(featureKey, isT);
    },
  };
}

export function createHooks(useToggly: () => TogglySession) {
  /** Return a reactive decision, evaluating the current entity at each read. */
  function useFeatureFlag(
    key: string | Accessor<string>,
    entity?: Accessor<TogglyEntityContext | undefined>,
  ): Accessor<boolean> {
    const toggly = useToggly();
    return createMemo(() =>
      toggly.evaluate([typeof key === 'function' ? key() : key], 'all', false, entity?.()),
    );
  }
  /** Observe the current public evaluated definitions without flattening entity rules. */
  function useFeatureFlags(): Accessor<EvaluatedDefinitions> {
    return useToggly().flags;
  }
  /**
   * Reactive variant assignment for a feature (requires `enableVariants` in
   * {@link TogglyOptions}). Null when variants are disabled, the feature is off,
   * or no variant is assigned.
   */
  function useVariant(key: string | Accessor<string>): Accessor<VariantResult | null> {
    const toggly = useToggly();
    return createMemo(() => toggly.getVariant(typeof key === 'function' ? key() : key));
  }

  return { useFeatureFlag, useFeatureFlags, useVariant };
}
