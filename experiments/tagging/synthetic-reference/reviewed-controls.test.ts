import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { hashCanonical, sha256 } from './canonical.ts';
import { loadReviewedControls } from './reviewed-controls.ts';
import { FROZEN_RUBRIC } from './rubric.ts';
import type {
  HashedClassificationEntry,
  ReviewedControlFile,
  ReviewedControlRow,
  RubricRule,
  TagRubric,
} from './types.ts';

function entry(
  entryKey: string,
  senseKey: string,
  definitionText: string,
): HashedClassificationEntry {
  const [entryType, slug] = entryKey.split(':', 2) as [
    'TERM' | 'ACRONYM',
    string,
  ];
  const payload = {
    key: entryKey,
    entryType,
    slug,
    title: slug,
    aliases: [],
    summaryText: null,
    senses: [
      {
        key: senseKey,
        order: 0,
        label: null,
        expandedForm: null,
        definitionText,
        examples: [],
        sourceSlugs: ['fixture-source'],
      },
    ],
  };
  return { entry: payload, entryHash: hashCanonical(payload) };
}

async function writeReviewedFile(
  directory: string,
  tag: TagRubric,
  rows: readonly ReviewedControlRow[],
  override: Partial<ReviewedControlFile> = {},
): Promise<string> {
  const value = {
    schemaVersion: 'synac-reviewed-controls-v1' as const,
    tagId: tag.id,
    tagSlug: tag.slug,
    rows,
    ...override,
  };
  const raw = `${JSON.stringify(value, null, 2)}\n`;
  await writeFile(path.join(directory, `${tag.slug}.json`), raw, 'utf8');
  return raw;
}

function reviewedFixture(tag: TagRubric): Readonly<{
  live: HashedClassificationEntry;
  row: ReviewedControlRow;
}> {
  const live = entry(
    'TERM:live-reviewed-entry',
    'fixture:live-sense',
    'Exact live quote with context.',
  );
  const row: ReviewedControlRow = {
    entryKey: live.entry.key,
    polarity: 'positive',
    ruleId: tag.inclusionRules[0].id,
    senseKey: live.entry.senses[0].key,
    quote: 'Exact live quote',
    rationale: 'The exact source quote entails the cited inclusion rule.',
    primaryReviewer: 'reviewer-one',
    secondaryReviewer: 'reviewer-two',
  };
  return { live, row };
}

test('reviewed loader returns every row with its raw file hash', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'synac-reviewed-valid-'));
  context.after(async () => rm(root, { recursive: true, force: true }));
  const [tag] = FROZEN_RUBRIC.tags;
  const { live, row } = reviewedFixture(tag);
  assert.deepEqual(await loadReviewedControls(root, FROZEN_RUBRIC, [live]), {
    files: [],
    rows: [],
  });

  const raw = await writeReviewedFile(root, tag, [row]);
  const fileHash = sha256(raw);
  const { id: tagId, slug: tagSlug } = tag;

  assert.deepEqual(await loadReviewedControls(root, FROZEN_RUBRIC, [live]), {
    files: [
      { tagId, tagSlug, fileName: `${tagSlug}.json`, fileHash, rowCount: 1 },
    ],
    rows: [{ tagId, tagSlug, fileHash, row }],
  });
});

