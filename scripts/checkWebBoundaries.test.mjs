import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = join(
  repoRoot,
  'apps/web/eslint-fixtures/web-boundaries/forbidden.tsx',
);

test('web eslint rejects convex/react and styled-components imports', () => {
  const result = spawnSync(
    'pnpm',
    [
      '--filter',
      '@synac/web',
      'exec',
      'eslint',
      '--no-ignore',
      'eslint-fixtures/web-boundaries/forbidden.tsx',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: process.env,
    },
  );
  assert.notEqual(result.status, 0, 'eslint must fail on the fixture');
  const out = `${result.stdout}\n${result.stderr}`;
  assert.match(out, /convex\/react/);
  assert.match(out, /styled-components|CSS Modules/);
  assert.match(out, /ConvexHttpClient|server-first/);
});
