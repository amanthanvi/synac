#!/usr/bin/env node
/**
 * Fails when CSS under apps/web pulls in a CSS framework. JS imports are
 * covered by apps/web/eslint.boundaries.mjs; this catches `@import` /
 * `@tailwind` in stylesheets.
 *
 * Run: `node scripts/checkCssFrameworkImports.mjs`
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = join(repoRoot, 'apps/web');

const FORBIDDEN = [
  {
    re: /@import\s+['"]tailwindcss(?:\/[^'"]*)?['"]/i,
    message:
      'CSS Modules only. Do not `@import` Tailwind; put styles in a *.module.css file and tokens in apps/web/src/app/globals.css.',
  },
  {
    re: /@tailwind\b/i,
    message:
      'CSS Modules only. Do not use `@tailwind` directives; put styles in a *.module.css file and tokens in apps/web/src/app/globals.css.',
  },
  {
    re: /@import\s+['"](?:styled-components|@emotion)(?:\/[^'"]*)?['"]/i,
    message:
      'CSS Modules only. Do not `@import` styled-components or Emotion into stylesheets.',
  },
];

/**
 * @param {string} dir
 * @returns {string[]}
 */
function listCssFiles(dir) {
  /** @type {string[]} */
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === 'eslint-fixtures') {
      continue;
    }
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) out.push(...listCssFiles(path));
    else if (name.endsWith('.css')) out.push(path);
  }
  return out;
}

/**
 * @param {string} [root]
 * @returns {string[]}
 */
export function findCssFrameworkProblems(root = webRoot) {
  /** @type {string[]} */
  const problems = [];
  for (const file of listCssFiles(root)) {
    const text = readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      for (const rule of FORBIDDEN) {
        if (rule.re.test(line)) {
          problems.push(
            `${relative(repoRoot, file)}:${i + 1}: ${rule.message}`,
          );
        }
      }
    }
  }
  return problems;
}

function main() {
  const problems = findCssFrameworkProblems();
  if (problems.length > 0) {
    console.error('Forbidden CSS framework directives found under apps/web.');
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log('No CSS framework directives under apps/web.');
}

const isDirectRun =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main();
}
