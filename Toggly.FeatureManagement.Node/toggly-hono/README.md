# @ops-ai/toggly-hono

Toggly feature flags Hono middleware

## Install

Use Hono 4 with Node.js 22 or later, or Hono 5 with Node.js 22.12 or later.
Install the middleware alongside your existing Hono application.

```bash
npm install @ops-ai/toggly-hono
```

Both majors use the same middleware and feature gates.

```ts
import { Hono } from 'hono'
import { featureGate, togglyMiddleware } from '@ops-ai/toggly-hono'

const app = new Hono()
app.use('*', togglyMiddleware({ appKey: 'YOUR_APP_KEY' }))
app.get('/preview', featureGate({ featureKey: 'Preview' }), (c) => c.text('Preview enabled'))
```

## Documentation

- [docs.toggly.io](https://docs.toggly.io)
- SDK catalog: [root README](../../README.md)

## License

[MIT](LICENSE) — see also the [repository LICENSE](https://github.com/ops-ai/Toggly.FeatureManagement/blob/develop/LICENSE).

## Issues

Use the [structured issue templates](https://github.com/ops-ai/Toggly.FeatureManagement/issues/new/choose).
