import { createRequire } from 'node:module'
import { defineConfig } from 'vite'
import { configDefaults } from 'vitest/config'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { resolve } from 'path'

// Vitest loads the package ESM build, which still uses require('crypto') on Node.
// Point tests at the published CJS entry (same npm package, not monorepo source).
const require = createRequire(import.meta.url)

export default defineConfig({
  plugins: [
    svelte({
      compilerOptions: {
        customElement: false
      }
    })
  ],
  resolve: {
    conditions: ['browser'],
    alias: {
      '@ops-ai/toggly-signed-defs': require.resolve('@ops-ai/toggly-signed-defs'),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.spec.ts'],
    exclude: [...configDefaults.exclude, '**/smoke*.test.ts', '**/smoke*.spec.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts', 'src/**/*.svelte'],
      exclude: [
        'src/**/*.spec.ts',
        'src/__tests__/**',
        'src/**/index.ts',
        'src/**/*.types.ts',
        'src/utils/createToggly.ts',
      ],
      thresholds: {
        statements: 90,
        branches: 84,
        functions: 90,
        lines: 90
      }
    }
  },
  build: {
    lib: {
      entry: resolve(__dirname, 'src/index.ts'),
      name: 'SvelteFeatureFlagsToggly',
      formats: ['es', 'cjs'],
      // Emit `.es.js` so package.json `module` / `exports["."].import` resolve under Node ESM.
      // Keep `.cjs` (not `.cjs.js`) to match `main` / `exports["."].require`.
      fileName: (format) =>
        `svelte-feature-flags-toggly.${format === 'es' ? 'es.js' : 'cjs'}`
    },
    rollupOptions: {
      external: [
        'svelte',
        'svelte/store',
        '@ops-ai/toggly-hooks-types',
        '@ops-ai/toggly-client-telemetry',
        '@ops-ai/toggly-client-telemetry/browser',
        '@ops-ai/toggly-local-gates',
        '@ops-ai/toggly-signed-defs',
      ],
      output: {
        globals: {
          svelte: 'Svelte',
          'svelte/store': 'SvelteStore'
        },
        // Preserve module structure for Svelte components
        preserveModules: false
      }
    }
  }
})
