import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    passWithNoTests: true,
    // PGlite boots a PostgreSQL instance per test; CI runners can be slow at that.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
