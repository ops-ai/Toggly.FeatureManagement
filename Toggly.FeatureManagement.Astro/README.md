# Toggly Astro SDK

Feature flag management for Astro applications with support for SSR, SSG, and client-side rendering.

<p align="center">
  <a href="https://www.npmjs.com/package/@ops-ai/astro-feature-flags-toggly"><img src="https://img.shields.io/npm/v/@ops-ai/astro-feature-flags-toggly.svg" alt="npm version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <a href="https://docs.toggly.io"><img src="https://img.shields.io/badge/docs-docs.toggly.io-blue.svg" alt="Documentation"></a>
  <a href="https://toggly.io"><img src="https://img.shields.io/badge/website-toggly.io-0A66C2.svg" alt="Website"></a>
</p>


## Browser telemetry

The browser store owns one reporter shared by React, Vue, Svelte and native Astro
client components. It is enabled by default with an app key. Configure
`enableTelemetry`, `metricsBaseUrl` (default `https://metrics.toggly.io`) and
`telemetryFlushIntervalMs` (30000–60000 ms, default 45000) in the Astro integration
or `initTogglyClient()`.

```ts
import {
  recordUsage, recordView, incrementCounter, setGauge, flushTelemetry,
} from '@ops-ai/astro-feature-flags-toggly/client/store'

recordUsage('Checkout')
recordView('Checkout', 'control')
incrementCounter('orders', 2)
setGauge('cartSize', 3)
await flushTelemetry()
```

These methods are also exported by the React, Vue and Svelte entries. Usage/view
variants default to `enabled`; variant labels allow 1–64 ASCII letters, digits,
underscores or hyphens. Counter inputs are nonnegative integers; gauges retain
the latest finite nonnegative value. Each input value is at most 1,000,000.

Automatic checks record effective local/entity-gated leaves before negation,
retaining short circuit. Variant APIs and framework variant helpers report the
assigned variant only when enabled; denied assignments report `disabled`.
`getVariantValue()` delegates once. Subscribed computed atoms count actual
reevaluations; unchanged memoized reads and internal snapshots remain silent.
Hydration does not add synthetic checks, usage or views. Usage and views are
explicit application events.

### Separate browser and server categories

The integration accepts `browserEnableUsageTracking` and `browserEnableMetrics`
for its injected browser store. Omitted values inherit `enableUsageTracking`
and `enableMetrics`; explicit `true` or `false` overrides only the corresponding
browser category. Internal dev/build clients retain the shared server settings.
For example:

```ts
toggly({
  appKey: 'your-public-app-key',
  enableUsageTracking: false, // Trusted server usage stays disabled.
  browserEnableUsageTracking: true,
  browserEnableMetrics: true,
})
```

These two options belong to the Astro integration. Direct browser initialization
continues to use `enableUsageTracking` and `enableMetrics`. Request middleware
and independently created server clients keep their own configuration.

Set `enableTelemetry: false` to disable the browser reporter.
`enableUsageTracking: false` disables checks/usage/views; `enableMetrics: false`
disables app-level business metrics. Invalid intervals use the default. Invalid
collector URLs disable telemetry without changing evaluation; use absolute
HTTP(S) URLs without credentials, query or fragment. Browser payloads contain
app/environment, feature/variant counts and numeric metrics. A host-provided
`instanceId` is sent as `i`; otherwise configured `identity` is sent as `u`.
The server's default-off application setting controls acceptance of client-asserted
`u`. Groups, claims, entity data, timestamps and metric attribution remain excluded.
The SDK never mints tokens or uses Backend keys. With a nonblank `instanceId`,
definition requests use `?i=` and suppress user, groups and claims targeting.

