/**
 * Web-only import bans. Stack/guardrail prose used to restate these.
 */
export const synacWebBoundaryRules = {
  'no-restricted-imports': [
    'error',
    {
      paths: [
        {
          name: 'convex/react',
          message:
            'SynAc is server-first: read Convex through apps/web/src/lib/convex.ts (ConvexHttpClient), not client hooks from convex/react.',
        },
        {
          name: 'tailwindcss',
          message:
            'CSS Modules only. Put styles in a *.module.css file and tokens in apps/web/src/app/globals.css.',
        },
        {
          name: 'styled-components',
          message:
            'CSS Modules only. Put styles in a *.module.css file and tokens in apps/web/src/app/globals.css.',
        },
      ],
      patterns: [
        {
          group: ['tailwindcss/*', 'styled-components/*', '@emotion/*'],
          message:
            'CSS Modules only. Put styles in a *.module.css file and tokens in apps/web/src/app/globals.css.',
        },
        {
          group: ['convex/react/*'],
          message:
            'SynAc is server-first: read Convex through apps/web/src/lib/convex.ts (ConvexHttpClient), not client hooks from convex/react.',
        },
      ],
    },
  ],
};
