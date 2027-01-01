#!/usr/bin/env node
// Runs the `pnpm gate` steps whose inputs changed since this branch left main,
// counting uncommitted and untracked files. Run it with `pnpm gate:changed`.
//
//   --list         print the plan and run nothing
//   --base <ref>   compare with <ref> instead of origin/main
//
// It is for iterating. CI and the deploy run every step. When a file has no
// known owner, or git cannot answer, it falls back to the full gate.

import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** Changes here cannot affect a gate step. */
const NO_CHECKS = [
  /^docs\//,
  /^\.github\//,
  /^\.agents\//,
  /^[^/]+\.md$/,
  /^(LICENSE|CITATION\.cff|skills-lock\.json|lighthouserc\.json)$/,
  /^\.(gitignore|gitleaks\.toml|env\.example)$/,
];

/**
 * Each area lists every path that can change its result, including the
 * directories it imports from. Keep it in step with the imports.
 */
const AREAS = {
  // `convex/_generated/api` derives its types from the function sources.
  web: [/^apps\/web\//, /^packages\/shared\//, /^convex\//],
  e2e: [/^apps\/e2e\//],
  shared: [/^packages\/shared\//],
  contentTools: [/^tools\/content\//],
  ingest: [/^tools\/ingest\//, /^tools\/content\//, /^content\/sources\//],
  // The convex tests import the sync plan and the content model.
  convex: [
    /^convex\//,
    /^tests\//,
    /^tools\/content\//,
    /^vitest\.convex\.config\.ts$/,
  ],
  content: [/^content\//, /^tools\/content\//],
  // Check the tagging tools on content changes. Frozen reference quotes
  // are checked separately on tagging releases and reference changes.
  tagging: [/^experiments\/tagging\//, /^content\//, /^tools\/content\//],
};

const PACKAGES = {
  web: '@synac/web',
  e2e: '@synac/e2e',
  shared: '@synac/shared',
  contentTools: '@synac/content-tools',
  ingest: '@synac/ingest-tools',
};

/** Returns the pnpm commands to run, or null when only the full gate will do. */
export function plan(files) {
  const checked = files.filter(
    (file) => !NO_CHECKS.some((re) => re.test(file)),
  );
  const owned = Object.values(AREAS).flat();
  if (checked.some((file) => !owned.some((re) => re.test(file)))) return null;

  const hit = Object.fromEntries(
    Object.entries(AREAS).map(([area, inputs]) => [
      area,
      checked.some((file) => inputs.some((re) => re.test(file))),
    ]),
  );
  const filters = Object.entries(PACKAGES)
    .filter(([area]) => hit[area])
    .map(([, name]) => `--filter ${name}`)
    .join(' ');

  // Same order as `gate` in package.json.
  return [
    filters && `${filters} lint`,
    hit.convex && 'lint:convex',
    filters && `${filters} format`,
    filters && `${filters} typecheck`,
    hit.convex && 'typecheck:convex',
    filters && `${filters} --workspace-concurrency=1 --if-present test`,
    hit.convex && 'test:convex',
    hit.tagging && 'tagging:check',
    hit.content && 'content:check',
    hit.content && 'content:history',
    hit.web && '--filter @synac/web build',
  ].filter(Boolean);
}

function changedFiles(base) {
  const git = (...args) =>
    execFileSync('git', args, { encoding: 'utf8' }).split('\0').filter(Boolean);
  const [mergeBase] = execFileSync('git', ['merge-base', base, 'HEAD'], {
    encoding: 'utf8',
  }).split('\n');
  return [
    // Without rename detection a moved file reports both of its paths.
    ...git('diff', '--name-only', '--no-renames', '-z', mergeBase),
    ...git('ls-files', '--others', '--exclude-standard', '-z'),
  ];
}

function main(args) {
  process.chdir(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
  // Strict: a mistyped flag stops here instead of changing what gets checked.
  const { base, list } = parseArgs({
    args: args.filter((arg) => arg !== '--'),
    options: {
      base: { type: 'string', default: 'origin/main' },
      list: { type: 'boolean', default: false },
    },
  }).values;

  let steps = null;
  try {
    steps = plan(changedFiles(base));
  } catch {
    console.error(`gate:changed: cannot compare with ${base}.`);
  }
  if (!steps) {
    console.log('gate:changed: running the full gate.');
    steps = ['gate'];
  }
  if (steps.length === 0) {
    console.log('gate:changed: no gate step reads the files that changed.');
  }

  for (const step of steps) {
    console.log(`\n> pnpm ${step}`);
    if (list) continue;
    // One string through a shell, because corepack is a .cmd shim on Windows.
    // Every step is a constant from this file.
    const { status } = spawnSync(`corepack pnpm ${step}`, {
      shell: true,
      stdio: 'inherit',
    });
    if (status !== 0) process.exit(status ?? 1);
  }
}

// Node resolves symlinks for `import.meta.url` but not for `argv[1]`.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2));
}
