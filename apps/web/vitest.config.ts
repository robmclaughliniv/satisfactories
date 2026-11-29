import { defineConfig } from 'vitest/config';

// Unit tests for app modules that don't need a browser (GeoJSON builders, formatters).
// Browser flows are Playwright (`pnpm test:e2e`).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
