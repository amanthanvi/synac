import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '.next/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
  ]),
  {
    rules: {
      // This config composes eslint-config-next rather than the root config,
      // so the root's unused-vars policy does not reach apps/web. Keep the two
      // in sync: `_`-prefixed bindings are deliberately unused.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          name: 'next/link',
          importNames: ['default'],
          message:
            'Use Link from @/components/ui/Link, which turns prefetching off.',
        },
      ],
    },
  },
  {
    files: ['src/components/ui/Link.tsx'],
    rules: { 'no-restricted-imports': 'off' },
  },
]);

export default eslintConfig;
