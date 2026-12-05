import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

import { synacWebBoundaryRules } from './eslint.boundaries.mjs';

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
    // Lint only from `pnpm test:web-boundaries`; keep package `lint` clean.
    // Kept outside `src/` so Next typecheck / Vercel build never see it.
    'eslint-fixtures/**',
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
      ...synacWebBoundaryRules,
    },
  },
]);

export default eslintConfig;
