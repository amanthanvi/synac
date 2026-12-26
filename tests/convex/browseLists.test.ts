import { convexTest } from 'convex-test';
import type { FunctionReturnType } from 'convex/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api, internal } from '../../convex/_generated/api';
import { BROWSE_LIST_FORMAT } from '../../convex/lib/browseLists';
import schema from '../../convex/schema';
import { makeEntryRow, modules, seedDataset, stageDataset } from './helpers';

type TestConvex = ReturnType<typeof convexTest>;
type EntryType = 'TERM' | 'ACRONYM';
type Browse = FunctionReturnType<typeof api.publicBrowse.browse>;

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

function entry(
  title: string,
  updatedAt = 1,
  options: { entryType?: EntryType; tagged?: boolean } = {},
) {
  const { entryType = 'TERM', tagged = false } = options;
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return makeEntryRow({
    key: `${entryType}:${slug}`,
    entryType,
    slug,
    title,
    normalizedTitle: title.toLowerCase(),
    updatedAt,
    aliases: [`also ${title}`],
    summaryText: `About ${title}.`,
    tags: tagged ? [{ slug: 'malware', assignedBy: 'AUTO' }] : [],
    tagSlugs: tagged ? ['malware'] : [],
    citedSourceSlugs: [],
  });
}

function dataset(entries: Array<ReturnType<typeof entry>>) {
  return {
    tags: [
      {
        slug: 'malware',
        name: 'Malware',
        entryCount: entries.filter((row) => row.tagSlugs.length > 0).length,
      },
    ],
    sources: [],
    entries,
    relationships: [],
    redirects: [],
    tagRedirects: [],
  };
}

// In slug order, as the compiler emits them. Index order is not reading order:
// the index has "ré" after "rz".
const small = dataset([
  entry('RSA', 4, { entryType: 'ACRONYM' }),
  entry('(n, d)', 1),
  entry('802.1X', 1),
  entry('Ré', 2, { tagged: true }),
  entry('R-Z', 3),
  entry('RA', 1, { tagged: true }),
  entry('RZ', 2),
]);

function browse(
  t: TestConvex,
  args: Partial<Parameters<typeof browseArgs>[0]> = {},
): Promise<Browse> {
  return t.query(api.publicBrowse.browse, browseArgs(args));
}

function browseArgs(args: {
  entryType?: EntryType;
  letter?: string;
  page?: number;
  pageSize?: number;
  sort?: 'title' | 'updated';
  query?: string;
  tagSlug?: string | null;
}) {
  return {
    entryType: 'TERM' as const,
    letter: 'r',
    page: 1,
    pageSize: 50,
    sort: 'title' as const,
    query: '',
    tagSlug: null,
    ...args,
  };
}

function titles(result: Browse) {
  return result.entries.map((row) => row.title);
}

/** Adds more entries than one fixture batch can hold. */
async function insertEntries(
  t: TestConvex,
  prefix: string,
  count: number,
  options: { summaryText?: string; entryType?: EntryType } = {},
) {
  await t.run(async (ctx) => {
    for (let index = 0; index < count; index += 1) {
      const { senses: _senses, ...row } = entry(
        `${prefix}${String(index).padStart(5, '0')}`,
        index,
      );
      await ctx.db.insert('entries', { ...row, ...options, syncVersion: 'v1' });
    }
  });
}

async function lists(t: TestConvex) {
  return await t.run((ctx) => ctx.db.query('browseChunks').collect());
}

/** Leaves the database as functions without browse lists would have left it. */
async function dropLists(t: TestConvex) {
  for (const row of await lists(t))
    await t.run((ctx) => ctx.db.delete(row._id));
  await dropBuiltMark(t);
}

/** A build does this first, and sets the mark again when it is complete. */
async function dropBuiltMark(t: TestConvex) {
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('browseLists').collect())
      await ctx.db.delete(row._id);
  });
}

async function listsReady(t: TestConvex) {
  return (await t.query(internal.sync.status, {}))?.listsReady;
}

