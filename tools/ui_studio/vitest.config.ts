import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [],
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    testTimeout: 120_000,
    server: {
      deps: {
        external: [/[/\\]bin[/\\].*\.mjs$/],
      },
    },
  },
});
