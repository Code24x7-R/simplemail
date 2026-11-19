import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['out/**', 'dist/**', 'node_modules/**', 'coverage/**', 'test-results/**', 'playwright-report/**', 'release/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      parserOptions: { ecmaVersion: 2022, sourceType: 'module' }
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-console': 'off'
    }
  },
  {
    // ARCH-01: shared/ must stay pure TypeScript.
    files: ['src/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'electron', message: 'shared/ must not import electron (ARCH-01).' },
            { name: 'fs', message: 'shared/ must not import fs; inject an interface (ARCH-01).' },
            { name: 'node:fs', message: 'shared/ must not import fs; inject an interface (ARCH-01).' },
            { name: 'node:fs/promises', message: 'shared/ must not import fs; inject an interface (ARCH-01).' },
            { name: 'node:child_process', message: 'shared/ must stay pure (ARCH-01).' }
          ],
          patterns: [{ group: ['electron/*'], message: 'shared/ must not import electron (ARCH-01).' }]
        }
      ],
      'no-restricted-globals': ['error', { name: 'window', message: 'shared/ must not use window (ARCH-01).' }]
    }
  },
  {
    // HTML-04: single injection point. No React raw HTML sinks anywhere.
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'React', property: 'dangerouslySetInnerHTML', message: 'Use SafeMessageHtml (HTML-04).' },
        { object: 'ReactDOM', property: 'createPortal', message: 'Not needed; viewer is sandboxed.' }
      ]
    }
  },
  {
    // Control-character regexes are intentional: they strip invisible characters
    // from URLs and filenames and parse -delimited SASL payloads.
    files: [
      'src/shared/html/sanitize.ts',
      'src/shared/mail/attachments.ts',
      'src/main/demo/mock-imap.ts',
      'src/shared/mail/folders.ts'
    ],
    rules: { 'no-control-regex': 'off' }
  },
  {
    files: ['scripts/**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { require: 'readonly', module: 'readonly', process: 'readonly', console: 'readonly', __dirname: 'readonly' }
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' }
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      sourceType: 'module',
      globals: { process: 'readonly', console: 'readonly' }
    }
  },
  { files: ['tests/**/*.{ts,tsx}'], rules: { '@typescript-eslint/no-non-null-assertion': 'off' } }
)