/** Every page that shows something different, for later comparison. */
async function everyPage(t: TestConvex) {
  const pages: Browse[] = [];
  for (const entryType of ['TERM', 'ACRONYM'] as const)
    for (const letter of ['r', 'z', '0-9', '('])
      for (const sort of ['title', 'updated'] as const)
        for (const pageSize of [1, 3, 100, Number.NaN])
          for (const page of [0, 1, 2, 9])
            pages.push(
              await browse(t, { entryType, letter, sort, pageSize, page }),
            );
  return pages;
}

/** Proof that a page came from the lists: a scan ignores what they hold. */
async function servedFromList(t: TestConvex, letter = 'r') {
  const row = (await lists(t)).find(
    (list) =>
      list.entryType === 'TERM' &&
      list.letter === letter &&
      list.sort === 'title',
  );
  if (!row) return false;
  await t.run((ctx) =>
    ctx.db.patch(row._id, {
      items: row.items.map((item) => ({ ...item, title: 'stored' })),
    }),
  );
  const result = await browse(t, { letter });
  await t.run((ctx) => ctx.db.patch(row._id, { items: row.items }));
  return result.entries[0]?.title === 'stored';
}

async function pendingBuilds(t: TestConvex) {
  return await t.run(
    async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (job) =>
          job.name === 'sync:buildBrowseLists' && job.state.kind === 'pending',
      ).length,
  );
}

