/**
 * Public-entry flag evaluation against the Toggly evaluated-signed /
 * evaluated-variants-signed API contract (mocked HTTP with realistic payloads).
 *
 * Asserts isFeatureOn / useFeatureFlag / useVariant behavior through the
 * public hooks — not build-only smoke.
 */

import React from 'react';
import { render, waitFor, act } from '@testing-library/react';
import { MemoryStorage } from '@ops-ai/react-native-toggly-core';
import { TogglyProvider } from '../src/components/TogglyProvider';
import { useToggly } from '../src/hooks/useToggly';
import { useFeatureFlag, useFeatureGate } from '../src/hooks/useFeatureFlag';
import { useVariant } from '../src/hooks/useVariant';

type HookApi = {
  toggly: ReturnType<typeof useToggly>;
  flagOn: ReturnType<typeof useFeatureFlag>;
  flagOff: ReturnType<typeof useFeatureFlag>;
  gate: ReturnType<typeof useFeatureGate>;
  variantOn: ReturnType<typeof useVariant>;
  variantOff: ReturnType<typeof useVariant>;
};

function jsonResponse(body: unknown, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  };
}

function ContractProbe({ onReady }: { onReady: (api: HookApi) => void }) {
  const toggly = useToggly();
  const flagOn = useFeatureFlag('FlagOn');
  const flagOff = useFeatureFlag('FlagOff');
  const gate = useFeatureGate(['FlagOn', 'FlagOff'], { requirement: 'any' });
  const variantOn = useVariant('FlagOn');
  const variantOff = useVariant('FlagOff');
  React.useEffect(() => {
    onReady({ toggly, flagOn, flagOff, gate, variantOn, variantOff });
  });
  return (
    <span>
      {flagOn.isLoading ? 'loading' : flagOn.isEnabled ? 'ON' : 'OFF'}/
      {flagOff.isEnabled ? 'ON' : 'OFF'}/
      {gate.isEnabled ? 'GATE' : 'NOGATE'}/
      {variantOn?.name ?? 'novar'}
    </span>
  );
}