// The released tags were accepted against these exact files. Rule IDs come from
// rubric.ts, while the models read the same rules from input.json.
test('row files and rubric match the released tag assignments', async () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const tagging = path.join(root, 'experiments/tagging');
  const report = JSON.parse(
    await readFile(
      path.join(root, 'content/tag-assignments.json.report.json'),
      'utf8',
    ),
  );
  const slugs = FROZEN_RUBRIC.tags.map((tag) => tag.slug).sort();
  const files = [];
  for (const directory of [
    'synthetic-reference/reviewed-controls',
    'production-backfill/expanded-source-controls',
    'production-backfill/recovery-source-controls',
  ]) {
    for (const tagSlug of slugs) {
      const raw = await readFile(
        path.join(tagging, directory, `${tagSlug}.json`),
        'utf8',
      );
      const rowCount = JSON.parse(raw).rows.length;
      files.push({ tagSlug, fileHash: sha256(raw), rowCount });
    }
  }
  assert.deepEqual(files, report.hashInputs.model.sourceControls.files);

  const rubric = await readFile(
    path.join(tagging, 'served-model-bakeoff/input.json'),
    'utf8',
  );
  assert.equal(sha256(rubric), `sha256:${report.hashes.rubricArtifactHash}`);
  const { contracts, globalRules } = JSON.parse(rubric);
  const texts = (rules: readonly RubricRule[]) => rules.map(({ text }) => text);
  assert.deepEqual(globalRules, texts(FROZEN_RUBRIC.globalRules));
  assert.deepEqual(
    contracts,
    FROZEN_RUBRIC.tags.map((tag) => ({
      slug: tag.slug,
      name: tag.name,
      definition: tag.definition,
      inclusionRules: texts(tag.inclusionRules),
      exclusionRules: texts(tag.exclusionRules),
    })),
  );
});

test('reviewed loader rejects missing or foreign tag, Entry, sense, quote, rule, reviewers, and cells', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'synac-reviewed-invalid-'));
  context.after(async () => rm(root, { recursive: true, force: true }));
  const tag = FROZEN_RUBRIC.tags[0];
  const { live, row: base } = reviewedFixture(tag);
  const cases: ReadonlyArray<
    Readonly<{
      name: string;
      rows: readonly ReviewedControlRow[];
      override?: Partial<ReviewedControlFile>;
      pattern: RegExp;
    }>
  > = [
    {
      name: 'foreign-tag',
      rows: [base],
      override: { tagId: 'T02' },
      pattern: /tagId/,
    },
    {
      name: 'foreign-entry',
      rows: [{ ...base, entryKey: 'TERM:missing-entry' }],
      pattern: /missing or foreign live Entry/,
    },
    {
      name: 'foreign-sense',
      rows: [{ ...base, senseKey: 'fixture:missing-sense' }],
      pattern: /missing or foreign live sense/,
    },
    {
      name: 'missing-quote',
      rows: [{ ...base, quote: '' }],
      pattern: /quote.*nonempty/,
    },
    {
      name: 'foreign-quote',
      rows: [{ ...base, quote: 'Not present' }],
      pattern: /must occur exactly/,
    },
    {
      name: 'foreign-rule',
      rows: [{ ...base, ruleId: 'T02-I01' }],
      pattern: /tag inclusion rule/,
    },
    {
      name: 'wrong-polarity-rule',
      rows: [{ ...base, ruleId: tag.exclusionRules[0].id }],
      pattern: /tag inclusion rule/,
    },
    {
      name: 'reused-reviewer',
      rows: [{ ...base, secondaryReviewer: base.primaryReviewer }],
      pattern: /must be distinct/,
    },
    {
      name: 'duplicate-cell',
      rows: [
        base,
        { ...base, polarity: 'negative', ruleId: tag.exclusionRules[0].id },
      ],
      pattern: /duplicate reviewed cell/,
    },
  ];
  for (const invalid of cases) {
    await context.test(invalid.name, async () => {
      const directory = path.join(root, invalid.name);
      await mkdir(directory);
      await writeReviewedFile(directory, tag, invalid.rows, invalid.override);
      await assert.rejects(
        loadReviewedControls(directory, FROZEN_RUBRIC, [live]),
        invalid.pattern,
      );
    });
  }
  const foreignDirectory = path.join(root, 'foreign-file');
  await mkdir(foreignDirectory);
  await writeFile(
    path.join(foreignDirectory, 'foreign-tag.json'),
    JSON.stringify({
      schemaVersion: 'synac-reviewed-controls-v1',
      tagId: 'T01',
      tagSlug: 'foreign-tag',
      rows: [],
    }),
  );
  await assert.rejects(
    loadReviewedControls(foreignDirectory, FROZEN_RUBRIC, [live]),
    /file name does not identify/,
  );
});
