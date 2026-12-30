import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src/client'),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: [
      'src/**/*.test.{ts,tsx}',
      'tests/unit/**/*.test.{ts,tsx}',
      'tests/host/**/*.test.{ts,js}',
      'tests/scripts/**/*.test.{js,mjs}',
    ],
    css: false,
    restoreMocks: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.{ts,tsx,js}'],
      exclude: [
        'src/**/*.d.ts',
        'src/**/*.stories.{ts,tsx}',
        // Storybook-only harness/story modules are verified by the Storybook build + traversal.
        'src/client/stories/**',
        // Vendored bilalgursen/liquid-glass engine (MIT) is copied verbatim and not our code.
        'src/client/components/liquid-glass/**',
        // Standalone preview bootstrap; exercised by Playwright instead of unit tests.
        'src/client/dev/**',
        // Type-only contract (the single runtime class is covered through API errors).
        'src/client/types.ts',
        // Pure demo data used by previews/tests; exercised via MockStoryPilotApi tests.
        'src/client/lib/fixtures.ts',
      ],
      thresholds: {
        lines: 95,
        statements: 95,
        functions: 95,
        branches: 90,
      },
    },
  },
});
