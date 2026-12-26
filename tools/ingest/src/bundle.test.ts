import { bundleFileSchema, sourceFileSchema } from '@synac/content-tools';
import { expect, it, vi } from 'vitest';

import { finalizeBundle } from './bundle.js';

it('names each removed entry and refuses a large loss', () => {
  const source = sourceFileSchema.parse({
    slug: 'niccs-glossary',
    name: 'NICCS',
    baseUrl: 'https://niccs.cisa.gov/',
    license: {
      type: 'US_GOV_PD',
      contentMode: 'QUOTED',
      allowedUse: 'Any.',
      attributionRequirements: 'CISA',
    },
    accessMethod: 'CSV',
    trustTier: 'TIER1',
    enabled: true,
    lastVerifiedAt: '2026-07-01',
  });
  const previous = bundleFileSchema.parse({
    schemaVersion: 1,
    source: source.slug,
    generatedAt: '2026-07-01T00:00:00Z',
    adapterVersion: 'test/1.0.0',
    documents: [
      {
        key: 'csv',
        url: 'https://niccs.cisa.gov/export.csv',
        contentType: 'text/csv',
        contentSha256: 'a'.repeat(64),
        fetchedAt: '2026-07-01T00:00:00Z',
      },
    ],
    entries: Array.from({ length: 200 }, (_, i) => ({
      entryType: 'TERM',
      slug: `term-${i + 100}`,
      title: `Term ${i + 100}`,
      updatedAt: '2026-07-01',
      senses: [
        {
          key: `term-${i + 100}`,
          definitionMd: 'A term.',
          citation: { documentKey: 'csv' },
        },
      ],
    })),
  });
  const finalize = (entries: Parameters<typeof finalizeBundle>[0]['entries']) =>
    finalizeBundle({
      source,
      adapterVersion: 'test/1.0.0',
      documents: previous.documents,
      entries,
      previous,
      now: new Date('2026-07-02T00:00:00Z'),
    });

  const drafts = previous.entries.map(
    ({ updatedAt: _updatedAt, ...entry }) => entry,
  );
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  expect(finalize(drafts)).toBe(previous);
  expect(warn).not.toHaveBeenCalled();
  expect(finalize(drafts.slice(1)).entries).toHaveLength(199);
  expect(warn).toHaveBeenCalledWith('[niccs-glossary] removed TERM:term-100');
  expect(finalize(drafts.slice(20)).entries).toHaveLength(180);
  expect(() => finalize(drafts.slice(21))).toThrow(
    /refusing to remove 21 of 200 entries and add 0/,
  );

  // Renaming some terms is fine. Replacing most of them is not.
  const renamed = (count: number) =>
    drafts.map((entry, i) =>
      i < count ? { ...entry, slug: `${entry.slug}-renamed` } : entry,
    );
  expect(finalize(renamed(100)).entries).toHaveLength(200);
  expect(() => finalize(renamed(101))).toThrow(
    /refusing to remove 101 of 200 entries and add 101/,
  );
  expect(() => finalize([])).toThrow(/refusing to remove 200 of 200/);
  warn.mockRestore();
});
