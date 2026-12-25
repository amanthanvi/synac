import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { plan } from './gate-changed.mjs';

const SCRIPTS = import.meta.dirname;
const run = (directory, ...args) =>
  spawnSync(
    process.execPath,
    [join(directory, 'gate-changed.mjs'), '--list', ...args],
    { encoding: 'utf8' },
  );

const has = (steps, text) => steps.some((step) => step.includes(text));

test('runs nothing for docs and workflow changes', () => {
  assert.deepEqual(plan(['docs/api.md', 'README.md', '.github/x.yml']), []);
  assert.deepEqual(plan([]), []);
});

test('falls back to the full gate for a shared or unknown file', () => {
  for (const file of [
    'package.json',
    'pnpm-lock.yaml',
    'tsconfig.base.json',
    'eslint.config.mjs',
    'scripts/gate-changed.mjs',
    'some-new-directory/file.ts',
  ])
    assert.equal(plan(['docs/api.md', file]), null, file);
});

test('checks only the web app for a web change', () => {
  assert.deepEqual(plan(['apps/web/src/app/page.tsx']), [
    '--filter @synac/web lint',
    '--filter @synac/web format',
    '--filter @synac/web typecheck',
    '--filter @synac/web --workspace-concurrency=1 --if-present test',
    '--filter @synac/web build',
  ]);
});

test('follows imports into the packages that depend on a change', () => {
  const shared = plan(['packages/shared/src/index.ts']);
  assert.ok(has(shared, '@synac/web') && has(shared, '@synac/shared'));

  const convex = plan(['convex/public.ts']);
  assert.ok(has(convex, 'test:convex') && has(convex, '@synac/web build'));

  const tools = plan(['tools/content/src/model.ts']);
  for (const step of ['@synac/ingest-tools', 'test:convex', 'tagging:check'])
    assert.ok(has(tools, step), step);
});

test('validates content and the tagging reference for a content change', () => {
  assert.deepEqual(plan(['content/overrides/term/domain.json']), [
    'tagging:check',
    'content:check',
    'content:history',
  ]);
});

test('covers every step of the full gate', () => {
  const { scripts } = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  );
  const everything = plan([
    'apps/web/a.ts',
    'apps/e2e/a.ts',
    'packages/shared/a.ts',
    'tools/content/a.ts',
    'tools/ingest/a.ts',
    'convex/a.ts',
    'content/a.json',
    'experiments/tagging/a.ts',
  ]);
  const gate = [...scripts.gate.matchAll(/corepack pnpm (\S+)/g)].map(
    ([, step]) => step,
  );
  for (const step of gate)
    assert.ok(
      everything.some((planned) => planned.split(' ').at(-1) === step),
      `gate:changed never runs ${step}`,
    );
});

test('reads the base ref in both forms and rejects an unknown flag', () => {
  for (const args of [['--base', 'no-such-ref'], ['--base=no-such-ref']]) {
    const { status, stdout, stderr } = run(SCRIPTS, ...args);
    assert.equal(status, 0);
    assert.match(stderr, /cannot compare with no-such-ref/);
    assert.match(stdout, /> pnpm gate/);
  }
  assert.notEqual(run(SCRIPTS, '--bse=main').status, 0);
});

test('still runs when it is started through a symlink', () => {
  const directory = mkdtempSync(join(tmpdir(), 'gate-changed-'));
  try {
    // A junction needs no extra rights on Windows. Elsewhere the type is ignored.
    const link = join(directory, 'scripts');
    symlinkSync(SCRIPTS, link, 'junction');
    assert.match(run(link, '--base=no-such-ref').stdout, /> pnpm gate/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