Requests omit credentials and use native gzip when available. Buffers, timeout
and retries are bounded. Hidden/pagehide flushing uses plain keepalive requests.
Island unmount and Astro navigation detach island subscriptions while the shared
browser owner remains available to other islands. Call `destroyTogglyClient()`
when the application releases the browser client; it synchronously releases its
resources and initiates one bounded final flush. Reinitializing with another
app/environment or telemetry transport configuration cancels the previous owner
and discards its unsent events. Identical initialization is idempotent. Compatible
`initTogglyClient({...config, instanceId, identity, groups, claims})` calls update
attribution on the same reporter; `setIdentity()` and `clearIdentity()` keep their
synchronous signatures. Accepted events and retries retain their original `i`/`u`.

Astro caches definitions and their validator only in active browser memory.
Changing targeting context or response mode clears that pair before fetching;
failed new-context fetches use defaults rather than retired-user definitions.
Returning to a retired context fetches a full body. Cold starts remove legacy
persisted revision-only entries and never send an orphan validator. No persistent
body cache is introduced.

SSR/build imports create no frontend telemetry resources. The trusted server
client uploads usage to `api/usage/stats` and business metrics
(`measure` / `incrementCounter` / `observe`) to `api/metrics` when
`enableUsageTracking` / `enableMetrics` are on (default with an app key).
Set `systemMetrics: true` (default false, requires `enableMetrics`) for automatic
Node process metrics on the server client only.
Server `Feature.astro`,
SSG behavior, middleware and trusted server telemetry retain their existing
ownership and APIs.

## Features

- 🚀 **Native Astro Components** - Server-rendered `.astro` components for optimal performance
- 🏝️ **Island Architecture** - Client-side hydration with Astro islands
- ⚛️ **Framework Support** - React, Vue, and Svelte component wrappers
- 📄 **Page-Level Gating** - Control entire pages via frontmatter
- 🔄 **SSR & SSG Support** - Works seamlessly with both rendering modes
- 🎯 **User Targeting** - Identity-based feature rollouts
- ⚡ **Lightweight** - Minimal client bundle using nanostores (~300 bytes)
- 🔌 **Edge Ready** - Optional Cloudflare Worker integration

## Installation

```bash
npm install @ops-ai/astro-feature-flags-toggly
```

## Supported hosts

Astro 5, 6, and 7 are supported. Choose the Node runtime required by Astro and
its official framework/SSR adapters; the SDK does not raise the retained
Astro 5 runtime requirement. These packed-package hosts exercise production
SSR and SSG, middleware, page feature manifests, signed refresh, and hydrated
React, Vue, and Svelte islands:

| Astro | Node tested | Node adapter | React / Vue / Svelte integrations |
| --- | --- | --- | --- |
| 5.0.0 | 20.19.6 | 9.0.0 | 4.4.2 / 5.1.4 / 7.2.5 |
| 5.16.6 | 20.19.6 | 9.4.6 | 4.4.2 / 5.1.4 / 7.2.5 |
| 5.18.2 | 22.23.2 | 9.5.5 | 4.4.2 / 5.1.4 / 7.2.5 |
| 6.4.8 | 22.23.2 | 10.1.4 | 5.0.7 / 6.0.1 / 8.1.2 |
| 7.4.14 | 24.18.0 | 11.1.15 | 6.0.6 / 7.1.6 / 9.1.6 |

The React wrapper accepts `@nanostores/react` 1 and 2. Use version 1 for
Node 20 hosts; version 2 requires a compatible Node 22 or newer runtime.
The Vue wrapper uses `@nanostores/vue` 1. Svelte uses its native store
subscription contract directly with Nano Stores. Install the optional
framework and wrapper only when using that framework:

```bash
# React islands (use @nanostores/react@1 for Node 20)
npm install react react-dom @nanostores/react
# Vue islands
npm install vue @nanostores/vue
# Svelte islands
npm install svelte
```

