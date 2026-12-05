import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import {
  actionRepository,
  checkActionPins,
  findPinProblems,
  parseActionPins,
  parseLsRemoteTags,
} from './checkActionPins.mjs';

test('actionRepository drops path segments after owner/name', () => {
  assert.equal(actionRepository('github/codeql-action/init'), 'github/codeql-action');
  assert.equal(actionRepository('actions/checkout'), 'actions/checkout');
});

test('parseActionPins reads SHA pins and optional tags', () => {
  const text = `
      - name: Upload
        uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.0
      - name: Quoted
        uses: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1" # v7.0.1 pinned
      - name: Floating
        uses: actions/checkout@v4
      - name: Uncommented
        uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1
`;
  const pins = parseActionPins('/tmp/wf.yml', text);
  assert.equal(pins.length, 3);
  assert.equal(pins[0]?.tag, 'v7.0.0');
  assert.equal(pins[0]?.sha, '043fb46d1a93c77aae656e7c1c64a875d1fc6a0a');
  assert.equal(pins[1]?.tag, 'v7.0.1');
  assert.equal(pins[1]?.sha, '3d3c42e5aac5ba805825da76410c181273ba90b1');
  assert.equal(pins[2]?.tag, null);
});

test('parseLsRemoteTags peels annotated tags', () => {
  const tags = parseLsRemoteTags(`
bbbca2ddaa5d8feaa63e36b76fdaad77386f024f\trefs/tags/v7.0.0
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\trefs/tags/v7.0.1
043fb46d1a93c77aae656e7c1c64a875d1fc6a0a\trefs/tags/v7.0.1^{}
`);
  assert.equal(tags.get('v7.0.0'), 'bbbca2ddaa5d8feaa63e36b76fdaad77386f024f');
  assert.equal(tags.get('v7.0.1'), '043fb46d1a93c77aae656e7c1c64a875d1fc6a0a');
});

test('findPinProblems catches the #244 upload-artifact mislabel', () => {
  const pins = parseActionPins(
    '/agent/repos/synac/.github/workflows/ingest.yml',
    '        uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.0\n',
  );
  const tags = new Map([
    ['v7.0.0', 'bbbca2ddaa5d8feaa63e36b76fdaad77386f024f'],
    ['v7.0.1', '043fb46d1a93c77aae656e7c1c64a875d1fc6a0a'],
    ['v7.0.2', 'cf430e030ddbb5b0abf93d22962f4752f3646cd9'],
  ]);
  const problems = findPinProblems(pins, () => tags);
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? '', /v7\.0\.0/);
  assert.match(problems[0] ?? '', /v7\.0\.1/);
  assert.match(problems[0] ?? '', /Update the comment/);
});

test('findPinProblems paths are relative to the supplied root', () => {
  const root = mkdtempSync(join(tmpdir(), 'action-pins-root-'));
  try {
    const file = join(root, '.github', 'workflows', 'ci.yml');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      '        uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.0\n',
    );
    const pins = parseActionPins(file, readFileSync(file, 'utf8'));
    const tags = new Map([
      ['v7.0.0', 'bbbca2ddaa5d8feaa63e36b76fdaad77386f024f'],
      ['v7.0.1', '043fb46d1a93c77aae656e7c1c64a875d1fc6a0a'],
    ]);
    const problems = findPinProblems(pins, () => tags, root);
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /^\.github\/workflows\/ci\.yml:1:/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('checkActionPins scans a temp workflows dir', () => {
  const root = mkdtempSync(join(tmpdir(), 'action-pins-'));
  try {
    const dir = join(root, '.github', 'workflows');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'ci.yml'),
      '        uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.0\n',
    );
    const tags = new Map([
      ['v7.0.0', 'bbbca2ddaa5d8feaa63e36b76fdaad77386f024f'],
      ['v7.0.1', '043fb46d1a93c77aae656e7c1c64a875d1fc6a0a'],
    ]);
    const problems = checkActionPins(root, () => tags);
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /^\.github\/workflows\/ci\.yml:1:/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
