import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api, internal } from '../../convex/_generated/api';
import {
  appendSlugs,
  finishSlugLists,
  startSlugLists,
} from '../../convex/lib/slugLists';
import schema from '../../convex/schema';
import { makeEntryRow, modules, seedDataset, stageDataset } from './helpers';

type TestConvex = ReturnType<typeof convexTest>;
type EntryType = 'TERM' | 'ACRONYM';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function runScheduled(t: TestConvex) {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

function entry(entryType: EntryType, slug: string, updatedAt = 1) {
  return makeEntryRow({
    key: `${entryType}:${slug}`,
    entryType,
    slug,
    updatedAt,
    tags: [],
    tagSlugs: [],
    citedSourceSlugs: [],
  });
}

function dataset(entries: Array<ReturnType<typeof entry>>) {
  return {
    tags: [],
    sources: [],
    entries,
    relationships: [],
    redirects: [],
    tagRedirects: [],
  };
}

const small = dataset([
  entry('ACRONYM', 'aes', 5),
  entry('TERM', 'a-b', 1),
  entry('TERM', 'a1', 2),
  entry('TERM', 'ab', 3),
]);
const smallTerms = [
  { slug: 'a-b', updatedAt: 1 },
  { slug: 'a1', updatedAt: 2 },
  { slug: 'ab', updatedAt: 3 },
];

async function readAll(
  t: TestConvex,
  entryType: EntryType,
  numItems = 1,
): Promise<{
  slugs: Array<{ slug: string; updatedAt: number }>;
  pages: number;
}> {
  const slugs: Array<{ slug: string; updatedAt: number }> = [];
  let cursor: string | null = null;
  let version: string | null = null;
  for (let pages = 1; ; pages += 1) {
    const page: Awaited<
      ReturnType<typeof t.query<typeof api.sitemap.entrySlugsPage>>
    > = await t.query(api.sitemap.entrySlugsPage, {
      entryType,
      paginationOpts: { numItems, cursor },
      expectedVersion: version,
    });
    if (page.generationChanged) throw new Error('generation changed');
    slugs.push(...page.page);
    if (page.isDone) return { slugs, pages };
    cursor = page.continueCursor;
    version = page.contentVersion;
  }
}

async function slugRows(t: TestConvex) {
  return await t.run(async (ctx) => ({
    lists: await ctx.db.query('slugLists').collect(),
    chunks: await ctx.db.query('slugChunks').collect(),
  }));
}

/** Leaves the database as functions without slug lists would have left it. */
async function dropSlugRows(t: TestConvex) {
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('slugLists').collect())
      await ctx.db.delete(row._id);
    for (const row of await ctx.db.query('slugChunks').collect())
      await ctx.db.delete(row._id);
  });
}

async function pendingFunctions(t: TestConvex) {
  return await t.run(
    async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (job) => job.state.kind === 'pending',
      ).length,
  );
}

