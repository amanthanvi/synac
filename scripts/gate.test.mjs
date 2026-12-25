import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runSteps, STEPS } from './gate.mjs';

/** Runs `steps` with fake work and records what overlapped. */
async function simulate(steps, jobs, failing = []) {
  const live = new Set();
  const order = [];
  const overlaps = new Set();
  let peak = 0;
  const failed = await runSteps(steps, jobs, async (name) => {
    for (const other of live) overlaps.add([name, other].sort().join('+'));
    live.add(name);
    order.push(name);
    peak = Math.max(peak, live.size);
    await new Promise((resolve) => setTimeout(resolve, 2));
    live.delete(name);
    return !failing.includes(name);
  });
  return { failed, order, overlaps, peak };
}

test('every step runs once, within the job limit', async () => {
  for (const jobs of [1, 2, 4, 99]) {
    const { failed, order, peak } = await simulate(STEPS, jobs);
    assert.deepEqual(failed, []);
    assert.deepEqual([...order].sort(), STEPS.map((s) => s.name).sort());
    assert.ok(peak <= jobs);
  }
});

test('build waits for typecheck, which shares .next with it', async () => {
  const { order, overlaps } = await simulate(STEPS, 99);
  assert.ok(order.indexOf('typecheck') < order.indexOf('build'));
  assert.ok(!overlaps.has('build+typecheck'));
});

test('a failing step is reported and stops nothing else', async () => {
  const { failed, order } = await simulate(STEPS, 4, ['typecheck', 'format']);
  assert.deepEqual(failed.sort(), ['format', 'typecheck']);
  assert.equal(order.length, STEPS.length);
});

test('a step that waits for an unknown step is an error', async () => {
  await assert.rejects(
    simulate([{ name: 'build', after: 'nope' }], 1),
    /missing step/,
  );
});

test('CI runs every gate step', () => {
  // Without its comments, so that a commented-out step counts as missing.
  const ci = readFileSync(
    new URL('../.github/workflows/ci.yml', import.meta.url),
    'utf8',
  ).replace(/(^|\s)#.*$/gm, '');
  for (const { name } of STEPS) {
    // CI may lint with `lint:strict`, which also fails on warnings.
    const step = new RegExp(`pnpm ${name}(:strict)?(\\s|$)`, 'm');
    assert.match(ci, step, `ci.yml does not run ${name}`);
  }
});

test('a bad flag never exits clean, even through a symlink', () => {
  const directory = mkdtempSync(join(tmpdir(), 'gate-'));
  try {
    // A junction needs no extra rights on Windows. Elsewhere the type is ignored.
    const link = join(directory, 'scripts');
    symlinkSync(import.meta.dirname, link, 'junction');
    for (const scripts of [import.meta.dirname, link])
      for (const args of [['--jobs', '0'], ['--jobs'], ['--job=1']]) {
        const gate = join(scripts, 'gate.mjs');
        const { status } = spawnSync(process.execPath, [gate, ...args]);
        assert.ok(status > 0, `${args.join(' ')} exited ${status}`);
      }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
