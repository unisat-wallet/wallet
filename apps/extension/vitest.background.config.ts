import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  root: __dirname,
  test: {
    environment: 'node',
    include: ['src/background/**/*.test.ts']
  },
  resolve: {
    // Mirrors the "@/*" path mapping in tsconfig.json so background tests can
    // import (and mock) modules that use the "@/..." alias, e.g. install.ts.
    alias: {
      '@': resolve(__dirname, './src')
    }
  }
});