describe('entry slug lists', () => {
  test('a commit serves both lists in one page, equal to a walk', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    const terms = await readAll(t, 'TERM');
    const acronyms = await readAll(t, 'ACRONYM');
    expect(terms).toEqual({ slugs: smallTerms, pages: 1 });
    expect(acronyms.slugs).toEqual([{ slug: 'aes', updatedAt: 5 }]);

    await dropSlugRows(t);
    const walked = await readAll(t, 'TERM');
    expect(walked.pages).toBeGreaterThan(1);
    expect(walked.slugs).toEqual(terms.slugs);
    expect((await readAll(t, 'ACRONYM')).slugs).toEqual(acronyms.slugs);
  });

  test('staged lists stay out of reach until the commit', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    const plan = await stageDataset(t, 'v2', {
      ...dataset([entry('TERM', 'new')]),
      commit: false,
    });
    expect((await slugRows(t)).lists).toMatchObject([
      { syncVersion: 'v1', ready: true },
      { syncVersion: 'v2', ready: false },
    ]);
    expect((await readAll(t, 'TERM')).slugs).toEqual(smallTerms);

    await t.mutation(internal.sync.commit, {
      syncVersion: 'v2',
      manifestHash: plan.manifestHash,
    });
    expect((await readAll(t, 'TERM')).slugs).toEqual([
      { slug: 'new', updatedAt: 1 },
    ]);
    expect((await readAll(t, 'ACRONYM')).slugs).toEqual([]);
  });

  test('an unchanged sync backfills content staged without lists', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await dropSlugRows(t);

    await stageDataset(t, 'v1', small);
    expect((await readAll(t, 'TERM')).slugs).toEqual(smallTerms);
    await runScheduled(t);
    expect(await readAll(t, 'TERM')).toEqual({ slugs: smallTerms, pages: 1 });
    expect((await readAll(t, 'ACRONYM')).slugs).toEqual([
      { slug: 'aes', updatedAt: 5 },
    ]);

    const before = await slugRows(t);
    await stageDataset(t, 'v1', small);
    expect(await pendingFunctions(t)).toBe(0);
    expect(await slugRows(t)).toEqual(before);
  });

  test('an unchanged sync keeps what a running rebuild has stored', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await dropSlugRows(t);
    for (let step = 0; step < 2; step += 1)
      await t.mutation(internal.sync.rebuildSlugLists, { syncVersion: 'v1' });
    const partial = await slugRows(t);
    expect(partial.lists).toMatchObject([{ ready: false }]);
    expect(partial.chunks).toHaveLength(1);

    await stageDataset(t, 'v1', small);
    await runScheduled(t);
    const done = await slugRows(t);
    expect(done.lists).toMatchObject([{ ready: true }]);
    expect(done.chunks.map((row) => row._id)).toContain(partial.chunks[0]?._id);
    expect(await readAll(t, 'TERM')).toEqual({ slugs: smallTerms, pages: 1 });
  });

  test('readers get complete lists at every step of a rebuild', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await dropSlugRows(t);
    let ready = false;
    for (let step = 0; step < 10 && !ready; step += 1) {
      ({ ready } = await t.mutation(internal.sync.rebuildSlugLists, {
        syncVersion: 'v1',
      }));
      expect((await readAll(t, 'TERM')).slugs).toEqual(smallTerms);
      expect((await readAll(t, 'ACRONYM')).slugs).toEqual([
        { slug: 'aes', updatedAt: 5 },
      ]);
    }
    expect(ready).toBe(true);
  });

  test('a walk continues when the lists become ready under it', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await dropSlugRows(t);
    const first = await t.query(api.sitemap.entrySlugsPage, {
      entryType: 'TERM',
      paginationOpts: { numItems: 1, cursor: null },
    });
    expect(first.page).toEqual(smallTerms.slice(0, 1));
    await stageDataset(t, 'v1', small);
    await runScheduled(t);
    expect((await readAll(t, 'TERM')).pages).toBe(1);
    const second = await t.query(api.sitemap.entrySlugsPage, {
      entryType: 'TERM',
      paginationOpts: { numItems: 1, cursor: first.continueCursor },
      expectedVersion: first.contentVersion,
    });
    expect(second.page).toEqual(smallTerms.slice(1, 2));
  });

  test('a rebuild with a wrong count reports it, and the next one can succeed', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await dropSlugRows(t);
    const setCount = (entryCount: number) =>
      t.run(async (ctx) => {
        const meta = await ctx.db.query('syncMeta').unique();
        if (meta) await ctx.db.patch(meta._id, { entryCount });
      });
    const ready = async () =>
      (await t.query(internal.sync.status, {}))?.listsReady;
    const error = vi.spyOn(console, 'error').mockReturnValue();
    await setCount(99);
    await stageDataset(t, 'v1', small);
    await runScheduled(t);
    expect(error).toHaveBeenCalledOnce();
    expect(await ready()).toBe(false);
    expect((await readAll(t, 'TERM')).slugs).toEqual(smallTerms);

    await setCount(small.entries.length);
    await stageDataset(t, 'v1', small);
    await runScheduled(t);
    expect(await ready()).toBe(true);
    expect(await readAll(t, 'TERM')).toEqual({ slugs: smallTerms, pages: 1 });
  });

  test('a rebuild stops at entries that repeat a slug', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await t.run(async (ctx) => {
      const row = await ctx.db.query('entries').first();
      if (!row) return;
      const { _id, _creationTime, ...copy } = row;
      await ctx.db.insert('entries', { ...copy, key: `${copy.key}-copy` });
    });
    await dropSlugRows(t);
    const error = vi.spyOn(console, 'error').mockReturnValue();
    await stageDataset(t, 'v1', small);
    await runScheduled(t);
    expect(error).toHaveBeenCalledOnce();
    expect(await pendingFunctions(t)).toBe(0);
    expect((await t.query(internal.sync.status, {}))?.listsReady).toBe(false);
  });

  test('a list that lost its last row is not used', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await t.run(async (ctx) => {
      const rows = await ctx.db.query('slugChunks').collect();
      const last = rows.filter((row) => row.entryType === 'TERM').at(-1);
      if (last) await ctx.db.delete(last._id);
    });
    expect((await readAll(t, 'TERM')).slugs).toEqual(smallTerms);
  });

  test('a position from before a rebuild starts the list over', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    const read = (cursor: string | null) =>
      t.query(api.sitemap.entrySlugsPage, {
        entryType: 'TERM',
        paginationOpts: { numItems: 1, cursor },
        expectedVersion: 'v1',
      });
    // The rows start at 0 and hold all three slugs, so none starts at 2.
    expect(await read('slugs:2')).toMatchObject({
      page: [],
      contentVersion: 'v1',
      generationChanged: true,
    });
    await dropSlugRows(t);
    for (const cursor of ['slugs:0', 'slugs:2'])
      expect(await read(cursor)).toMatchObject({ generationChanged: true });
    expect((await read(null)).generationChanged).toBe(false);
  });

  test('two overlapping rebuilds do not repeat slugs', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await dropSlugRows(t);
    for (let step = 0; step < 3; step += 1) {
      await stageDataset(t, 'v1', small);
      await t.mutation(internal.sync.rebuildSlugLists, { syncVersion: 'v1' });
    }
    await runScheduled(t);
    expect(await readAll(t, 'TERM')).toEqual({ slugs: smallTerms, pages: 1 });
  });

  test('a rebuild stops when its generation is no longer active', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await seedDataset(t, 'v2', dataset([entry('TERM', 'new')]));
    await runScheduled(t);
    expect(
      await t.mutation(internal.sync.rebuildSlugLists, { syncVersion: 'v1' }),
    ).toEqual({ ready: false });
    expect(await pendingFunctions(t)).toBe(0);
    const rows = await slugRows(t);
    expect(rows.lists.map((row) => row.syncVersion)).toEqual(['v2']);
    expect(rows.chunks.map((row) => row.syncVersion)).toEqual(['v2']);
  });

  test('a generation staged partly without lists is walked, then rebuilt', async () => {
    const t = convexTest(schema, modules);
    const plan = await stageDataset(t, 'v1', { ...small, commit: false });
    await t.run(async (ctx) => {
      const chunk = await ctx.db.query('slugChunks').first();
      const lists = await ctx.db.query('slugLists').unique();
      if (!chunk || !lists) throw new Error('nothing was staged');
      await ctx.db.delete(chunk._id);
      await ctx.db.patch(lists._id, { TERM: { count: 0, lastSlug: '' } });
    });
    await t.mutation(internal.sync.commit, {
      syncVersion: 'v1',
      manifestHash: plan.manifestHash,
    });
    const walked = await readAll(t, 'TERM');
    expect(walked.pages).toBeGreaterThan(1);
    expect(walked.slugs).toEqual(smallTerms);
    await runScheduled(t);
    expect(await readAll(t, 'TERM')).toEqual({ slugs: smallTerms, pages: 1 });
  });

  test('entries staged out of slug order still give an ordered list', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(
      t,
      'v1',
      dataset([entry('TERM', 'b', 2), entry('TERM', 'a', 1)]),
    );
    const ordered = [
      { slug: 'a', updatedAt: 1 },
      { slug: 'b', updatedAt: 2 },
    ];
    expect((await readAll(t, 'TERM')).slugs).toEqual(ordered);
    await runScheduled(t);
    expect(await readAll(t, 'TERM')).toEqual({ slugs: ordered, pages: 1 });
  });

  test('rows left from an earlier copy of a generation are not repeated', async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (let index = 0; index < 250; index += 1)
        await ctx.db.insert('slugChunks', {
          syncVersion: 'v1',
          entryType: 'TERM',
          start: index,
          slugs: [{ slug: `stale-${index}`, updatedAt: 0 }],
        });
    });
    await seedDataset(t, 'v1', small);
    expect((await readAll(t, 'TERM')).slugs).toEqual(smallTerms);
    await runScheduled(t);
    expect(await readAll(t, 'TERM')).toEqual({ slugs: smallTerms, pages: 1 });
  });

  test('an abort removes staged lists and a prune removes stale ones', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await stageDataset(t, 'v2', {
      ...dataset([entry('TERM', 'new')]),
      commit: false,
    });
    await t.mutation(internal.sync.abortPending, { syncVersion: 'v2' });
    await runScheduled(t);
    let rows = await slugRows(t);
    expect(rows.lists.map((row) => row.syncVersion)).toEqual(['v1']);
    expect(new Set(rows.chunks.map((row) => row.syncVersion))).toEqual(
      new Set(['v1']),
    );

    await seedDataset(t, 'v3', dataset([entry('TERM', 'next')]));
    await runScheduled(t);
    rows = await slugRows(t);
    expect(rows.lists.map((row) => row.syncVersion)).toEqual(['v3']);
    expect(rows.chunks.map((row) => row.syncVersion)).toEqual(['v3']);
  });

  test('long lists span pages and a new generation stops the list', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    const slugs = Array.from({ length: 20_001 }, (_, index) => ({
      entryType: 'TERM' as const,
      slug: `t${String(index).padStart(6, '0')}`,
      updatedAt: index,
    }));
    await t.run(async (ctx) => {
      await startSlugLists(ctx, 'v1');
      for (let index = 0; index < slugs.length; index += 700)
        await appendSlugs(ctx, 'v1', slugs.slice(index, index + 700));
      await finishSlugLists(ctx, 'v1', slugs.length);
    });
    const all = await readAll(t, 'TERM');
    expect(all.pages).toBe(3);
    expect(all.slugs).toEqual(
      slugs.map(({ slug, updatedAt }) => ({ slug, updatedAt })),
    );

    const first = await t.query(api.sitemap.entrySlugsPage, {
      entryType: 'TERM',
      paginationOpts: { numItems: 500, cursor: null },
    });
    expect(first.page.length).toBeLessThanOrEqual(8_192);
    await stageDataset(t, 'v2', dataset([entry('TERM', 'new')]));
    expect(
      await t.query(api.sitemap.entrySlugsPage, {
        entryType: 'TERM',
        paginationOpts: { numItems: 500, cursor: first.continueCursor },
        expectedVersion: first.contentVersion,
      }),
    ).toMatchObject({
      page: [],
      contentVersion: 'v2',
      generationChanged: true,
    });
  });
});
