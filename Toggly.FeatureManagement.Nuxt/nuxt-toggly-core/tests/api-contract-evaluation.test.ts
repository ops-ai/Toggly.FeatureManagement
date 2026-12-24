/**
 * Flag evaluation against the Toggly HTTP API contract (mocked responses)
 * plus shared docs/filter-parity golden fixtures for the local rail.
 *
 * Exercises public createTogglyClient isFeatureOn / gates / variants /
 * getVariantValue — not build-only checks. OPS-2102 getStringValue-style
 * typed catalog getters are not on this SDK's public surface yet.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTogglyClient, fromHttpRequest } from '../src/index'
import type { EvalContextOverrides } from '../src/types'

type ParityFixture = {
  id: string
  description: string
  featureKey: string
  requirementType?: string
  filters: Array<{ name: string; parameters?: Record<string, unknown> }>
  context?: {
    identity?: string
    groups?: string[]
    claims?: Record<string, string>
    request?: {
      userAgent?: string
      acceptLanguage?: string
      country?: string
    }
  }
  httpHeaders?: Record<string, string>
  expected: boolean
}

const fixturesDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../docs/filter-parity/fixtures',
)

function loadFixtures(): ParityFixture[] {
  return readdirSync(fixturesDir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map(
      (name) =>
        JSON.parse(readFileSync(join(fixturesDir, name), 'utf8')) as ParityFixture,
    )
}

/**
 * Map fixture context into per-call overrides. createTogglyClient.init() mints
 * a sticky UUID when config identity is omitted; empty-context fixtures must
 * pass explicit `identity: ''` so local eval stays anonymous (fail-closed for
 * partial Targeting rollout) instead of inheriting that minted UUID.
 */
function buildOverrides(fixture: ParityFixture): EvalContextOverrides {
  const base = fixture.context ?? {}
  if (!fixture.httpHeaders) {
    return {
      ...base,
      identity: base.identity ?? '',
    }
  }
  const mapped = fromHttpRequest(fixture.httpHeaders, base)
  return {
    identity: mapped.identity ?? '',
    groups: mapped.groups,
    claims: mapped.claims,
    request: mapped.request,
  }
}

const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

function httpJson(data: unknown, status = 200) {
  const body = JSON.stringify(data)
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    text: async () => body,
    json: async () => data,
    headers: { get: () => null },
  }
}

