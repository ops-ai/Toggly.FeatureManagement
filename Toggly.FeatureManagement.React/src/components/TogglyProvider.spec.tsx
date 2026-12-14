import React, { useContext } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import createTogglyProvider from './TogglyProvider';
import { context } from '../contexts/toggly.context';
import { useFeatureFlag } from '../hooks/useFeatureFlag';

// Mock fetch for API-based tests
const mockFetch = jest.fn();
(global as any).fetch = mockFetch;

describe('createTogglyProvider', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should return a Provider component', async () => {
    const TogglyProvider = await createTogglyProvider({
      featureDefaults: { F1: true },
    });

    expect(TogglyProvider).toBeDefined();
    expect(typeof TogglyProvider).toBe('function');
  });

  it('should render children', async () => {
    const TogglyProvider = await createTogglyProvider({
      featureDefaults: { F1: true },
    });

    render(
      <TogglyProvider>
        <span data-testid="child">Hello</span>
      </TogglyProvider>
    );

    expect(screen.getByTestId('child')).toBeInTheDocument();
    expect(screen.getByText('Hello')).toBeInTheDocument();
  });

  it('disposes the owner after the last unmount', async () => {
    const TogglyProvider = await createTogglyProvider({
      featureDefaults: { F1: true },
    });
    const { unmount } = render(
      <TogglyProvider>
        <span data-testid="child">Hello</span>
      </TogglyProvider>
    );

    unmount();
    await Promise.resolve();
    expect(screen.queryByTestId('child')).not.toBeInTheDocument();
  });

  it('should provide Toggly service via context', async () => {
    const TogglyProvider = await createTogglyProvider({
      featureDefaults: { F1: true },
    });

    // Component that reads context
    function ContextReader() {
      const ctx = useContext(context);
      return (
        <span data-testid="ctx">
          {ctx.toggly ? 'has-service' : 'no-service'}
        </span>
      );
    }

    render(
      <TogglyProvider>
        <ContextReader />
      </TogglyProvider>
    );

    expect(screen.getByTestId('ctx')).toHaveTextContent('has-service');
  });

  it('should create Toggly with given config', async () => {
    const TogglyProvider = await createTogglyProvider({
      featureDefaults: { TestFlag: true },
    });

    function FlagChecker() {
      const ctx = useContext(context);
      const [result, setResult] = React.useState<boolean | null>(null);

      React.useEffect(() => {
        if (ctx.toggly) {
          ctx.toggly.isFeatureOn('TestFlag').then(setResult);
        }
      }, [ctx.toggly]);

      return <span data-testid="flag">{result === null ? 'loading' : String(result)}</span>;
    }

    render(
      <TogglyProvider>
        <FlagChecker />
      </TogglyProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('flag')).toHaveTextContent('true');
    });
  });

  it('should create Toggly with showFeatureDuringEvaluation', async () => {
    const TogglyProvider = await createTogglyProvider({
      featureDefaults: { F1: true },
      showFeatureDuringEvaluation: true,
    });

    function EvalChecker() {
      const ctx = useContext(context);
      return (
        <span data-testid="eval">
          {ctx.toggly?.shouldShowFeatureDuringEvaluation ? 'true' : 'false'}
        </span>
      );
    }

    render(
      <TogglyProvider>
        <EvalChecker />
      </TogglyProvider>
    );

    expect(screen.getByTestId('eval')).toHaveTextContent('true');
  });

  it('should work with API-based config', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
        status: 200,
        statusText: 'OK',
        json: () => Promise.resolve({ ApiFlag: true }),
        text: () => Promise.resolve(JSON.stringify({ ApiFlag: true })),
    });

    const TogglyProvider = await createTogglyProvider({
      enableTelemetry: false, appKey: 'test-key',
      environment: 'Production',
    });

    function ApiChecker() {
      const ctx = useContext(context);
      const [result, setResult] = React.useState<boolean | null>(null);

      React.useEffect(() => {
        if (ctx.toggly) {
          ctx.toggly.isFeatureOn('ApiFlag').then(setResult);
        }
      }, [ctx.toggly]);

      return <span data-testid="api">{result === null ? 'loading' : String(result)}</span>;
    }

    render(
      <TogglyProvider>
        <ApiChecker />
      </TogglyProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('api')).toHaveTextContent('true');
    });
  });

  it('evaluates flags from a mocked evaluated-signed definitions payload through provider hooks', async () => {
    const payload = {
      defs: {
        NewCheckout: true,
        LegacyBanner: false,
      },
    };
    mockFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toContain('/evaluated-signed/');
      expect(url).toContain('provider-hooks-key');
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { get: () => null },
        json: async () => payload,
        text: async () => JSON.stringify(payload),
      };
    });

    const TogglyProvider = await createTogglyProvider({
      enableTelemetry: false,
      appKey: 'provider-hooks-key',
      environment: 'Production',
      enableLiveUpdates: false,
      persistCache: false,
      featureDefaults: { NewCheckout: false, LegacyBanner: true },
    });

    function FlagProbe({ featureKey }: { featureKey: string }) {
      const { isEnabled, isLoading } = useFeatureFlag(featureKey);
      return (
        <span data-testid={featureKey}>
          {isLoading ? 'loading' : isEnabled ? 'on' : 'off'}
        </span>
      );
    }

    render(
      <TogglyProvider>
        <FlagProbe featureKey="NewCheckout" />
        <FlagProbe featureKey="LegacyBanner" />
      </TogglyProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('NewCheckout')).toHaveTextContent('on');
      expect(screen.getByTestId('LegacyBanner')).toHaveTextContent('off');
    });
    expect(mockFetch).toHaveBeenCalled();
  });
});
