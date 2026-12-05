import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = join(
  repoRoot,
  'tools/content/src/fixtures/ts-suppressions/forbidden.ts',
);

test('eslint rejects @ts-expect-error and as never (AGENTS ban that used to be prose-only)', () => {
  // Pass the fixture path with `--no-ignore` so the shared ignore that keeps
  // `pnpm lint` green does not hide the deliberate violation.
  const result = spawnSync(
    'pnpm',
    ['exec', 'eslint', '--no-ignore', fixture],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: process.env,
    },
  );
  assert.notEqual(result.status, 0, 'eslint must fail on the fixture');
  const out = `${result.stdout}\n${result.stderr}`;
  assert.match(out, /@ts-expect-error/);
  assert.match(out, /as never/);
});