The current Astro 7 React/Vue Vite plugins have a known mixed-development
[React Fast Refresh issue](https://github.com/vitejs/vite-plugin-vue/issues/798).
Combined production islands are verified; development on Astro 7 is verified
in separate React, Vue, and Svelte hosts until that upstream issue is fixed.

Pair each framework with its matching official Astro integration. The SDK's
`/react`, `/vue`, and `/svelte` entry points expose the framework helpers;
`.astro`, `.vue`, and `.svelte` components are compiled by the consuming host.

## Quick Start

### 1. Add the Integration

In your `astro.config.mjs`:

```javascript
import { defineConfig } from 'astro/config';
import togglyIntegration from '@ops-ai/astro-feature-flags-toggly/integration';

export default defineConfig({
  integrations: [
    togglyIntegration({
      appKey: process.env.TOGGLY_APP_KEY,
      environment: process.env.TOGGLY_ENVIRONMENT || 'Production',
      baseURI: 'https://client.toggly.io',
      flagDefaults: {
        // Fallback values when API is unavailable
        'example-feature': false,
      },
      isDebug: process.env.NODE_ENV === 'development',
    }),
  ],
});
```

### 2. Configure Middleware

Create or update `src/middleware.ts`:

```typescript
import { sequence } from 'astro:middleware';
import { createTogglyMiddleware } from '@ops-ai/astro-feature-flags-toggly';

const toggly = createTogglyMiddleware({
  appKey: import.meta.env.TOGGLY_APP_KEY,
  environment: import.meta.env.TOGGLY_ENVIRONMENT || 'Production',
});

export const onRequest = sequence(toggly);
```

### 3. Use the Feature Component

In your `.astro` files:

```astro
---
import Feature from '@ops-ai/astro-feature-flags-toggly/components/Feature.astro';
---

<Feature flag="new-dashboard">
  <h1>New Dashboard</h1>
  <p>This content is only visible when the feature is enabled</p>
</Feature>
```

## Usage

### Server-Side Components (Recommended)

Use the `Feature.astro` component for server-side evaluation (SSR/SSG):

```astro
---
import Feature from '@ops-ai/astro-feature-flags-toggly/components/Feature.astro';
---

<!-- Single flag -->
<Feature flag="beta-feature">
  <p>Beta content</p>
</Feature>

<!-- Multiple flags with 'all' requirement -->
<Feature flags={['feature1', 'feature2']}>
  <p>Both features must be enabled</p>
</Feature>

<!-- Multiple flags with 'any' requirement -->
<Feature flags={['feature1', 'feature2']} requirement="any">
  <p>At least one feature must be enabled</p>
</Feature>

<!-- On + off with negate (preferred over a fallback slot) -->
<Feature flag="premium-feature">
  <p>Premium content</p>
</Feature>
<Feature flag="premium-feature" negate={true}>
  <p>Upgrade to unlock this feature</p>
</Feature>

<!-- Negated only (show when disabled) -->
<Feature flag="old-feature" negate={true}>
  <p>This shows when the feature is OFF</p>
</Feature>
```

### Client-Side Components (Islands)

Use `FeatureClient.astro` for client-side evaluation with hydration:

```astro
---
import FeatureClient from '@ops-ai/astro-feature-flags-toggly/components/FeatureClient.astro';
---

<!-- Hydrate on page load -->
<FeatureClient flag="interactive-widget" client="load">
  <InteractiveWidget />
</FeatureClient>

<!-- Lazy hydration when visible -->
<FeatureClient flag="below-fold-content" client="visible">
  <HeavyComponent />
</FeatureClient>

<!-- Hydrate when browser is idle -->
<FeatureClient flag="non-critical-feature" client="idle">
  <NonCriticalContent />
</FeatureClient>
```

### Page-Level Gating

Control entire pages using frontmatter:

```astro
---
// src/pages/beta-feature.astro
x-feature: beta-feature
---

<html>
  <body>
    <h1>Beta Feature Page</h1>
    <p>This entire page is gated by the 'beta-feature' flag</p>
  </body>
</html>
```

During build, the integration generates a `toggly-page-features.json` manifest that can be used with a Cloudflare Worker for true edge enforcement (404s for disabled pages).

### React Integration

Use in React islands:

```tsx
// Component.tsx
import { Feature, useFeatureFlag } from '@ops-ai/astro-feature-flags-toggly/react';

// With component
export function Dashboard() {
  return (
    <Feature flag="new-dashboard">
      <NewDashboard />
    </Feature>
  );
}

// With hook
export function ConditionalContent() {
  const { enabled, isReady } = useFeatureFlag('premium-feature');

  if (!isReady) return <Loading />;
  if (!enabled) return <FreeTier />;
  return <PremiumTier />;
}
```

In your Astro file:

```astro
---
import Dashboard from '../components/Dashboard.tsx';
---

<Dashboard client:load />
```

### Vue Integration

```vue
<!-- Component.vue -->
<script setup>
import Feature from '@ops-ai/astro-feature-flags-toggly/vue/Feature.vue';
import { useFeatureFlag } from '@ops-ai/astro-feature-flags-toggly/vue';

const { enabled } = useFeatureFlag('new-feature');
</script>

<template>
  <Feature flag="beta-widget">
    <BetaWidget />
  </Feature>
  <Feature flag="beta-widget" :negate="true">
    <ComingSoon />
  </Feature>

  <div v-if="enabled">
    <p>Feature-controlled content</p>
  </div>
</template>
```

### Svelte Integration

```svelte
<!-- Component.svelte -->
<script>
import Feature from '@ops-ai/astro-feature-flags-toggly/svelte/Feature.svelte';
import { featureFlag } from '@ops-ai/astro-feature-flags-toggly/svelte';

const newDashboard = featureFlag('new-dashboard');
</script>

<Feature flag="beta-feature">
  <BetaContent />
</Feature>
<Feature flag="beta-feature" negate={true}>
  <RegularContent />
</Feature>

{#if $newDashboard}
  <NewDashboard />
{:else}
  <OldDashboard />
{/if}
```

## Configuration Options

```typescript
interface TogglyConfig {
  /** Base URI for the Toggly API (default: 'https://client.toggly.io') */
  baseURI?: string;
  
  /** Application key from Toggly */
  appKey?: string;
  
  /** Environment name (default: 'Production') */
  environment?: string;
  
  /** Default flag values to use when API is unavailable */
  flagDefaults?: Record<string, boolean>;
  
  /** Feature flags refresh interval in milliseconds (default: 180000 = 3 minutes) */
  featureFlagsRefreshInterval?: number;

  /**
   * When true (default), the browser client connects to the definitions WebSocket
   * for live flag updates. Set false to rely on polling only.
   */
  enableLiveUpdates?: boolean;
  
  /** Enable debug logging (default: false) */
  isDebug?: boolean;

  /**
   * When true (default), server `refreshFlags` / `getFlags` throw
   * `TogglyFetchError` if a definitions fetch fails and there is no prior
   * last-known-good cache. Fetch failures are always logged at error/warn
   * level even when `isDebug` is false. With a last-known-good cache, the
   * server still falls back to cached definitions (offline resilience).
   * Set `false` only if you intentionally want soft fail-closed to
   * `flagDefaults` / `{}` on cold-start fetch failures.
   */
  failOnFetchError?: boolean;
  
  /** Connection timeout in milliseconds (default: 5000) */
  connectTimeout?: number;
  
  /** Host-minted browser instance token; takes precedence over user targeting */
  instanceId?: string;
  /** User identity for targeting and optional client-asserted browser telemetry */
  identity?: string;
  
  /**
   * When true, all features are enabled during build time (SSG).
   * This is useful when you have an edge worker (like Cloudflare Worker) that
   * filters content based on feature flags at runtime.
   * During dev server, actual feature flags from the API are still used.
   * (default: false)
   */
  allFeaturesEnabledDuringBuild?: boolean;
}
```

## Build Mode for Edge Filtering

If you're using an edge worker (Cloudflare Worker, Vercel Edge, etc.) to filter content based on feature flags at runtime, you can enable all features during the static build:

```javascript
// astro.config.mjs
const isDev = process.env.NODE_ENV === 'development';
const isBuild = process.argv.includes('build');

export default defineConfig({
  integrations: [
    togglyIntegration({
      appKey: process.env.TOGGLY_APP_KEY,
      environment: process.env.TOGGLY_ENVIRONMENT || 'Production',
      baseURI: 'https://client.toggly.io',
      // Enable all features during production builds
      // Use actual feature flags during development
      allFeaturesEnabledDuringBuild: isBuild && !isDev,
      isDebug: isDev,
    }),
  ],
});
```

**Benefits:**
- **SEO**: All feature-flagged content is present in the static build for search engines
- **No broken links**: Features disabled during build won't cause broken internal links
- **Edge performance**: Static build generated once, edge worker does lightweight filtering
- **Dynamic control**: Toggle features at the edge without rebuilding
- **Dev experience**: See actual feature states during local development

**How it works:**
1. **Development** (`npm run dev`): Fetches actual feature flags from Toggly API
2. **Build** (`npm run build`): Builds static site with all features enabled
3. **Runtime** (Edge/CDN): Edge worker filters content based on current feature flag states

## SSR vs SSG Considerations

### SSR (Server-Side Rendering)

- Flags are fetched on each request
- Fresh flag values for every visitor
- Slightly slower initial page load
- Use `output: 'server'` in `astro.config.mjs`

```javascript
export default defineConfig({
  output: 'server',
  // ...
});
```

### SSG (Static Site Generation)

- Flags are fetched at build time
- Same flag values for all visitors
- Fastest possible page loads
- Requires rebuild to update flags
- Use client-side components for dynamic updates

```javascript
export default defineConfig({
  output: 'static',
  // ...
});
```

### Hybrid Approach

Use server components for critical gating and client components for non-critical features:

```astro
---
import Feature from '@ops-ai/astro-feature-flags-toggly/components/Feature.astro';
import FeatureClient from '@ops-ai/astro-feature-flags-toggly/components/FeatureClient.astro';
---

<!-- Critical feature - evaluated at build/request time -->
<Feature flag="access-control">
  <SecureContent />
</Feature>

<!-- Non-critical feature - evaluated on client -->
<FeatureClient flag="ui-enhancement" client="idle">
  <EnhancedUI />
</FeatureClient>
```

## Advanced Usage

### User Identity for Targeting

```typescript
// In middleware or component
import { setIdentity } from '@ops-ai/astro-feature-flags-toggly';

// Set user identity for targeting
setIdentity('user-123');

// Clear identity (e.g., on logout)
import { clearIdentity } from '@ops-ai/astro-feature-flags-toggly';
clearIdentity();
```

### Manual Flag Refresh

```typescript
import { refreshFlags } from '@ops-ai/astro-feature-flags-toggly';

// Manually refresh flags
await refreshFlags();
```

### Live updates (browser client)

Hydrated islands use the definitions WebSocket by default (`enableLiveUpdates: true`).
When connected, HTTP polling becomes a rare 20-minute fallback. Set
`enableLiveUpdates: false` to poll only.

**Server helpers (`TogglyServer` / middleware)** remain request-scoped with a TTL
cache — they do not hold a long-lived WebSocket. For long-lived Node processes
that need live sync, use `@ops-ai/toggly-node-core` (or another Node SDK) instead
of relying on Astro SSR helpers.

### Programmatic Flag Evaluation

In server-side code:

```typescript
const toggly = Astro.locals.toggly;

const isEnabled = await toggly.getFlag('feature-key');
const allFlags = await toggly.getFlags();
```

### Server fetch failures (SSG / cold start)

`TogglyServer` always logs definitions fetch failures (`console.error` /
`console.warn`), even when `isDebug` is false. When there is **no** prior
last-known-good cache (common at build time), `refreshFlags()` and
`getFlags()` **throw** `TogglyFetchError` by default so a bad or missing app
key cannot silently bake every flag as off. When a last-known-good cache
exists, the server keeps offline fallback to that cache and still logs.

`createTogglyMiddleware` defaults request-scoped clients to
`failOnFetchError: false` (soft fail-closed + always log) because those
clients have no cross-request cache; pass `failOnFetchError: true` to fail
the request on cold-start fetch errors. The middleware always `close()`s the
owned client, including when prefetch throws.

```typescript
import {
  createTogglyServerClient,
  TogglyFetchError,
} from '@ops-ai/astro-feature-flags-toggly'

const client = createTogglyServerClient({
  appKey: process.env.TOGGLY_APP_KEY,
  environment: process.env.TOGGLY_ENVIRONMENT || 'Production',
  // failOnFetchError: true is the default — omit unless you need soft fail-closed
})

try {
  await client.refreshFlags()
  const flags = await client.getFlags()
} catch (error) {
  if (error instanceof TogglyFetchError) {
    // Build should fail: do not publish gated HTML with empty flags
    throw error
  }
  throw error
}

// Opt into the pre-1.22 soft path only when intentional:
createTogglyServerClient({
  appKey: process.env.TOGGLY_APP_KEY,
  failOnFetchError: false,
  flagDefaults: { 'my-feature': false },
})
```

## Edge Enforcement (Optional)

For true enforcement at the edge (prevents page access even if client-side JS is disabled):

1. The integration generates `toggly-page-features.json` during build
2. Deploy a Cloudflare Worker that reads this manifest
3. The worker intercepts requests and returns 404 for disabled pages

See the [Cloudflare Worker integration guide](https://github.com/ops-ai/Toggly.CloudflareWorker) for setup instructions.

## TypeScript Support

Full TypeScript support is included:

```typescript
import type {
  TogglyConfig,
  Flags,
  TogglyClient,
  FeatureProps,
} from '@ops-ai/astro-feature-flags-toggly';

// Augmented Astro global
Astro.locals.toggly; // Typed as TogglyClient
```

## Best Practices

1. **Use Server Components When Possible** - Better performance, no client-side JavaScript
2. **Set Flag Defaults** - Always provide fallback values for offline scenarios
3. **Use Environment Variables** - Never hardcode credentials
4. **Enable Debug Mode in Development** - Helps troubleshoot issues
5. **Cache Appropriately** - Adjust `featureFlagsRefreshInterval` based on your needs
6. **Provide User Identity** - Required for targeting and consistent rollouts
7. **Consider SSR vs SSG** - Choose based on how dynamic your flags need to be
8. **Use Page-Level Gating** - For entire pages, use frontmatter instead of wrapping all content

## Troubleshooting

### Flags not loading

1. Check that the integration is properly configured in `astro.config.mjs`
2. Verify `appKey` and `environment` are correct
3. Check server logs for `[Toggly Server] Error fetching flags:` (always logged;
   `isDebug` is not required)
4. For SSG/build, ensure `refreshFlags()` / `getFlags()` errors are not swallowed
   by the host — default `failOnFetchError: true` throws `TogglyFetchError` when
   there is no last-known-good cache
5. Enable debug mode for verbose success-path logs: `isDebug: true`

### TypeScript errors

Make sure you have the necessary dependencies:

```bash
npm install -D @types/node astro
```

### Client components not hydrating

Ensure you're using the correct hydration directive:

```astro
<FeatureClient flag="test" client="load">
  <!-- content -->
</FeatureClient>
```

### Middleware not working

Verify middleware is properly configured in `src/middleware.ts` and exported as `onRequest`.

## Examples

Check the `examples/` directory for complete working examples:

- Basic Astro + Toggly setup
- SSR with feature flags
- SSG with client-side updates
- React/Vue/Svelte islands

## License

MIT

## Support

- [Documentation](https://docs.toggly.io)
- [GitHub Issues](https://github.com/ops-ai/Toggly.FeatureManagement/issues)
- [Discord Community](https://discord.gg/toggly)

## Related

- [@ops-ai/toggly-docusaurus-plugin](https://www.npmjs.com/package/@ops-ai/toggly-docusaurus-plugin) - Docusaurus integration
- [@ops-ai/react-feature-flags-toggly](https://www.npmjs.com/package/@ops-ai/react-feature-flags-toggly) - React SDK
- [@ops-ai/feature-flags-toggly](https://www.npmjs.com/package/@ops-ai/feature-flags-toggly) - Vanilla JavaScript SDK

## Extensibility with Hooks

Toggly provides a powerful hooks system that allows you to extend SDK functionality by hooking into feature flag lifecycle events. This is perfect for integrating with analytics, monitoring tools, or implementing custom behaviors.

### What are Hooks?

Hooks let you execute custom code at specific points in the feature flag evaluation lifecycle:

- **beforeEvaluation**: Called before a feature flag is evaluated
- **afterEvaluation**: Called after a feature flag is evaluated (with the result)
- **beforeIdentify**: Called before user identity is set or cleared
- **afterIdentify**: Called after user identity is set or cleared
- **afterRefresh**: Called after feature definitions are refreshed from Toggly

### Creating a Hook

```typescript
import type { Hook } from '@ops-ai/toggly-hooks-types';

const myAnalyticsHook: Hook = {
  getMetadata: () => ({
    name: 'MyAnalyticsHook',
    version: '1.0.0'
  }),
  
  afterEvaluation: async (data) => {
    // Send to analytics
    analytics.track('Feature Flag Evaluated', {
      feature: data.featureKey,
      enabled: data.result
    });
  }
};
```

### Registering Hooks

**During initialization in astro.config:**

```typescript
// astro.config.mjs
import { defineConfig } from 'astro/config';
import toggly from '@ops-ai/astro-feature-flags-toggly';

export default defineConfig({
  integrations: [
    toggly({
      appKey: 'your-app-key',
      environment: 'your-environment-name',
      hooks: [myAnalyticsHook]
    })
  ]
});
```

**At runtime (client-side):**

```typescript
import { togglyStore } from '@ops-ai/astro-feature-flags-toggly/client';
import { get } from 'svelte/store';

const store = get(togglyStore);

// Add a hook
store.hookExecutor.addHook(myAnalyticsHook);

// Remove a hook
store.hookExecutor.removeHook(myAnalyticsHook);
```

### Common Use Cases

**Analytics Integration:**
```typescript
const clarityHook: Hook = {
  getMetadata: () => ({ name: 'Microsoft Clarity', version: '1.0.0' }),
  afterEvaluation: async (data) => {
    if (typeof clarity !== 'undefined') {
      clarity('event', `FeatureFlag:${data.featureKey}`);
    }
  }
};
```

**Debug Logging:**
```typescript
const debugHook: Hook = {
  getMetadata: () => ({ name: 'DebugLogger', version: '1.0.0' }),
  afterEvaluation: async (data) => {
    if (import.meta.env.DEV) {
      console.debug('[Toggly]', data.featureKey, '=', data.result);
    }
  }
};
```

## Entity context

Pass the page entity on each `getFlag` / `evaluateGate` call. User identity is separate from entity context. Register mappers with `registerContext` locally — this client does not PUT entity schemas.

Entity gates fail closed without context. Edge and middleware paths that flatten defs to booleans collapse gated flags to `false`. See [Entity & page context](https://docs.toggly.io/docs/core-concepts/entity-context).

```ts
toggly.registerContext('Product', (product) => ({
  kind: 'Product',
  key: String(product.id),
  attributes: { Category: product.category },
}));

const enabled = await toggly.getFlag('NewBadge', false, product, 'Product');
```

## Related SDKs

- [@ops-ai/react-feature-flags-toggly](https://www.npmjs.com/package/@ops-ai/react-feature-flags-toggly) - React SDK
- [@ops-ai/feature-flags-toggly](https://www.npmjs.com/package/@ops-ai/feature-flags-toggly) - Vanilla JavaScript SDK


