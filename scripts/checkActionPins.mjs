#!/usr/bin/env node
/**
 * Fails when a workflow pins an action by SHA but the trailing `# <tag>`
 * comment names a different release. Dependabot and agents update the SHA
 * and leave the old label; Greptile flagged that on #244.
 *
 * Run: `pnpm action-pins:check`
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Bound hung `git ls-remote` calls so a stalled GitHub cannot freeze the gate. */
const LS_REMOTE_TIMEOUT_MS = 30_000;

/**
 * `uses: owner/name[/path]@<40-hex> # tag [rest]`
 * Accepts optional quotes around the action@sha value and trailing comment text.
 */
const USES_LINE =
  /^(\s*)uses:\s*['"]?([^@\s#'"]+)@([0-9a-f]{40})['"]?\s*(?:#\s*(\S+)(?:\s+.*)?)?\s*$/i;

/**
 * @typedef {{ file: string, line: number, action: string, repo: string, sha: string, tag: string | null, raw: string }} ActionPin
 */

/**
 * owner/name[/sub...] → owner/name (the git repository).
 * @param {string} action
 */
export function actionRepository(action) {
  const parts = action.split('/').filter(Boolean);
  if (parts.length < 2) {
    throw new Error(`action ref is not owner/name: ${action}`);
  }
  return `${parts[0]}/${parts[1]}`;
}

/**
 * @param {string} filePath
 * @param {string} text
 * @returns {ActionPin[]}
 */
export function parseActionPins(filePath, text) {
  /** @type {ActionPin[]} */
  const pins = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? '';
    const match = USES_LINE.exec(raw);
    if (!match) continue;
    const action = match[2] ?? '';
    const sha = (match[3] ?? '').toLowerCase();
    const tag = match[4] ?? null;
    pins.push({
      file: filePath,
      line: i + 1,
      action,
      repo: actionRepository(action),
      sha,
      tag,
      raw: raw.trim(),
    });
  }
  return pins;
}

/**
 * @param {string} remoteOutput `git ls-remote --tags` stdout
 * @returns {Map<string, string>} tag → peeled commit sha
 */
export function parseLsRemoteTags(remoteOutput) {
  /** @type {Map<string, string>} */
  const peeled = new Map();
  /** @type {Map<string, string>} */
  const lightweight = new Map();
  for (const line of remoteOutput.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [sha, ref] = line.split('\t');
    if (!sha || !ref?.startsWith('refs/tags/')) continue;
    const tag = ref.slice('refs/tags/'.length);
    if (tag.endsWith('^{}')) {
      peeled.set(tag.slice(0, -3), sha.toLowerCase());
    } else {
      lightweight.set(tag, sha.toLowerCase());
    }
  }
  /** @type {Map<string, string>} */
  const tags = new Map();
  for (const [tag, sha] of lightweight) {
    tags.set(tag, peeled.get(tag) ?? sha);
  }
  for (const [tag, sha] of peeled) {
    if (!tags.has(tag)) tags.set(tag, sha);
  }
  return tags;
}

/**
 * @param {string} repo owner/name
 * @returns {Map<string, string>}
 */
export function fetchActionTags(repo) {
  const url = `https://github.com/${repo}.git`;
  try {
    const output = execFileSync(
      'git',
      ['ls-remote', '--tags', url],
      {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        timeout: LS_REMOTE_TIMEOUT_MS,
      },
    );
    return parseLsRemoteTags(output);
  } catch (error) {
    const err = /** @type {NodeJS.ErrnoException & { killed?: boolean; status?: number | null }} */ (
      error
    );
    if (err.killed || err.code === 'ETIMEDOUT') {
      throw new Error(
        `Timed out after ${LS_REMOTE_TIMEOUT_MS / 1000}s fetching tags for ${repo} from ${url}. Retry when GitHub is reachable.`,
      );
    }
    throw error;
  }
}

/**
 * @param {ActionPin[]} pins
 * @param {(repo: string) => Map<string, string>} loadTags
 * @param {string} [pathRoot] root used to print relative paths in problems
 * @returns {string[]}
 */
export function findPinProblems(pins, loadTags, pathRoot = repoRoot) {
  /** @type {Map<string, Map<string, string>>} */
  const cache = new Map();
  /** @type {string[]} */
  const problems = [];

  for (const pin of pins) {
    const where = `${relative(pathRoot, pin.file)}:${pin.line}`;
    if (!pin.tag) {
      problems.push(
        `${where}: SHA-pinned action has no release comment. Add \`# <tag>\` that names the release for this commit. Example: \`uses: ${pin.action}@${pin.sha} # v1.2.3\`.`,
      );
      continue;
    }

    let tags = cache.get(pin.repo);
    if (!tags) {
      tags = loadTags(pin.repo);
      cache.set(pin.repo, tags);
    }

    const tagSha = tags.get(pin.tag);
    if (!tagSha) {
      problems.push(
        `${where}: comment \`# ${pin.tag}\` is not a tag on ${pin.repo}. Use the exact release tag for commit ${pin.sha}.`,
      );
      continue;
    }
    if (tagSha !== pin.sha) {
      const actualTags = [...tags.entries()]
        .filter(([, sha]) => sha === pin.sha)
        .map(([tag]) => tag)
        // Prefer precise versions (v7.0.1) over moving majors (v7).
        .sort(
          (a, b) =>
            b.split('.').length - a.split('.').length || a.localeCompare(b),
        );
      const actual =
        actualTags.length > 0
          ? `This SHA is tagged ${actualTags.map((t) => `\`${t}\``).join(', ')}.`
          : `No tag on ${pin.repo} points at this SHA.`;
      problems.push(
        `${where}: comment \`# ${pin.tag}\` points at ${tagSha.slice(0, 7)}, but the pin is ${pin.sha.slice(0, 7)}. ${actual} Update the comment to match the pinned SHA (do not leave Dependabot's old label).`,
      );
    }
  }
  return problems;
}

/**
 * @param {string} [root]
 * @param {(repo: string) => Map<string, string>} [loadTags]
 */
export function checkActionPins(
  root = repoRoot,
  loadTags = fetchActionTags,
) {
  const dir = join(root, '.github', 'workflows');
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .sort()
    .map((name) => join(dir, name));

  /** @type {ActionPin[]} */
  const pins = [];
  for (const file of files) {
    pins.push(...parseActionPins(file, readFileSync(file, 'utf8')));
  }
  return findPinProblems(pins, loadTags, root);
}

function main() {
  const problems = checkActionPins();
  if (problems.length > 0) {
    console.error(
      'GitHub Actions pin comments disagree with the pinned SHA.',
    );
    for (const problem of problems) console.error(`  - ${problem}`);
    console.error('');
    console.error(
      'Fix: set each `# <tag>` to a release tag whose commit equals the `@<sha>` pin.',
    );
    process.exit(1);
  }
  console.log('All GitHub Actions SHA pins match their # tag comments.');
}

const isDirectRun =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main();
}