describe('evaluated-signed API contract evaluation', () => {
  let api: HookApi | undefined;

  beforeEach(() => {
    api = undefined;
    (fetch as jest.Mock).mockReset();
  });

  it('fetches evaluated-signed and evaluates through public hooks', async () => {
    (fetch as jest.Mock).mockImplementation(async (input: string) => {
      expect(String(input)).toContain('/evaluated-signed/contract-app/Production');
      expect(String(input)).not.toContain('/evaluated-variants-signed/');
      const url = new URL(String(input));
      expect(url.searchParams.get('u')).toBe('alice');
      expect(url.searchParams.getAll('g')).toEqual(['staff']);
      expect(url.searchParams.get('claim.plan')).toBe('pro');
      return jsonResponse({ defs: { FlagOn: true, FlagOff: false } });
    });

    const storage = new MemoryStorage();
    const view = render(
      <TogglyProvider
        appKey="contract-app"
        environment="Production"
        baseURI="https://definitions.example.test"
        identity="alice"
        groups={['staff']}
        claims={{ plan: 'pro' }}
        enableLiveUpdates={false}
        enableTelemetry={false}
        refreshInterval={0}
        storage={storage}
      >
        <ContractProbe onReady={next => { api = next; }} />
      </TogglyProvider>
    );

    await waitFor(() => expect(api?.toggly.isReady).toBe(true));
    await waitFor(() => expect(api?.flagOn.isLoading).toBe(false));

    expect(await api!.toggly.isFeatureOn('FlagOn')).toBe(true);
    expect(await api!.toggly.isFeatureOn('FlagOff')).toBe(false);
    expect(await api!.toggly.isFeatureOn('Missing')).toBe(false);
    expect(api!.flagOn.isEnabled).toBe(true);
    expect(api!.flagOff.isEnabled).toBe(false);
    expect(api!.gate.isEnabled).toBe(true);
    expect(view.getByText(/ON\/OFF\/GATE/)).toBeTruthy();

    const calledUrl = String((fetch as jest.Mock).mock.calls[0][0]);
    expect(calledUrl).toContain('/evaluated-signed/contract-app/Production');
    view.unmount();
  });

  it('accepts flat evaluated-signed FeatureFlags body (no defs wrapper)', async () => {
    (fetch as jest.Mock).mockResolvedValueOnce(jsonResponse({ FlagOn: true, FlagOff: false }));

    const view = render(
      <TogglyProvider
        appKey="contract-app"
        environment="Production"
        baseURI="https://definitions.example.test"
        enableLiveUpdates={false}
        enableTelemetry={false}
        refreshInterval={0}
        storage={new MemoryStorage()}
      >
        <ContractProbe onReady={next => { api = next; }} />
      </TogglyProvider>
    );

    await waitFor(() => expect(api?.flagOn.isLoading).toBe(false));
    expect(await api!.toggly.isFeatureOn('FlagOn')).toBe(true);
    expect(await api!.toggly.isFeatureOn('FlagOff')).toBe(false);
    expect(api!.flagOn.isEnabled).toBe(true);
    expect(api!.flagOff.isEnabled).toBe(false);
    view.unmount();
  });

  it('fetches evaluated-variants-signed and exposes variants via public hooks', async () => {
    (fetch as jest.Mock).mockImplementation(async (input: string) => {
      expect(String(input)).toContain('/evaluated-variants-signed/contract-app/Production');
      return jsonResponse({
        defs: {
          FlagOn: { enabled: true, variant: 'blue', configurationValue: 7 },
          FlagOff: { enabled: false, variant: 'control' },
        },
      });
    });

    const view = render(
      <TogglyProvider
        appKey="contract-app"
        environment="Production"
        baseURI="https://definitions.example.test"
        enableLiveUpdates={false}
        enableTelemetry={false}
        refreshInterval={0}
        enableVariants
        storage={new MemoryStorage()}
      >
        <ContractProbe onReady={next => { api = next; }} />
      </TogglyProvider>
    );

    await waitFor(() => expect(api?.toggly.isReady).toBe(true));
    await waitFor(() => expect(api?.flagOn.isLoading).toBe(false));

    expect(await api!.toggly.isFeatureOn('FlagOn')).toBe(true);
    expect(await api!.toggly.isFeatureOn('FlagOff')).toBe(false);
    expect(api!.toggly.getVariant('FlagOn')).toEqual({ name: 'blue', configurationValue: 7 });
    expect(api!.toggly.getVariantValue('FlagOn')).toBe(7);
    expect(api!.variantOn).toEqual({ name: 'blue', configurationValue: 7 });
    expect(api!.variantOff).toBeNull();
    expect(view.getByText(/ON\/OFF\/GATE\/blue/)).toBeTruthy();
    view.unmount();
  });

  it('refreshes hook state when evaluated-signed payload changes', async () => {
    (fetch as jest.Mock)
      .mockResolvedValueOnce(jsonResponse({ defs: { FlagOn: true, FlagOff: false } }))
      .mockResolvedValueOnce(jsonResponse({ defs: { FlagOn: false, FlagOff: true } }));

    const view = render(
      <TogglyProvider
        appKey="contract-app"
        environment="Production"
        baseURI="https://definitions.example.test"
        enableLiveUpdates={false}
        enableTelemetry={false}
        refreshInterval={0}
        storage={new MemoryStorage()}
      >
        <ContractProbe onReady={next => { api = next; }} />
      </TogglyProvider>
    );

    await waitFor(() => expect(api?.flagOn.isEnabled).toBe(true));
    await act(async () => {
      await api!.flagOn.refresh();
    });
    await waitFor(() => expect(api?.flagOn.isEnabled).toBe(false));
    expect(api!.flagOff.isEnabled).toBe(true);
    expect(await api!.toggly.isFeatureOn('FlagOn')).toBe(false);
    expect((fetch as jest.Mock).mock.calls).toHaveLength(2);
    view.unmount();
  });
});
