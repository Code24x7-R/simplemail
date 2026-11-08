import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const sharedAlias = { '@shared': resolve('src/shared') }

export default defineConfig({
  main: {
    // cheerio ships ESM-only builds that must be bundled for the CJS-ish main output.
    plugins: [externalizeDepsPlugin({ exclude: ['cheerio'] })],
    resolve: { alias: { ...sharedAlias, '@main': resolve('src/main') } },
    build: {
      target: 'node22',
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          'pst-worker': resolve('src/main/pst/pst-worker.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: sharedAlias },
    build: {
      rollupOptions: {
        output: { format: 'cjs', entryFileNames: 'index.cjs' }
      }
    }
  },
  renderer: {
    publicDir: resolve('public'),
    plugins: [react(), tailwindcss()],
    resolve: { alias: { ...sharedAlias, '@renderer': resolve('src/renderer/src') } }
  }
})
