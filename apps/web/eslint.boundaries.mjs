/**
 * Web-only import bans. Stack/guardrail prose used to restate these.
 */
const cssModulesMessage =
  'CSS Modules only. Put styles in a *.module.css file and tokens in apps/web/src/app/globals.css.';
const convexMessage =
  'SynAc is server-first: read Convex through apps/web/src/lib/convex.ts (ConvexHttpClient), not client hooks from convex/react.';

const bannedExact = [
  { name: 'convex/react', message: convexMessage },
  { name: 'tailwindcss', message: cssModulesMessage },
  { name: 'styled-components', message: cssModulesMessage },
  { name: '@tailwindcss/postcss', message: cssModulesMessage },
];

/** @type {import('eslint').Linter.RulesRecord} */
export const synacWebBoundaryRules = {
  'no-restricted-imports': [
    'error',
    {
      paths: bannedExact,
      patterns: [
        {
          group: [
            'tailwindcss/*',
            'styled-components/*',
            '@emotion/*',
            '@tailwindcss/*',
          ],
          message: cssModulesMessage,
        },
        {
          group: ['convex/react/*'],
          message: convexMessage,
        },
      ],
    },
  ],
  // no-restricted-imports does not cover CommonJS require() or dynamic import().
  'no-restricted-syntax': [
    'error',
    ...bannedExact.flatMap(({ name, message }) => [
      {
        selector: `CallExpression[callee.name='require'][arguments.0.value='${name}']`,
        message: `Do not require('${name}'). ${message}`,
      },
      {
        selector: `ImportExpression[source.value='${name}']`,
        message: `Do not dynamic-import('${name}'). ${message}`,
      },
    ]),
  ],
};
