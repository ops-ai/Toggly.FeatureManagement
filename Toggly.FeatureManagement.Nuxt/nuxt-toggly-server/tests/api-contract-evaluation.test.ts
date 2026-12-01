/**
 * Server entry-point flag evaluation against the Toggly definitions-signed
 * contract (mocked HTTP) plus shared docs/filter-parity golden fixtures.
 *
 * Exercises initServerToggly / isServerFeatureOn / getServerVariantValue —
 * real local filter evaluation, not stubs or build-only checks.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getServerVariant,
  getServerVariantValue,
  initServerToggly,
  isServerFeatureOn,
  resetServerToggly,
} from '../src/server-client'
import type { FeatureCheckOptions } from '../src/feature-check'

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
 * Map fixture context into server FeatureCheckOptions. initServerToggly mints
 * a sticky UUID when config identity is omitted; empty-context fixtures must
 * pass explicit `identity: ''` so isServerFeatureOn stays anonymous (fail-closed
 * for partial Targeting rollout) instead of inheriting that minted UUID.
 */
function buildOptions(fixture: ParityFixture): FeatureCheckOptions {
  const base = fixture.context ?? {}
  if (!fixture.httpHeaders) {
    return {
      ...base,
      identity: base.identity ?? '',
    }
  }
  return {
    ...base,
    identity: base.identity ?? '',
    headers: fixture.httpHeaders,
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

describe('Toggly API contract — server definitions-signed evaluation', () => {
  beforeEach(() => {
    mockFetch.mockReset()
    resetServerToggly()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    delete (globalThis as { WebSocket?: unknown }).WebSocket
  })

  afterEach(() => {
    resetServerToggly()
    vi.restoreAllMocks()
  })

  it('GETs definitions-signed and evaluates through isServerFeatureOn', async () => {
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
    ]

    mockFetch.mockResolvedValue(httpJson(defs))

    await initServerToggly({
      appKey: 'contract-app',
      environment: 'Production',
      baseUri: 'https://definitions.example.test',
      enableLiveUpdates: false,
      verifySignatures: false,
    })

    const calledUrl = String(mockFetch.mock.calls[0][0])
    expect(calledUrl).toContain('/definitions-signed/contract-app/Production')
    expect(calledUrl).not.toContain('/evaluated-signed/')
    expect(new URL(calledUrl).searchParams.get('u')).toBeNull()

    expect(await isServerFeatureOn('FlagOn')).toBe(true)
    expect(await isServerFeatureOn('FlagOff')).toBe(false)
    expect(await isServerFeatureOn('Targeted')).toBe(false)
    expect(await isServerFeatureOn('Targeted', 'alice')).toBe(true)
    expect(await isServerFeatureOn('ClaimsGate')).toBe(false)
    expect(
      await isServerFeatureOn('ClaimsGate', {
        identity: 'bob',
        claims: { plan: 'pro' },
      }),
    ).toBe(true)
  })

  it('exposes variants through getServerVariant / getServerVariantValue when enabled', async () => {
    mockFetch.mockResolvedValueOnce(
      httpJson({
        defs: {
          FlagOn: { enabled: true, variant: 'blue', configurationValue: 7 },
          FlagOff: { enabled: false, variant: 'control' },
        },
      }),
    )

    await initServerToggly({
      appKey: 'contract-app',
      environment: 'Production',
      baseUri: 'https://definitions.example.test',
      enableVariants: true,
      enableLiveUpdates: false,
      verifySignatures: false,
    })

    const calledUrl = String(mockFetch.mock.calls[0][0])
    expect(calledUrl).toContain('/evaluated-variants-signed/contract-app/Production')

    expect(await isServerFeatureOn('FlagOn')).toBe(true)
    expect(getServerVariant('FlagOn')).toEqual({
      name: 'blue',
      configurationValue: 7,
    })
    expect(getServerVariantValue('FlagOn')).toBe(7)
    expect(
      getServerVariantValue('FlagOn', (v): v is number => typeof v === 'number'),
    ).toBe(7)
    expect(
      getServerVariantValue('FlagOn', (v): v is string => typeof v === 'string'),
    ).toBeNull()
    expect(getServerVariant('FlagOff')).toBeNull()
  })
})

describe('filter-parity golden fixtures via isServerFeatureOn', () => {
  beforeEach(() => {
    mockFetch.mockReset()
    resetServerToggly()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    delete (globalThis as { WebSocket?: unknown }).WebSocket
  })

  afterEach(() => {
    resetServerToggly()
    vi.restoreAllMocks()
  })

  const fixtures = loadFixtures()

  // Server defaults to definitions-signed + toggly-eval (fail-closed anonymous).
  for (const fixture of fixtures) {
    it(`${fixture.id}: ${fixture.description}`, async () => {
      const def = {
        featureKey: fixture.featureKey,
        requirementType: fixture.requirementType,
        filters: fixture.filters,
      }
      mockFetch.mockResolvedValue(httpJson([def]))

      await initServerToggly({
        appKey: 'parity-app',
        environment: 'Production',
        baseUri: 'https://definitions.example.test',
        enableLiveUpdates: false,
        verifySignatures: false,
      })

      const actual = await isServerFeatureOn(fixture.featureKey, buildOptions(fixture))
      expect(actual).toBe(fixture.expected)
    })
  }
})
