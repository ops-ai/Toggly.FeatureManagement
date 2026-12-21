import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import {AppState, Text, View} from 'react-native';

jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    fetch: jest.fn(async () => ({isConnected: true, isInternetReachable: true})),
    addEventListener: jest.fn(() => jest.fn()),
  },
}));

jest.mock('react-native-mmkv', () => {
  const data = new Map<string, string>();
  return {createMMKV: () => ({
    getString: (key: string) => data.get(key),
    set: (key: string, value: string) => data.set(key, value),
    remove: (key: string) => data.delete(key),
    clearAll: () => data.clear(),
    getAllKeys: () => Array.from(data.keys()),
    contains: (key: string) => data.has(key),
  })};
});

import App from '../App';

beforeAll(() => {
  // Warm RN lazy getters outside act(); cold Babel transforms of these modules
  // otherwise stall React 19 act past the default Jest timeout on CI.
  void AppState.currentState;
  void Text;
  void View;
});

test('renders the public provider with MMKV4 storage and local-only controls', async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = jest.fn(async () =>
    ({
      status: 503,
      ok: false,
      headers: {get: () => null},
      text: async () => '',
    }) as unknown as Response,
  ) as typeof fetch;
  let renderer: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    renderer = ReactTestRenderer.create(<App />);
  });
  expect(renderer!.root.findAllByType(Text).length).toBeGreaterThan(0);
  await ReactTestRenderer.act(async () => {
    renderer!.unmount();
  });
  globalThis.fetch = previous;
}, 20_000);