describe('browse lists', () => {
  test('pages are the same from a scan and from the lists', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    expect(await servedFromList(t)).toBe(false);
    const scanned = await everyPage(t);

    await runScheduled(t);
    expect(await servedFromList(t)).toBe(true);
    expect(await everyPage(t)).toEqual(scanned);

    expect(titles(await browse(t))).toEqual(['R-Z', 'RA', 'Ré', 'RZ']);
    expect(titles(await browse(t, { sort: 'updated' }))).toEqual([
      'R-Z',
      'Ré',
      'RZ',
      'RA',
    ]);
    expect(await browse(t, { page: 2, pageSize: 3 })).toMatchObject({
      entries: [{ title: 'RZ' }],
      totalMatches: 4,
      hasMore: false,
    });
    expect(await browse(t, { page: 3, pageSize: 3 })).toMatchObject({
      entries: [],
      totalMatches: 4,
      hasMore: false,
    });
  });

  test('filters look at the whole letter, and an unknown tag is no filter', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await runScheduled(t);
    expect(await browse(t, { tagSlug: 'malware', pageSize: 1 })).toMatchObject({
      activeTag: { slug: 'malware' },
      entries: [{ title: 'RA' }],
      totalMatches: 2,
      hasMore: true,
    });
    expect(titles(await browse(t, { query: ' ALSO rz ' }))).toEqual(['RZ']);
    expect(await browse(t, { tagSlug: 'unknown' })).toMatchObject({
      activeTag: null,
      totalMatches: 4,
    });
    expect(titles(await browse(t, { letter: 'ra' }))).toEqual(['RA']);
  });

  test('an unchanged sync backfills content staged without lists', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await runScheduled(t);
    const built = await everyPage(t);
    await dropLists(t);

    await stageDataset(t, 'v1', small);
    expect(await everyPage(t)).toEqual(built);
    await runScheduled(t);
    expect(await servedFromList(t)).toBe(true);
    expect(await everyPage(t)).toEqual(built);

    const before = await lists(t);
    await stageDataset(t, 'v1', small);
    expect(await pendingBuilds(t)).toBe(0);
    expect(await lists(t)).toEqual(before);
  });

  test('a build that stopped partway is finished by the next sync', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await runScheduled(t);
    const built = await everyPage(t);
    const rows = await lists(t);
    await dropBuiltMark(t);
    await t.run(async (ctx) => {
      for (const row of rows.slice(60)) await ctx.db.delete(row._id);
    });
    expect(await everyPage(t)).toEqual(built);

    await stageDataset(t, 'v1', small);
    await runScheduled(t);
    expect(await lists(t)).toHaveLength(rows.length);
    expect(await everyPage(t)).toEqual(built);
  });

  test('lists in an older format are not used, and the next sync replaces them', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await runScheduled(t);
    expect(await servedFromList(t)).toBe(true);
    expect(await listsReady(t)).toBe(true);

    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('browseChunks').collect())
        await ctx.db.patch(row._id, { format: 0 });
      for (const row of await ctx.db.query('browseLists').collect())
        await ctx.db.patch(row._id, { format: 0 });
    });
    expect(await servedFromList(t)).toBe(false);
    expect(await listsReady(t)).toBe(false);

    // Started by hand partway, a build leaves old lists behind.
    const error = vi.spyOn(console, 'error').mockReturnValue();
    await t.mutation(internal.sync.buildBrowseLists, {
      syncVersion: 'v1',
      step: 30,
    });
    await runScheduled(t);
    expect(error).toHaveBeenCalledOnce();
    expect(await listsReady(t)).toBe(false);

    await stageDataset(t, 'v1', small);
    await runScheduled(t);
    expect(await servedFromList(t)).toBe(true);
    expect(await listsReady(t)).toBe(true);
  });

  test('two overlapping builds store each list once', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await stageDataset(t, 'v1', small);
    expect(await pendingBuilds(t)).toBeGreaterThan(1);
    await runScheduled(t);
    const rows = await lists(t);
    const names = rows.map((r) => `${r.entryType} ${r.letter} ${r.sort}`);
    expect(new Set(names).size).toBe(rows.length);
    expect(titles(await browse(t))).toEqual(['R-Z', 'RA', 'Ré', 'RZ']);
  });

  test('a new generation is served at once and replaces the old lists', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await runScheduled(t);
    const next = dataset([entry('RB', 9), entry('RA', 1, { tagged: true })]);
    const plan = await stageDataset(t, 'v2', { ...next, commit: false });
    expect(titles(await browse(t))).toEqual(['R-Z', 'RA', 'Ré', 'RZ']);

    await t.mutation(internal.sync.commit, {
      syncVersion: 'v2',
      manifestHash: plan.manifestHash,
    });
    expect(titles(await browse(t))).toEqual(['RA', 'RB']);
    await runScheduled(t);
    expect(await servedFromList(t)).toBe(true);
    expect(titles(await browse(t, { sort: 'updated' }))).toEqual(['RB', 'RA']);
    expect(new Set((await lists(t)).map((row) => row.syncVersion))).toEqual(
      new Set(['v2']),
    );
  });

  test('a build stops when its generation is no longer active', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v2', small);
    await runScheduled(t);
    const before = await lists(t);
    await t.mutation(internal.sync.buildBrowseLists, {
      syncVersion: 'v1',
      step: 0,
    });
    expect(await pendingBuilds(t)).toBe(0);
    expect(await lists(t)).toEqual(before);
  });

  test('lists left by a rollback serve the same content staged again', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await runScheduled(t);
    const built = await everyPage(t);
    const left = await lists(t);

    // Functions without lists replace the content and then restore it.
    await seedDataset(t, 'v2', dataset([entry('RB')]));
    await runScheduled(t);
    await dropLists(t);
    await seedDataset(t, 'v1', small);
    await t.run(async (ctx) => {
      for (const { _id, _creationTime, ...row } of left)
        await ctx.db.insert('browseChunks', row);
    });
    expect(await servedFromList(t)).toBe(true);
    expect(await everyPage(t)).toEqual(built);
    await runScheduled(t);
    expect(await lists(t)).toHaveLength(left.length);
    expect(await everyPage(t)).toEqual(built);
  });

  test('a list that lost a chunk is not used where the chunk is missing', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await insertEntries(t, 'Q', 130);
    const pages = async () => {
      const results: Browse[] = [];
      for (const page of [1, 2, 3, 4])
        for (const pageSize of [50, 100, 30])
          results.push(await browse(t, { letter: 'q', page, pageSize }));
      return results;
    };
    const scanned = await pages();
    await runScheduled(t);
    const rows = (await lists(t)).filter(
      (row) => row.letter === 'q' && row.sort === 'title' && row.total === 130,
    );
    expect(rows.map((row) => row.items.length)).toEqual([50, 50, 30]);
    expect(await pages()).toEqual(scanned);
    for (const { _id, _creationTime, ...row } of rows) {
      await t.run((ctx) => ctx.db.delete(_id));
      expect(await pages()).toEqual(scanned);
      await t.run((ctx) => ctx.db.insert('browseChunks', row));
    }
  });

  test('an abort leaves the active lists alone', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await runScheduled(t);
    const before = await lists(t);
    await stageDataset(t, 'v2', { ...dataset([entry('RB')]), commit: false });
    await t.mutation(internal.sync.abortPending, { syncVersion: 'v2' });
    await runScheduled(t);
    expect(await lists(t)).toEqual(before);
    expect(await servedFromList(t)).toBe(true);
  });

  test('a letter above the scan limit is complete once it has a list', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await insertEntries(t, 'Q', 1_200);
    expect((await browse(t, { letter: 'q' })).totalMatches).toBe(1_000);
    await runScheduled(t);
    const newest = await browse(t, { letter: 'q', sort: 'updated' });
    expect(newest).toMatchObject({ totalMatches: 1_200, hasMore: true });
    expect(newest.entries[0]?.title).toBe('Q01199');
    const last = await browse(t, { letter: 'q', page: 10, pageSize: 100 });
    expect(last.entries).toHaveLength(100);
    expect(last.entries.at(-1)?.title).toBe('Q00999');
    const stored = (await lists(t)).filter(
      (row) => row.letter === 'q' && row.sort === 'title',
    );
    expect(stored.flatMap((row) => row.items)).toHaveLength(1_000);
  });

  test('a letter too large for one step is scanned, and the others are not', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    const summaryText = 'x'.repeat(500_000);
    // Over 4 MiB, over 3,000 entries, and two items over 900 KB in one row.
    await insertEntries(t, 'Q', 9, { summaryText });
    await insertEntries(t, 'W', 3_001);
    await insertEntries(t, 'Y', 2, { summaryText });
    const warn = vi.spyOn(console, 'warn').mockReturnValue();
    await runScheduled(t);
    expect(warn.mock.calls.map(([text]) => String(text).slice(0, 6))).toEqual([
      'TERM q',
      'TERM w',
      'TERM y',
    ]);
    for (const letter of ['q', 'w', 'y'])
      expect(await servedFromList(t, letter)).toBe(false);
    expect((await browse(t, { letter: 'q' })).totalMatches).toBe(9);
    expect((await browse(t, { letter: 'w' })).totalMatches).toBe(1_000);
    expect((await browse(t, { letter: 'y' })).totalMatches).toBe(2);
    expect(await servedFromList(t, 'r')).toBe(true);
    expect(await listsReady(t)).toBe(true);
    await stageDataset(t, 'v1', small);
    expect(await pendingBuilds(t)).toBe(0);
  }, 30_000);

  test('stored rows look as their format number says', async () => {
    const t = convexTest(schema, modules);
    await seedDataset(t, 'v1', small);
    await runScheduled(t);
    const rows = (await lists(t)).filter(
      (row) => row.entryType === 'TERM' && row.letter === 'r',
    );
    // If this fails because you changed what is stored or how it is sorted,
    // raise BROWSE_LIST_FORMAT. Otherwise the site keeps serving the old lists.
    expect(BROWSE_LIST_FORMAT).toBe(1);
    expect(
      rows.map((row) => [row.sort, row.items.map((item) => item.title)]),
    ).toEqual([
      ['title', ['R-Z', 'RA', 'Ré', 'RZ']],
      ['updated', ['R-Z', 'Ré', 'RZ', 'RA']],
    ]);
    expect(rows[0]?.items[1]).toEqual({
      key: 'TERM:ra',
      entryType: 'TERM',
      slug: 'ra',
      title: 'RA',
      summaryText: 'About RA.',
      senseSummary: null,
      updatedAt: 1,
      tags: [{ slug: 'malware', name: 'Malware', assignedBy: 'AUTO' }],
    });
  });
});
