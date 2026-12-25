import { bundleFileSchema } from '@synac/content-tools';
import { describe, expect, it } from 'vitest';

import { serializeBundle } from './bundle.js';

const bundle = bundleFileSchema.parse({
  schemaVersion: 1,
  source: 'fixture-source',
  generatedAt: '2026-08-01T00:00:00Z',
  adapterVersion: 'fixture/1.0.0',
  documents: [],
  entries: [
    {
      entryType: 'TERM',
      slug: 'plain',
      title: 'Plain',
      updatedAt: '2026-08-01',
      senses: [
        {
          key: 'plain',
          definitionMd: 'No lists.',
          citation: { documentKey: 'doc' },
        },
      ],
    },
    {
      entryType: 'TERM',
      slug: 'full',
      title: 'Full',
      aliases: ['Complete'],
      updatedAt: '2026-08-01',
      senses: [
        {
          key: 'full',
          definitionMd: 'Every list.',
          examples: ['An example.'],
          citation: { documentKey: 'doc' },
        },
      ],
      relationships: [{ type: 'SEE_ALSO', toType: 'TERM', toSlug: 'plain' }],
    },
  ],
});

const written: unknown = JSON.parse(serializeBundle(bundle));

describe('serializeBundle', () => {
  it('leaves out empty optional lists and keeps the rest', () => {
    const citation = { documentKey: 'doc' };
    const updatedAt = '2026-08-01';
    expect(written).toStrictEqual({
      schemaVersion: 1,
      source: 'fixture-source',
      generatedAt: '2026-08-01T00:00:00Z',
      adapterVersion: 'fixture/1.0.0',
      documents: [],
      entries: [
        {
          entryType: 'TERM',
          slug: 'plain',
          title: 'Plain',
          updatedAt,
          senses: [{ key: 'plain', definitionMd: 'No lists.', citation }],
        },
        {
          entryType: 'TERM',
          slug: 'full',
          title: 'Full',
          aliases: ['Complete'],
          updatedAt,
          senses: [
            {
              key: 'full',
              definitionMd: 'Every list.',
              examples: ['An example.'],
              citation,
            },
          ],
          relationships: [
            { type: 'SEE_ALSO', toType: 'TERM', toSlug: 'plain' },
          ],
        },
      ],
    });
  });

  it('reads back as the same bundle', () => {
    expect(bundleFileSchema.parse(written)).toEqual(bundle);
  });
});
