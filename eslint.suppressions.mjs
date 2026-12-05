/**
 * Shared TypeScript-suppression bans for root, apps/web, and apps/e2e.
 * AGENTS used to restate these in prose; the lint is the rule.
 */
const neverMessage =
  'Do not use `as never` or `<never>…`. Narrow with a type guard, a typed API, or a real union member instead of suppressing.';

export const synacSuppressionRules = {
  // Ban every @ts-* directive that hides errors. `true` means disallow.
  '@typescript-eslint/ban-ts-comment': [
    'error',
    {
      'ts-expect-error': true,
      'ts-ignore': true,
      'ts-nocheck': true,
      'ts-check': false,
    },
  ],
  '@typescript-eslint/no-explicit-any': 'error',
  'no-restricted-syntax': [
    'error',
    {
      selector: "TSAsExpression[typeAnnotation.type='TSNeverKeyword']",
      message: neverMessage,
    },
    {
      selector: "TSTypeAssertion[typeAnnotation.type='TSNeverKeyword']",
      message: neverMessage,
    },
  ],
};
