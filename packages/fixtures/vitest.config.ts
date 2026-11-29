import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Full-save imports (Track 2 onward) can take a while on local saves.
    testTimeout: 120_000,
  },
});
