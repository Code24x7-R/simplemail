import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@main': resolve(__dirname, 'src/main'),
      '@renderer': resolve(__dirname, 'src/renderer/src')
    }
  },
  esbuild: { jsx: 'automatic' },
  test: {
    setupFiles: ['tests/component/setup.ts'],
    include: ['tests/unit/**/*.test.ts', 'tests/component/**/*.test.tsx'],
    environment: 'node',
    globals: false,
    testTimeout: 20000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      include: ['src/shared/**/*.ts'],
      exclude: ['src/shared/**/*.d.ts', 'src/shared/index.ts'],
      thresholds: { lines: 70, functions: 70, branches: 60, statements: 70 }
    }
  }
})
