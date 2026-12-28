/**
 * Public client entry-point flag evaluation against the Toggly
 * evaluated-signed / evaluated-variants-signed API contract (mocked HTTP).
 *
 * Asserts createToggly / useFeatureFlag / useVariant / getVariantValue through
 * the Nuxt client composables — real evaluation, not build-only checks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useFeatureFlag } from '../src/composables/useFeatureFlag'
import { useFeatureGate } from '../src/composables/useFeatureGate'
import { useVariant } from '../src/composables/useVariant'
import {
  createToggly,
  provideToggly,
  resetToggly,
} from '../src/composables/useToggly'
import { TOGGLY_INJECTION_KEY } from '../src/types'

const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

vi.stubGlobal('localStorage', {
  getItem: vi.fn(() => null),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  clear: vi.fn(),
})

let providedValue: unknown = null
vi.mock('vue', async () => {
  const actual = await vi.importActual<typeof import('vue')>('vue')
  return {
    ...actual,
    inject: vi.fn((key) => {
      if (key === TOGGLY_INJECTION_KEY) {
        return providedValue
      }
      return undefined
    }),
    provide: vi.fn((key, value) => {
      if (key === TOGGLY_INJECTION_KEY) {
        providedValue = value
      }
    }),
    onMounted: vi.fn((cb) => cb()),
  }
})

function createMockResponse(data: unknown, status = 200) {
  const bodyText = typeof data === 'string' ? data : JSON.stringify(data)
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    text: async () => bodyText,
    json: async () => (typeof data === 'string' ? JSON.parse(data) : data),
    headers: { get: () => null },
  }
}

describe('evaluated-signed API contract evaluation (Nuxt client)', () => {
  beforeEach(() => {
    mockFetch.mockReset()
    resetToggly()
    providedValue = null
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    resetToggly()
    vi.restoreAllMocks()
  })

  it('fetches evaluated-signed and evaluates through createToggly public APIs', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ defs: { FlagOn: true, FlagOff: false } }),
    )

    const toggly = createToggly({
      appKey: 'contract-app',
      environment: 'Production',
      baseUri: 'https://definitions.example.test',
      identity: 'alice',
      enableLiveUpdates: false,
      enableTelemetry: false,
      persistFeatures: false,
      verifySignatures: false,
    })
    await toggly.init()

    const calledUrl = String(mockFetch.mock.calls[0][0])
    expect(calledUrl).toContain('/evaluated-signed/contract-app/Production')
    expect(calledUrl).not.toContain('/definitions-signed/')
    expect(new URL(calledUrl).searchParams.get('u')).toBe('alice')

    expect(await toggly.isFeatureOn('FlagOn')).toBe(true)
    expect(await toggly.isFeatureOff('FlagOff')).toBe(true)
    expect(await toggly.isFeatureOn('Missing')).toBe(false)
    expect(await toggly.evaluateFeatureGate(['FlagOn', 'FlagOff'], 'any')).toBe(true)
    expect(await toggly.evaluateFeatureGate(['FlagOn', 'FlagOff'], 'all')).toBe(false)
  })

  it('fetches evaluated-variants-signed and exposes typed getters via createToggly', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({
        defs: {
          FlagOn: { enabled: true, variant: 'blue', configurationValue: 'payload' },
          FlagOff: { enabled: false, variant: 'control' },
        },
      }),
    )

    const toggly = createToggly({
      appKey: 'contract-app',
      environment: 'Production',
      baseUri: 'https://definitions.example.test',
      enableVariants: true,
      enableLiveUpdates: false,
      enableTelemetry: false,
      persistFeatures: false,
      verifySignatures: false,
    })
    await toggly.init()

    expect(String(mockFetch.mock.calls[0][0])).toContain(
      '/evaluated-variants-signed/contract-app/Production',
    )
    expect(await toggly.isFeatureOn('FlagOn')).toBe(true)
    expect(toggly.getVariant('FlagOn')).toEqual({
      name: 'blue',
      configurationValue: 'payload',
    })
    expect(toggly.getVariantValue('FlagOn')).toBe('payload')
    expect(
      toggly.getVariantValue('FlagOn', (v): v is string => typeof v === 'string'),
    ).toBe('payload')
    expect(
      toggly.getVariantValue('FlagOn', (v): v is number => typeof v === 'number'),
    ).toBeNull()
  })

  it('drives useFeatureFlag / useFeatureGate / useVariant from evaluated defs', async () => {
    mockFetch.mockResolvedValue(
      createMockResponse({
        defs: {
          FlagOn: { enabled: true, variant: 'blue', configurationValue: 'payload' },
          FlagOff: { enabled: false, variant: 'control' },
        },
      }),
    )

    const toggly = createToggly({
      appKey: 'contract-app',
      environment: 'Production',
      baseUri: 'https://definitions.example.test',
      enableVariants: true,
      enableLiveUpdates: false,
      enableTelemetry: false,
      persistFeatures: false,
      verifySignatures: false,
    })
    provideToggly(toggly)
    await toggly.init()

    const flag = useFeatureFlag('FlagOn')
    const gate = useFeatureGate(['FlagOn', 'FlagOff'], 'any')
    const variant = useVariant('FlagOn')

    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(flag.isEnabled.value).toBe(true)
    expect(gate.isEnabled.value).toBe(true)
    expect(variant.variant.value).toEqual({
      name: 'blue',
      configurationValue: 'payload',
    })
    expect(variant.variantValue.value).toBe('payload')
  })
})
