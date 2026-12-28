import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildDefinitionFetchHeaders,
  SDK_HEADER_ID,
  SDK_HEADER_VERSION,
  usesSdkCustomHeaders,
} from './sdk-identity';

describe('sdk-identity', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('preserves Accept and adds SDK attribution headers', () => {
    const headers = buildDefinitionFetchHeaders({ Accept: 'application/json' });
    expect(headers.Accept).toBe('application/json');
    expect(headers[SDK_HEADER_ID] ?? headers['User-Agent']).toMatch(/client-core/);
  });

  it('uses custom headers for React Native runtimes', () => {
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    expect(usesSdkCustomHeaders()).toBe(true);
    const headers = buildDefinitionFetchHeaders({ Accept: 'application/json' });
    expect(headers[SDK_HEADER_ID]).toBe('client-core');
    expect(headers[SDK_HEADER_VERSION]).toMatch(/^\d+\.\d+\.\d+/);
    expect(headers['User-Agent']).toBeUndefined();
  });
});
