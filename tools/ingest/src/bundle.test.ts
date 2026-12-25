import { bundleFileSchema, sourceFileSchema } from '@synac/content-tools';
import { expect, it } from 'vitest';

import { finalizeBundle } from './bundle.js';

it('refuses to replace existing entries with an empty bundle', () => {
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
    entries: [
      {
        entryType: 'TERM',
        slug: 'alpha',
        title: 'Alpha',
        updatedAt: '2026-07-01',
        senses: [
          {
            key: 'alpha',
            definitionMd: 'Alpha.',
            citation: { documentKey: 'csv' },
          },
        ],
      },
    ],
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

  expect(() => finalize([])).toThrow(/refusing to replace 1 entries/);
  const [{ updatedAt: _updatedAt, ...entry }] = previous.entries as [
    (typeof previous.entries)[number],
  ];
  expect(finalize([entry])).toBe(previous);
});
