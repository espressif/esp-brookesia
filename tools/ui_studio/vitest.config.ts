import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [],
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    testTimeout: 120_000,
    // Browser tests cold-start the Studio UI and WASM kernel before async state settles;
    // Vitest's 1s poll default is too tight on slow CI runners.
    expect: {
      poll: {
        timeout: 10_000,
      },
    },
    server: {
      deps: {
        external: [/[/\\]bin[/\\].*\.mjs$/],
      },
    },
  },
});
