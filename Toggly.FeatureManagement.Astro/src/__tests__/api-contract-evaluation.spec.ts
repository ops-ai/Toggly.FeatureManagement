/**
 * Public-entry flag evaluation against the Toggly HTTP API contract.
 *
 * Client: evaluated-signed / evaluated-variants-signed payloads through
 * initTogglyClient, $flag, $gate, getVariant, getVariantValue.
 * Server: definitions-signed filter catalogs through createTogglyServerClient /
 * getFlag / evaluateGate (local eval via @ops-ai/toggly-eval).
 *
 * Mock only HTTP transport — never the evaluator or internal stores.
 */
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  initTogglyClient,
  refreshFlags,
  getVariant,
  getVariantValue,
  $flag,
  $gate,
  $flags,
  __resetClient,
} from '../client/store.js';
import { createTogglyServerClient } from '../server/toggly-server.js';

type FetchCall = { url: string };

function mockResponse(body: unknown, status = 200) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { get: () => null },
    text: async () => text,
    json: async () => body,
  };
}

function mockFetch(payload: unknown | ((url: string) => unknown)): { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push({ url });
      const body = typeof payload === 'function' ? payload(url) : payload;
      return mockResponse(body);
    }),
  );
  return { calls };
}

const clientBase = {
  appKey: 'contract-app',
  environment: 'Production',
  baseURI: 'https://definitions.example.test',
  enableLiveUpdates: false,
  featureFlagsRefreshInterval: 0,
  verifySignatures: false,
  enableTelemetry: false,
} as const;

const DEFINITIONS = [
  { featureKey: 'FlagOn', filters: [{ name: 'AlwaysOn', parameters: {} }] },
  { featureKey: 'FlagOff', filters: [{ name: 'AlwaysOff', parameters: {} }] },
  {
    featureKey: 'Targeted',
    filters: [
      {
        name: 'Targeting',
        parameters: {
          'Audience.Users:0': 'alice',
          'Audience.DefaultRolloutPercentage': 0,
        },
      },
    ],
  },
  {
    featureKey: 'ClaimsGate',
    filters: [
      {
        name: 'UserClaims',
        parameters: { Percentage: 100, Claim: 'plan', Value: 'pro' },
      },
    ],
  },
  {
    featureKey: 'PercentClosed',
    filters: [{ name: 'Percentage', parameters: { Value: 0 } }],
  },
];

