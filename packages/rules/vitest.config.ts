import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Fixture runs parse whole saves; Rob's local saves can take a while.
    testTimeout: 120_000,
  },
});
