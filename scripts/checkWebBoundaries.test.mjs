import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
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

const FORBIDDEN_TS = `import { useQuery } from 'convex/react';
import styled from 'styled-components';
export const Probe = styled.div\`color: red;\`;
export function ClientConvex() {
  return useQuery;
}
`;

const FORBIDDEN_REQUIRE = `const hooks = require('convex/react');
const tw = require('@tailwindcss/postcss');
export const x = hooks;
export const y = tw;
`;

function eslintCli() {
  const pkgJson = require.resolve('eslint/package.json', { paths: [webRoot] });
  return join(dirname(pkgJson), 'bin', 'eslint.js');
}

/**
 * @param {string} file
 * @param {string} source
 * @param {(file: string) => void} run
 */
function withProbe(file, source, run) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
  try {
    run(file);
  } finally {
    rmSync(file, { force: true });
  }
}

/**
 * @param {string} file
 */
function runWebEslint(file) {
  return spawnSync(
    process.execPath,
    [eslintCli(), '--no-ignore', file],
    {
      cwd: webRoot,
      encoding: 'utf8',
      env: process.env,
    },
  );
}

test('web eslint rejects convex/react and styled-components imports', () => {
  const file = join(webRoot, 'src/lib/tmp-forbidden-boundaries.tsx');
  withProbe(file, FORBIDDEN_TS, (probe) => {
    const result = runWebEslint(probe);
    assert.notEqual(result.status, 0, 'eslint must fail on the probe');
    const out = `${result.stdout}\n${result.stderr}`;
    assert.match(out, /convex\/react/);
    assert.match(out, /styled-components|CSS Modules/);
    assert.match(out, /ConvexHttpClient|server-first/);
  });
});

test('web eslint rejects require() of banned packages', () => {
  const file = join(webRoot, 'src/lib/tmp-forbidden-require.ts');
  withProbe(file, FORBIDDEN_REQUIRE, (probe) => {
    const result = runWebEslint(probe);
    assert.notEqual(result.status, 0, 'eslint must fail on require probes');
    const out = `${result.stdout}\n${result.stderr}`;
    assert.match(out, /require\('convex\/react'\)|convex\/react/);
    assert.match(out, /@tailwindcss\/postcss|CSS Modules/);
  });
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
