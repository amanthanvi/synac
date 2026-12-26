import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { compileContent } from '../../../tools/content/src/compile.js';
import { loadContentDir } from '../../../tools/content/src/load.js';
import { FROZEN_RUBRIC } from '../synthetic-reference/rubric.ts';

const contracts = FROZEN_RUBRIC.tags.map((tag) => ({
  slug: tag.slug,
  name: tag.name,
  definition: tag.definition,
  inclusionRules: tag.inclusionRules.map((rule) => rule.text),
  exclusionRules: tag.exclusionRules.map((rule) => rule.text),
  positiveAnchors: tag.anchors
    .filter((anchor) => anchor.polarity === 'positive')
    .map((anchor) => anchor.entryReference),
  hardNegativeAnchors: tag.anchors
    .filter((anchor) => anchor.polarity === 'negative')
    .map((anchor) => anchor.entryReference),
}));

const rootDir = fileURLToPath(new URL('../../..', import.meta.url));
const outputDir = fileURLToPath(new URL('.', import.meta.url));
const loaded = await loadContentDir(`${rootDir}/content`);
if (loaded.ok === false) throw new Error(loaded.errors.join('\n'));
const compiled = compileContent(loaded.input, { allowUnreleasedTagging: true });
if (compiled.ok === false) throw new Error(compiled.errors.join('\n'));

const sensesByEntry = new Map<string, typeof compiled.dataset.senses>();
for (const sense of compiled.dataset.senses) {
  const senses = sensesByEntry.get(sense.entryKey) ?? [];
  senses.push(sense);
  sensesByEntry.set(sense.entryKey, senses);
}

const entriesBySlug = new Map<string, typeof compiled.dataset.entries>();
for (const entry of compiled.dataset.entries) {
  const entries = entriesBySlug.get(entry.slug) ?? [];
  entries.push(entry);
  entriesBySlug.set(entry.slug, entries);
}

const sha256 = (value: string): string =>
  createHash('sha256').update(value).digest('hex');
const cases = contracts.flatMap((contract) =>
  [
    ...contract.positiveAnchors.map((slug) => ({
      slug,
      expected: 'applicable' as const,
    })),
    ...contract.hardNegativeAnchors.map((slug) => ({
      slug,
      expected: 'not_applicable' as const,
    })),
  ].map(({ slug: entryReference, expected }) => {
    const [entryType, slug] = entryReference.includes(':')
      ? (entryReference.split(':', 2) as [string, string])
      : [undefined, entryReference];
    const matches = entriesBySlug.get(slug) ?? [];
    const resolvedMatches = entryType
      ? matches.filter((entry) => entry.entryType === entryType)
      : matches;
    if (resolvedMatches.length !== 1) {
      throw new Error(
        `${contract.slug}/${entryReference}: expected exactly one compiled entry, got ${resolvedMatches.length}`,
      );
    }
    const entry = resolvedMatches[0];
    const payload = {
      key: entry.key,
      entryType: entry.entryType,
      slug: entry.slug,
      title: entry.title,
      aliases: entry.aliases,
      summaryText: entry.summaryText,
      senses: (sensesByEntry.get(entry.key) ?? []).map((sense) => ({
        key: sense.key,
        label: sense.label,
        expandedForm: sense.expandedForm,
        definitionText: sense.definitionText,
        examples: sense.examples.map((example) => example.text),
        sourceSlugs: sense.citations.map((citation) => citation.sourceSlug),
      })),
    };
    return {
      caseId: sha256(`${contract.slug}\0${entry.key}`).slice(0, 16),
      contractSlug: contract.slug,
      entry: payload,
      entryHash: sha256(JSON.stringify(payload)),
      expected,
    };
  }),
);

cases.sort((a, b) => {
  const aHash = sha256(a.caseId);
  const bHash = sha256(b.caseId);
  return aHash < bHash ? -1 : aHash > bHash ? 1 : 0;
});

const shared = {
  schemaVersion: 'synac-served-model-anchor-v2',
  taxonomyVersion: '2',
  corpusHash: sha256(compiled.dataset.contentVersion),
  benchmarkKind: 'public-contract-anchors',
  provenance:
    'Normative examples from the resolved taxonomy contract. This public benchmark measures contract comprehension and order stability; it is not blind evidence, human gold, ground truth, or release certification.',
  globalRules: FROZEN_RUBRIC.globalRules.map((rule) => rule.text),
  contracts: contracts.map(
    ({
      positiveAnchors: _positives,
      hardNegativeAnchors: _negatives,
      ...contract
    }) => contract,
  ),
};

const input = {
  ...shared,
  cases: cases.map(
    ({ expected: _expected, ...benchmarkCase }) => benchmarkCase,
  ),
};
const expected = {
  schemaVersion: shared.schemaVersion,
  cases: cases.map(({ caseId, expected: label }) => ({ caseId, label })),
};
const benchmarkHash = sha256(JSON.stringify(input));

await writeFile(
  `${outputDir}/input.json`,
  `${JSON.stringify({ ...input, benchmarkHash }, null, 2)}\n`,
);
await writeFile(
  `${outputDir}/expected.json`,
  `${JSON.stringify({ ...expected, benchmarkHash }, null, 2)}\n`,
);

console.log(
  JSON.stringify({
    benchmarkHash,
    contentVersion: compiled.dataset.contentVersion,
    cases: cases.length,
    contracts: contracts.length,
  }),
);