beforeEach(() => {
  vi.stubEnv('TOGGLY_DISABLE_TELEMETRY', '1');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  __resetClient();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('evaluated-signed API contract evaluation (browser client)', () => {
  it('fetches evaluated-signed and evaluates wrapped defs via public APIs', async () => {
    const { calls } = mockFetch({
      defs: {
        AlwaysOn: true,
        AlwaysOff: false,
        TargetingMatch: true,
        PercentageGate: false,
      },
    });

    await initTogglyClient({
      ...clientBase,
      identity: 'alice',
      groups: ['staff'],
      claims: { plan: 'pro' },
    });

    expect(calls[0].url).toContain('/evaluated-signed/contract-app/Production');
    expect(calls[0].url).not.toContain('/definitions-signed/');
    expect(calls[0].url).not.toContain('/evaluated-variants-signed/');
    const query = new URL(calls[0].url).searchParams;
    expect(query.get('u')).toBe('alice');
    expect(query.getAll('g')).toEqual(['staff']);
    expect(query.get('claim.plan')).toBe('pro');

    expect($flag('AlwaysOn').get()).toBe(true);
    expect($flag('AlwaysOff').get()).toBe(false);
    expect($flag('TargetingMatch').get()).toBe(true);
    expect($flag('PercentageGate').get()).toBe(false);
    expect($flag('Missing').get()).toBe(false);
    expect($gate(['AlwaysOn', 'AlwaysOff'], 'any').get()).toBe(true);
    expect($gate(['AlwaysOn', 'AlwaysOff'], 'all').get()).toBe(false);
    expect($gate(['AlwaysOff'], 'all', true).get()).toBe(true);
  });

  it('accepts flat evaluated-signed FeatureFlags body (no defs wrapper)', async () => {
    mockFetch({ FlagOn: true, FlagOff: false });

    await initTogglyClient({ ...clientBase });

    expect($flags.get().FlagOn).toBe(true);
    expect($flags.get().FlagOff).toBe(false);
    expect($gate(['FlagOn', 'FlagOff'], 'any').get()).toBe(true);
  });

  it('refresh re-evaluates after a new evaluated-signed payload', async () => {
    mockFetch({ defs: { Flip: false } });
    await initTogglyClient({ ...clientBase });
    expect($flag('Flip').get()).toBe(false);

    mockFetch({ defs: { Flip: true } });
    await refreshFlags();
    expect($flag('Flip').get()).toBe(true);
  });
});

describe('evaluated-variants-signed API contract evaluation (browser client)', () => {
  it('fetches evaluated-variants-signed and exposes variant public APIs', async () => {
    const { calls } = mockFetch({
      defs: {
        Sale: {
          enabled: true,
          variant: 'Treatment',
          configurationValue: { discount: 15 },
        },
        ControlOnly: {
          enabled: true,
          variant: 'Control',
          configurationValue: 'plain',
        },
        Disabled: {
          enabled: false,
          variant: 'Hidden',
          configurationValue: null,
        },
      },
    });

    await initTogglyClient({
      ...clientBase,
      enableVariants: true,
      identity: 'alice',
    });

    expect(calls[0].url).toContain('/evaluated-variants-signed/contract-app/Production');
    expect(calls[0].url).not.toContain('/evaluated-signed/contract-app');
    // Variants rail mints identity as userId (not u).
    expect(new URL(calls[0].url).searchParams.get('userId')).toBe('alice');
    expect(new URL(calls[0].url).searchParams.get('u')).toBeNull();

    expect($flag('Sale').get()).toBe(true);
    expect($flag('Disabled').get()).toBe(false);
    expect(getVariant('Sale')).toEqual({
      name: 'Treatment',
      configurationValue: { discount: 15 },
    });
    expect(getVariantValue<{ discount: number }>('Sale')).toEqual({ discount: 15 });
    expect(getVariantValue('ControlOnly')).toBe('plain');
    expect(getVariant('Missing')).toBeNull();
    // Browser resolveVariant hides disabled assignments.
    expect(getVariant('Disabled')).toBeNull();
  });
});

describe('definitions-signed API contract evaluation (Astro server)', () => {
  it('GETs definitions-signed and evaluates filters through getFlag / evaluateGate', async () => {
    const { calls } = mockFetch(DEFINITIONS);

    const bob = createTogglyServerClient({
      appKey: 'contract-app',
      environment: 'Production',
      baseURI: 'https://definitions.example.test',
      verifySignatures: false,
      identity: 'bob',
      claims: { plan: 'basic' },
      enableUsageTracking: false,
      enableMetrics: false,
      featureFlagsRefreshInterval: 0,
    });

    try {
      expect(await bob.getFlag('FlagOn')).toBe(true);
      expect(await bob.getFlag('FlagOff')).toBe(false);
      expect(await bob.getFlag('Targeted')).toBe(false);
      expect(await bob.getFlag('ClaimsGate')).toBe(false);
      expect(await bob.getFlag('PercentClosed')).toBe(false);
      expect(await bob.evaluateGate(['FlagOn', 'FlagOff'], 'any')).toBe(true);
      expect(await bob.evaluateGate(['FlagOn', 'FlagOff'], 'all')).toBe(false);

      const calledUrl = calls[0].url;
      expect(calledUrl).toContain('/definitions-signed/contract-app/Production');
      expect(calledUrl).not.toContain('/evaluated-signed/');
      expect(new URL(calledUrl).searchParams.get('u')).toBeNull();
    } finally {
      await bob.close();
    }

    mockFetch(DEFINITIONS);
    const alice = createTogglyServerClient({
      appKey: 'contract-app',
      environment: 'Production',
      baseURI: 'https://definitions.example.test',
      verifySignatures: false,
      identity: 'alice',
      claims: { plan: 'pro' },
      enableUsageTracking: false,
      enableMetrics: false,
      featureFlagsRefreshInterval: 0,
    });

    try {
      expect(await alice.getFlag('Targeted')).toBe(true);
      expect(await alice.getFlag('ClaimsGate')).toBe(true);
    } finally {
      await alice.close();
    }
  });

  it('fetches evaluated-variants-signed and exposes server variant APIs', async () => {
    const { calls } = mockFetch({
      defs: {
        Sale: {
          enabled: true,
          variant: 'Treatment',
          configurationValue: { discount: 15 },
        },
        Disabled: {
          enabled: false,
          variant: 'Hidden',
          configurationValue: null,
        },
      },
    });

    const server = createTogglyServerClient({
      appKey: 'contract-app',
      environment: 'Production',
      baseURI: 'https://definitions.example.test',
      verifySignatures: false,
      enableVariants: true,
      identity: 'alice',
      enableUsageTracking: false,
      enableMetrics: false,
      featureFlagsRefreshInterval: 0,
    });

    try {
      expect(await server.getFlag('Sale')).toBe(true);
      expect(await server.getFlag('Disabled')).toBe(false);
      expect(await server.getVariant('Sale')).toEqual({
        name: 'Treatment',
        configurationValue: { discount: 15 },
      });
      expect(await server.getVariantValue('Sale')).toEqual({ discount: 15 });
      // Server getVariant returns the assigned name even when the flag is off.
      expect(await server.getVariant('Disabled')).toEqual({
        name: 'Hidden',
        configurationValue: null,
      });
      expect(calls[0].url).toContain('/evaluated-variants-signed/contract-app/Production');
      expect(new URL(calls[0].url).searchParams.get('userId')).toBe('alice');
    } finally {
      await server.close();
    }
  });
});
