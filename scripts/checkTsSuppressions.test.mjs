import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

const FORBIDDEN_SOURCE = `// @ts-expect-error intentional probe of a past-allowed suppression
export const coerced: string = 1;
export const viaNever = 1 as never;
export const viaAngle = <never>1;
`;

/**
 * Resolve the ESLint CLI through Node so Windows `.cmd` shims are not required.
 * @param {string} fromDir
 */
function eslintCli(fromDir) {
  const pkgJson = require.resolve('eslint/package.json', { paths: [fromDir] });
  return join(dirname(pkgJson), 'bin', 'eslint.js');
}

/**
 * @param {{ cwd: string, file: string, extraArgs?: string[] }} opts
 */
function runEslint({ cwd, file, extraArgs = [] }) {
  return spawnSync(
    process.execPath,
    [eslintCli(cwd), ...extraArgs, file],
    {
      cwd,
      encoding: 'utf8',
      env: process.env,
    },
  );
}

/**
 * Write a probe under a package path covered by that package's tsconfig, then
 * delete it after the assertion so the ban is never committed.
 * @param {string} file
 */
function withProbe(file, run) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, FORBIDDEN_SOURCE);
  try {
    run(file);
  } finally {
    rmSync(file, { force: true });
  }
}

function assertSuppressionDiagnostics(result, label) {
  assert.notEqual(result.status, 0, `${label} eslint must fail on the probe`);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.match(out, /@ts-expect-error/);
  assert.match(out, /as never|never/);
}

test('root eslint rejects @ts-expect-error, as never, and <never>', () => {
  const file = join(
    repoRoot,
    'tools/content/src/tmp-forbidden-suppressions.ts',
  );
  withProbe(file, (probe) => {
    const result = runEslint({
      cwd: repoRoot,
      file: probe,
      extraArgs: ['--no-ignore'],
    });
    assertSuppressionDiagnostics(result, 'root');
  });
});

test('apps/web eslint rejects the same suppressions', () => {
  const webRoot = join(repoRoot, 'apps/web');
  const file = join(webRoot, 'src/lib/tmp-forbidden-suppressions.ts');
  withProbe(file, (probe) => {
    const result = runEslint({
      cwd: webRoot,
      file: probe,
      extraArgs: ['--no-ignore'],
    });
    assertSuppressionDiagnostics(result, 'web');
  });
});

test('apps/e2e eslint rejects the same suppressions', () => {
  const e2eRoot = join(repoRoot, 'apps/e2e');
  const file = join(e2eRoot, 'tests/tmp-forbidden-suppressions.ts');
  withProbe(file, (probe) => {
    const result = runEslint({
      cwd: e2eRoot,
      file: probe,
      extraArgs: ['--no-ignore'],
    });
    assertSuppressionDiagnostics(result, 'e2e');
  });
});