describe('Toggly API contract — remote evaluated-signed', () => {
  beforeEach(() => {
    mockFetch.mockReset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    delete (globalThis as { WebSocket?: unknown }).WebSocket
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('GETs evaluated-signed and evaluates through public isFeatureOn / gates', async () => {
    mockFetch.mockResolvedValueOnce(
      httpJson({ defs: { FlagOn: true, FlagOff: false } }),
    )

    const client = createTogglyClient({
      appKey: 'contract-app',
      environment: 'Production',
      identity: 'alice',
      groups: ['staff'],
      claims: { plan: 'pro' },
      baseUri: 'https://definitions.example.test',
      refreshInterval: 0,
      enableLiveUpdates: false,
      verifySignatures: false,
    })
    await client.init()

    const calledUrl = String(mockFetch.mock.calls[0][0])
    expect(calledUrl).toContain('/evaluated-signed/contract-app/Production')
    expect(calledUrl).not.toContain('/definitions-signed/')
    expect(calledUrl).not.toContain('/evaluated-variants-signed/')
    const url = new URL(calledUrl)
    expect(url.origin).toBe('https://definitions.example.test')
    expect(url.searchParams.get('u')).toBe('alice')
    expect(url.searchParams.getAll('g')).toEqual(['staff'])
    expect(url.searchParams.get('claim.plan')).toBe('pro')

    expect(await client.isFeatureOn('FlagOn')).toBe(true)
    expect(await client.isFeatureOff('FlagOff')).toBe(true)
    expect(await client.isFeatureOn('Missing')).toBe(false)
    expect(await client.evaluateFeatureGate(['FlagOn', 'FlagOff'], 'any')).toBe(true)
    expect(await client.evaluateFeatureGate(['FlagOn', 'FlagOff'], 'all')).toBe(false)

    client.destroy()
  })

  it('accepts features[] evaluated-signed envelope', async () => {
    mockFetch.mockResolvedValueOnce(
      httpJson({
        features: [
          { featureKey: 'alpha', enabled: true },
          { featureKey: 'beta', enabled: false },
        ],
      }),
    )

    const client = createTogglyClient({
      appKey: 'contract-app',
      refreshInterval: 0,
      enableLiveUpdates: false,
      verifySignatures: false,
    })
    await client.init()

    expect(String(mockFetch.mock.calls[0][0])).toContain('/evaluated-signed/')
    expect(await client.isFeatureOn('alpha')).toBe(true)
    expect(await client.isFeatureOn('beta')).toBe(false)
    client.destroy()
  })

  it('fetches evaluated-variants-signed and exposes typed getVariantValue', async () => {
    mockFetch.mockResolvedValueOnce(
      httpJson({
        defs: {
          FlagOn: { enabled: true, variant: 'blue', configurationValue: 7 },
          FlagOff: { enabled: false, variant: 'control' },
        },
      }),
    )

    const client = createTogglyClient({
      appKey: 'contract-app',
      environment: 'Production',
      baseUri: 'https://definitions.example.test',
      enableVariants: true,
      refreshInterval: 0,
      enableLiveUpdates: false,
      verifySignatures: false,
    })
    await client.init()

    const calledUrl = String(mockFetch.mock.calls[0][0])
    expect(calledUrl).toContain('/evaluated-variants-signed/contract-app/Production')

    expect(await client.isFeatureOn('FlagOn')).toBe(true)
    expect(await client.isFeatureOff('FlagOff')).toBe(true)
    expect(client.getVariant('FlagOn')).toEqual({
      name: 'blue',
      configurationValue: 7,
    })
    expect(client.getVariantValue('FlagOn')).toBe(7)
    expect(
      client.getVariantValue('FlagOn', (v): v is number => typeof v === 'number'),
    ).toBe(7)
    expect(
      client.getVariantValue('FlagOn', (v): v is string => typeof v === 'string'),
    ).toBeNull()
    expect(client.getVariant('FlagOff')).toBeNull()
    expect(client.getVariantValue('FlagOff')).toBeNull()

    client.destroy()
  })
})

describe('Toggly API contract — local definitions-signed', () => {
  beforeEach(() => {
    mockFetch.mockReset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    delete (globalThis as { WebSocket?: unknown }).WebSocket
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('GETs definitions-signed and evaluates AlwaysOn/AlwaysOff/Targeting/UserClaims', async () => {
    const defs = [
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
    ]

    mockFetch.mockResolvedValue(httpJson(defs))

    const client = createTogglyClient({
      appKey: 'contract-app',
      environment: 'Production',
      baseUri: 'https://definitions.example.test',
      evaluationMode: 'local',
      refreshInterval: 0,
      enableLiveUpdates: false,
      verifySignatures: false,
    })
    await client.init()

    const calledUrl = String(mockFetch.mock.calls[0][0])
    expect(calledUrl).toContain('/definitions-signed/contract-app/Production')
    expect(calledUrl).not.toContain('/evaluated-signed/')
    expect(new URL(calledUrl).searchParams.get('u')).toBeNull()

    expect(await client.isFeatureOn('FlagOn')).toBe(true)
    expect(await client.isFeatureOn('FlagOff')).toBe(false)
    expect(await client.isFeatureOn('Targeted')).toBe(false)
    expect(
      await client.isFeatureOn('Targeted', undefined, undefined, { identity: 'alice' }),
    ).toBe(true)
    expect(await client.isFeatureOn('ClaimsGate')).toBe(false)
    expect(
      await client.isFeatureOn('ClaimsGate', undefined, undefined, {
        identity: 'bob',
        claims: { plan: 'pro' },
      }),
    ).toBe(true)
    expect(
      await client.isFeatureOn('PercentClosed', undefined, undefined, {
        identity: 'bob',
      }),
    ).toBe(false)
    expect(await client.evaluateFeatureGate(['FlagOn', 'FlagOff'], 'any')).toBe(true)
    expect(await client.evaluateFeatureGate(['FlagOn', 'FlagOff'], 'all')).toBe(false)

    client.destroy()
  })
})

describe('filter-parity golden fixtures via createTogglyClient (local)', () => {
  beforeEach(() => {
    mockFetch.mockReset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    delete (globalThis as { WebSocket?: unknown }).WebSocket
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  const fixtures = loadFixtures()

  it('loads the shared Wave 1 fixture set', () => {
    const ids = new Set(fixtures.map((f) => f.id))
    for (const required of [
      'browser-family-match',
      'browser-family-miss',
      'browser-language-match',
      'country-from-request',
      'country-from-cf-ipcountry',
      'device-type-match',
      'os-match',
      'user-claims-match',
      'user-claims-miss',
      'targeting-groups-match',
      'percentage-missing-fail-closed',
      'percentage-zero-fail-closed',
      'unknown-filter-fail-closed',
      'targeting-rollout-partial-anonymous',
    ]) {
      expect(ids.has(required), `missing fixture ${required}`).toBe(true)
    }
  })

  // Nuxt local eval uses @ops-ai/toggly-eval (fail-closed anonymous targeting).
  // Do not change evaluation to match node-core random anonymous bucketing.
  for (const fixture of fixtures) {
    it(`${fixture.id}: ${fixture.description}`, async () => {
      const def = {
        featureKey: fixture.featureKey,
        requirementType: fixture.requirementType,
        filters: fixture.filters,
      }
      mockFetch.mockResolvedValue(httpJson([def]))

      const client = createTogglyClient({
        appKey: 'parity-app',
        environment: 'Production',
        baseUri: 'https://definitions.example.test',
        evaluationMode: 'local',
        refreshInterval: 0,
        enableLiveUpdates: false,
        verifySignatures: false,
      })

      try {
        await client.init()
        const overrides = buildOverrides(fixture)
        const actual = await client.isFeatureOn(
          fixture.featureKey,
          undefined,
          undefined,
          overrides,
        )
        expect(actual).toBe(fixture.expected)
      } finally {
        client.destroy()
      }
    })
  }
})
