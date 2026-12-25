#!/usr/bin/env node
// Runs the steps of `pnpm gate`, several at a time. Every step runs even when
// another fails, and only a failing step prints its output.
//
//   --jobs <n>   run at most n steps at once; 1 runs them one after another
//
// The default fits the machine: half its cores, 2 GiB of free memory for each
// step, and never more than four steps.

import { spawn, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { availableParallelism, freemem } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** Slowest first, so that the long steps do not end up alone at the end. */
export const STEPS = [
  { name: 'typecheck' },
  { name: 'lint' },
  { name: 'tagging:check' },
  { name: 'test' },
  { name: 'lint:convex' },
  // `next build` rewrites `.next/types`, which the web typecheck reads.
  { name: 'build', after: 'typecheck' },
  { name: 'content:check' },
  { name: 'typecheck:convex' },
  { name: 'format' },
  { name: 'content:history' },
];

/**
 * Runs `steps` with at most `jobs` at once and returns the names that failed.
 * `exec` runs one step and resolves to whether it passed.
 */
export async function runSteps(steps, jobs, exec) {
  const waiting = [...steps];
  const finished = new Set();
  const running = new Set();
  const failed = [];

  while (waiting.length > 0 || running.size > 0) {
    const next = waiting.findIndex(
      ({ after }) => after === undefined || finished.has(after),
    );
    if (next >= 0 && running.size < jobs) {
      const [step] = waiting.splice(next, 1);
      const task = exec(step.name).then((passed) => {
        if (!passed) failed.push(step.name);
        finished.add(step.name);
        running.delete(task);
      });
      running.add(task);
    } else if (running.size > 0) {
      await Promise.race(running);
    } else {
      throw new Error(`gate: "${waiting[0].name}" waits for a missing step`);
    }
  }
  return failed;
}

const children = new Set();

function execStep(name) {
  const started = performance.now();
  // pnpm sets npm_execpath to its own script. Starting that with Node skips
  // corepack, and the shell that corepack's .cmd shim needs on Windows.
  const pnpm = process.env.npm_execpath ?? '';
  const child = /\.[cm]?js$/.test(pnpm)
    ? spawn(process.execPath, [pnpm, name])
    : spawn(`corepack pnpm ${name}`, { shell: true });
  children.add(child);

  const output = [];
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => output.push(chunk));

  return new Promise((resolve) => {
    const finish = (passed) => {
      if (!children.delete(child)) return;
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      if (!passed) process.stdout.write(Buffer.concat(output));
      console.log(`${passed ? 'PASS' : 'FAIL'} ${name} (${seconds}s)`);
      resolve(passed);
    };
    child.on('error', (error) => {
      output.push(Buffer.from(`${error.message}\n`));
      finish(false);
    });
    child.on('close', (code) => finish(code === 0));
  });
}

function stopAndExit() {
  for (const child of children) {
    // Windows does not pass a kill on to grandchildren.
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
    } else {
      child.kill();
    }
  }
  process.exit(130);
}

function defaultJobs() {
  const byMemory = Math.floor(freemem() / 2 ** 31);
  return Math.max(1, Math.min(4, availableParallelism() >> 1, byMemory));
}

async function main(args) {
  // Strict: a mistyped flag stops here instead of being ignored.
  const { values } = parseArgs({
    args: args.filter((arg) => arg !== '--'),
    options: { jobs: { type: 'string' } },
  });
  const jobs = values.jobs === undefined ? defaultJobs() : Number(values.jobs);
  if (!Number.isInteger(jobs) || jobs < 1) {
    console.error('gate: --jobs needs a whole number of 1 or more.');
    process.exit(2);
  }
  process.on('SIGINT', stopAndExit);
  process.on('SIGTERM', stopAndExit);

  const started = performance.now();
  console.log(`gate: ${STEPS.length} steps, ${jobs} at a time`);
  const failed = await runSteps(STEPS, jobs, execStep);
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (failed.length > 0) {
    console.error(`gate: FAILED in ${seconds}s: ${failed.join(', ')}`);
    process.exitCode = 1;
  } else {
    console.log(`gate: passed in ${seconds}s`);
  }
}

// Node resolves symlinks for `import.meta.url` but not for `argv[1]`.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main(process.argv.slice(2));
}
