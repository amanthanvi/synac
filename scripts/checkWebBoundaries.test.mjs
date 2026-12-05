import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

import { findCssFrameworkProblems } from './checkCssFrameworkImports.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const webRoot = join(repoRoot, 'apps/web');
const fixture = join(
  webRoot,
  'eslint-fixtures/web-boundaries/forbidden.tsx',
);

function eslintCli() {
  const pkgJson = require.resolve('eslint/package.json', { paths: [webRoot] });
  return join(dirname(pkgJson), 'bin', 'eslint.js');
}

test('web eslint rejects convex/react and styled-components imports', () => {
  const result = spawnSync(
    process.execPath,
    [eslintCli(), '--no-ignore', fixture],
    {
      cwd: webRoot,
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

test('CSS scanner rejects Tailwind @import / @tailwind directives', () => {
  const dir = mkdtempSync(join(tmpdir(), 'css-framework-'));
  try {
    writeFileSync(
      join(dir, 'bad.css'),
      "@import 'tailwindcss';\n@tailwind base;\n",
    );
    const problems = findCssFrameworkProblems(dir);
    assert.equal(problems.length, 2);
    assert.match(problems[0] ?? '', /tailwindcss|Tailwind|CSS Modules/);
    assert.match(problems[1] ?? '', /@tailwind|CSS Modules/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('apps/web CSS tree has no framework directives', () => {
  assert.deepEqual(findCssFrameworkProblems(webRoot), []);
});
