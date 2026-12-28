import assert from 'node:assert/strict';
import { createSignal, flush } from 'solid-js';
import { Feature, TogglyProvider, useFeatureFlag } from '@ops-ai/solid-feature-flags-toggly/solid2';

const [active, setActive] = createSignal(true);
let requests = 0;
const app = () =>
  TogglyProvider({
    config: {
      appKey: 'app',
      enableTelemetry: false,
      enableLiveUpdates: false,
      refreshInterval: 0,
      fetch: async () => {
        requests++;
        throw new Error('offline');
      },
    },
    get snapshot() {
      return {
        source: 'signed',
        expose: ['dashboard'],
        definitions: { dashboard: active() },
        context: {},
      };
    },
    get children() {
      const enabled = useFeatureFlag('dashboard');
      return Feature({
        feature: 'dashboard',
        get children() {
          return enabled() ? 'enabled' : 'unexpected';
        },
      });
    },
  });

if (process.argv[2] === 'server') {
  const { renderToString } = await import('@solidjs/web');
  const { createTogglyRequest } = await import('@ops-ai/solid-feature-flags-toggly/server');
  assert.equal(typeof createTogglyRequest, 'function');
  assert.match(await renderToString(app), /enabled/);
  assert.equal(requests, 0);
} else {
  const { JSDOM } = await import('jsdom');
  const { window } = new JSDOM('<main></main>');
  Object.assign(globalThis, { window, document: window.document, Node: window.Node });
  const { render } = await import('@solidjs/web');
  const root = document.querySelector('main');
  const dispose = render(app, root);
  try {
    await new Promise((resolve) => setImmediate(resolve));
    flush();
    assert.equal(root.textContent, 'enabled');
    assert.equal(requests, 1);
    setActive(false);
    await new Promise((resolve) => setImmediate(resolve));
    flush();
    assert.equal(root.textContent, '');
    assert.equal(requests, 2);
  } finally {
    dispose();
    window.close();
  }
}
