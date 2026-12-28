import { defineConfig } from 'vitest/config';
import solid from 'vite-plugin-solid';
export default defineConfig({
  test: {
    projects: [
      {
        resolve: {
          alias: { 'solid-js': 'solid-js2' },
          conditions: ['browser'],
        },
        test: {
          name: 'solid2',
          setupFiles: ['tests/setup.ts'],
          environment: 'jsdom',
          include: ['tests/solid2.test.ts'],
        },
      },
      {
        plugins: [solid()],
        test: {
          name: 'browser',
          setupFiles: ['tests/setup.ts'],
          environment: 'jsdom',
          include: ['tests/*.test.ts', 'tests/*.test.tsx'],
          exclude: [
            'tests/solid2.test.ts',
            'tests/server.test.ts',
            'tests/server-*.test.ts',
            'tests/native-ssr.test.tsx',
          ],
        },
      },
      {
        plugins: [solid({ ssr: true })],
        resolve: { conditions: ['node'] },
        test: {
          name: 'server',
          environment: 'node',
          include: ['tests/server.test.ts', 'tests/server-*.test.ts', 'tests/native-ssr.test.tsx'],
        },
      },
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.{ts,tsx}'],
      thresholds: { statements: 91, branches: 91, functions: 91, lines: 91 },
    },
  },
});
