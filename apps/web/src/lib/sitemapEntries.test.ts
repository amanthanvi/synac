import { describe, expect, test } from 'vitest';

import { collectEntrySlugs, type EntrySitemapPage } from './sitemapEntries';

describe('collectEntrySlugs', () => {
  test('restarts once without mixing generations', async () => {
    const changed = {
      page: [],
      isDone: true,
      continueCursor: '',
      contentVersion: 'v2',
      generationChanged: true,
    };
    const pages: EntrySitemapPage[] = [
      {
        page: [{ slug: 'old', updatedAt: 1 }],
        isDone: false,
        continueCursor: 'old-cursor',
        contentVersion: 'v1',
        generationChanged: false,
      },
      changed,
      changed,
      {
        page: [{ slug: 'new', updatedAt: 2 }],
        isDone: true,
        continueCursor: '',
        contentVersion: 'v2',
        generationChanged: false,
      },
    ];
    const requests: Array<{
      cursor: string | null;
      expectedVersion: string | null;
      fresh: boolean;
    }> = [];
    const records = await collectEntrySlugs({
      entryType: 'TERM',
      fetchPage: async (request) => {
        requests.push(request);
        const page = pages.shift();
        if (!page) throw new Error('missing test page');
        return page;
      },
    });
    expect(requests).toEqual([
      { cursor: null, expectedVersion: null, fresh: false },
      { cursor: 'old-cursor', expectedVersion: 'v1', fresh: false },
      { cursor: 'old-cursor', expectedVersion: 'v1', fresh: true },
      { cursor: null, expectedVersion: 'v2', fresh: true },
    ]);
    expect(records.map((record) => record.slug)).toEqual(['new']);
  });

  test('a cached change answer does not outlive the generation it names', async () => {
    let active = 'v1';
    let calls = 0;
    const cache = new Map<string, EntrySitemapPage>();
    const slugs = () =>
      collectEntrySlugs({
        entryType: 'TERM',
        fetchPage: async ({ cursor, expectedVersion, fresh }) => {
          const key = JSON.stringify([cursor, expectedVersion]);
          const hit = cache.get(key);
          if (hit && !fresh) return hit;
          calls += 1;
          const generationChanged =
            expectedVersion !== null && expectedVersion !== active;
          const page: EntrySitemapPage = {
            page: generationChanged
              ? []
              : [{ slug: `${active}-${cursor ?? 'first'}`, updatedAt: 1 }],
            isDone: generationChanged || cursor !== null,
            continueCursor: generationChanged || cursor !== null ? '' : 'last',
            contentVersion: active,
            generationChanged,
          };
          if (!fresh) cache.set(key, page);
          return page;
        },
      }).then((records) => records.map((record) => record.slug));

    expect(await slugs()).toEqual(['v1-first', 'v1-last']);
    // From here on only the first page of v1 is cached, and no deploy drops it.
    cache.delete(JSON.stringify(['last', 'v1']));
    active = 'v2';
    expect(await slugs()).toEqual(['v2-first', 'v2-last']);
    calls = 0;
    expect(await slugs()).toEqual(['v2-first', 'v2-last']);
    // The changed answer and the first page. The last page comes from the cache.
    expect(calls).toBe(2);
    active = 'v3';
    expect(await slugs()).toEqual(['v3-first', 'v3-last']);
    active = 'v2';
    expect(await slugs()).toEqual(['v2-first', 'v2-last']);
  });

  test('fails if the generation changes twice', async () => {
    await expect(
      collectEntrySlugs({
        entryType: 'ACRONYM',
        fetchPage: async () => ({
          page: [],
          isDone: true,
          continueCursor: '',
          contentVersion: 'changing',
          generationChanged: true,
        }),
      }),
    ).rejects.toThrow(/changed twice/);
  });
});
