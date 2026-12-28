import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TogglyServer } from '../server/toggly-server.js';
import { clearRegisteredContexts } from '@ops-ai/toggly-hooks-types';
import type { FeatureDefinitionModel } from '@ops-ai/toggly-eval';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const entityGated: FeatureDefinitionModel = {
  featureKey: 'EntityGated',
  requirementType: 'Any',
  contextRequirementType: 'All',
  filters: [
    {
      name: 'ContextProperty',
      parameters: {
        Property: 'BirthDate',
        Operator: 'gt',
        Value: '2026-01-01',
        ValueType: 'datetime',
      },
    },
    { name: 'AlwaysOn', parameters: {} },
  ],
};

const definitionsPayload: FeatureDefinitionModel[] = [
  { featureKey: 'PlainOn', filters: [{ name: 'AlwaysOn', parameters: {} }] },
  { featureKey: 'PlainOff', filters: [{ name: 'AlwaysOff', parameters: {} }] },
  entityGated,
];

const orderContext = {
  kind: 'Order',
  key: '1',
  attributes: { BirthDate: '2026-06-15T00:00:00Z' },
};

function createMockResponse(body: unknown) {
  const bodyText = JSON.stringify(body);
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    text: () => Promise.resolve(bodyText),
    json: () => Promise.resolve(body),
  };
}

function createServer() {
  mockFetch.mockResolvedValueOnce(createMockResponse(definitionsPayload));
  return new TogglyServer({
    appKey: 'test-key',
    environment: 'Production',
    enableUsageTracking: false,
  });
}

describe('Entity context evaluation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearRegisteredContexts();
  });

  afterEach(() => {
    clearRegisteredContexts();
  });

  it('leaves plain booleans unchanged without context', async () => {
    const server = createServer();
    await expect(server.getFlag('PlainOn')).resolves.toBe(true);
    await expect(server.getFlag('PlainOff')).resolves.toBe(false);
  });

  it('fails closed for entity gates without context', async () => {
    const server = createServer();
    await expect(server.getFlag('EntityGated')).resolves.toBe(false);
  });

  it('evaluates entity gates with matching attributes', async () => {
    const server = createServer();
    await expect(server.getFlag('EntityGated', false, orderContext)).resolves.toBe(true);
    await expect(server.evaluateGate(['EntityGated'], 'all', false, orderContext)).resolves.toBe(true);
    await expect(server.evaluateGate(['EntityGated'])).resolves.toBe(false);
  });

  it('fails closed when a mapped entity is missing the rule attribute', async () => {
    const server = createServer();
    server.registerContext<{ id: string }>('Order', (order) => ({
      kind: 'Order',
      key: order.id,
      attributes: {},
    }));
    await expect(server.getFlag('EntityGated', false, { id: '9' }, 'Order')).resolves.toBe(false);
  });

  it('evaluates entity gates via registerContext mapper', async () => {
    const server = createServer();
    server.registerContext<{ id: string; birthDate: string }>('Order', (order) => ({
      kind: 'Order',
      key: order.id,
      attributes: { BirthDate: order.birthDate },
    }));

    await expect(
      server.getFlag('EntityGated', false, { id: '7', birthDate: '2026-06-15T00:00:00Z' }, 'Order'),
    ).resolves.toBe(true);
    await expect(
      server.getFlag('EntityGated', false, { id: '8', birthDate: '2020-01-01T00:00:00Z' }, 'Order'),
    ).resolves.toBe(false);
  });
});
