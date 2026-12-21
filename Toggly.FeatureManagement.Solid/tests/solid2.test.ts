import { afterEach, expect, it, vi } from 'vitest';
import { createRoot, createEffect, createSignal, flatten, flush } from 'solid-js';
import {
  createToggly,
  TogglyProvider,
  Feature,
  useFeatureFlag,
  useFeatureFlags,
  useToggly,
  useVariant,
  type Toggly,
  type TogglySnapshot,
} from '../src/solid2.js';

const owners = new Set<() => void>();
const owned = <T>(fn: () => T) =>
  createRoot((dispose) => {
    owners.add(dispose);
    return fn();
  });
afterEach(() => {
  for (const dispose of owners) dispose();
  owners.clear();
});

const snapshot = (on: boolean): TogglySnapshot => ({
  context: { instanceId: 'session' },
  source: 'signed',
  definitions: {
    on,
    hidden: true,
    checkout: {
      requirement: 'all',
      rules: [{ property: 'Vip', op: 'eq', value: 'true', type: 'boolean' }],
    },
  },
  expose: ['on', 'checkout'],
});

it('requires an owner and a provider', () => {
  expect(() => createToggly()).toThrow('Solid owner');
  expect(() => owned(() => useToggly())).toThrow('TogglyProvider');
});

it('projects public snapshots and tracks provider navigation, entity and key changes', () => {
  const [on, setOn] = createSignal(true);
  const [vip, setVip] = createSignal(false);
  const [key, setKey] = createSignal('on');
  let toggly!: Toggly;
  let read!: () => boolean;
  let flags!: ReturnType<typeof useFeatureFlags>;
  let variant!: ReturnType<typeof useVariant>;
  const entity = () => ({ kind: 'Order', key: '1', attributes: { Vip: vip() } });
  const visible = vi.fn(() => 'visible');
  const output = owned(() =>
    TogglyProvider({
      get snapshot() {
        return snapshot(on());
      },
      get children() {
        toggly = useToggly();
        read = useFeatureFlag(key, entity);
        flags = useFeatureFlags();
        variant = useVariant('on');
        return Feature({
          feature: ['on', 'checkout'],
          get entity() {
            return entity();
          },
          get children() {
            return visible();
          },
        });
      },
    }),
  );
  flush();
  owned(() =>
    createEffect(
      () => [flatten(output), read(), flags(), variant()],
      () => {},
    ),
  );
  flush();
  expect(variant()).toBeNull();
  expect(flags()).not.toHaveProperty('hidden');
  expect(read()).toBe(true);
  expect(visible).not.toHaveBeenCalled();
  setKey('checkout');
  flush();
  expect(read()).toBe(false);
  setVip(true);
  flush();
  expect(read()).toBe(true);
  expect(flatten(output)).toBe('visible');
  expect(visible).toHaveBeenCalledTimes(1);
  setOn(false);
  flush();
  expect(flags().on).toBe(false);
  expect(toggly.evaluate(['on'])).toBe(false);
  expect(flatten(output)).toBeFalsy();
});

it('reports errors, recovers flags and aborts pending transport on disposal', async () => {
  let signal: AbortSignal | undefined;
  const fetcher = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response('{"on":true}'))
    .mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          signal = init!.signal!;
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
  let dispose!: () => void;
  const toggly = createRoot((d) => {
    dispose = d;
    return createToggly({
      appKey: 'test',
      verifySignatures: false,
      enableTelemetry: false,
      enableLiveUpdates: false,
      refreshInterval: 0,
      fetch: fetcher,
    });
  });
  flush();
  await vi.waitFor(() => expect(toggly.error()?.message).toBe('offline'));
  expect(toggly.loading()).toBe(false);
  await toggly.client.refresh();
  flush();
  expect(toggly.flags().on).toBe(true);
  expect(toggly.error()).toBeUndefined();
  const pending = toggly.client.refresh();
  flush();
  expect(toggly.loading()).toBe(true);
  dispose();
  expect(signal?.aborted).toBe(true);
  await pending;
  toggly.hydrate(snapshot(false));
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('stops a disposed owner before startup and never exposes a mismatched snapshot', () => {
  const fetcher = vi.fn();
  createRoot((dispose) => {
    const t = createToggly(
      { appKey: 'app', enableTelemetry: false, fetch: fetcher, instanceId: 'other' },
      snapshot(true),
    );
    expect(t.flags()).toEqual({});
    dispose();
  });
  flush();
  expect(fetcher).not.toHaveBeenCalled();
});

it('does not create children after a diagnostic synchronously disposes the owner', () => {
  const children = vi.fn(() => 'retired');
  const fetch = vi.fn();
  const result = createRoot((dispose) =>
    TogglyProvider({
      config: {
        appKey: 'test',
        telemetryFlushIntervalMs: -1,
        onTelemetryDiagnostic: () => dispose(),
        fetch,
      },
      get children() {
        return children();
      },
    }),
  );
  flush();
  expect(result).toBeNull();
  expect(children).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps loading content and the two branches mutually exclusive', async () => {
  let resolve!: (r: Response) => void;
  const fetch = () =>
    new Promise<Response>((r) => {
      resolve = r;
    });
  let rendered: unknown;
  const child = vi.fn(() => 'off');
  owned(() => {
    const output = TogglyProvider({
      config: {
        appKey: 'test',
        enableTelemetry: false,
        verifySignatures: false,
        enableLiveUpdates: false,
        refreshInterval: 0,
        fetch,
      },
      get children() {
        return Feature({
          feature: 'on',
          negate: true,
          loading: 'pending',
          get children() {
            return child();
          },
        });
      },
    });
    createEffect(
      () => flatten(output),
      (next) => {
        rendered = next;
      },
    );
  });
  flush();
  expect(rendered).toBe('pending');
  expect(child).not.toHaveBeenCalled();
  resolve(new Response('{"on":false}'));
  await vi.waitFor(() => expect(rendered).toBe('off'));
  expect(child).toHaveBeenCalledTimes(1);
});

it('tracks variant values through refresh and a reactive key', async () => {
  const [key, setKey] = createSignal('on');
  let t!: Toggly;
  let observed: unknown;
  owned(() => {
    const output = TogglyProvider({
      config: {
        appKey: 'app',
        enableTelemetry: false,
        enableVariants: true,
        verifySignatures: false,
        enableLiveUpdates: false,
        refreshInterval: 0,
        fetch: async () =>
          new Response(
            JSON.stringify({ on: { enabled: true, variant: 'blue', configurationValue: 42 } }),
          ),
      },
      get children() {
        t = useToggly();
        const variant = useVariant(key);
        createEffect(variant, (next) => {
          observed = next;
        });
        return null;
      },
    });
    createEffect(
      () => flatten(output),
      () => {},
    );
  });
  flush();
  await vi.waitFor(() => expect(observed).toEqual({ name: 'blue', configurationValue: 42 }));
  expect(t.getVariantValue('on', (v): v is number => typeof v === 'number')).toBe(42);
  setKey('missing');
  flush();
  expect(observed).toBeNull();
});
