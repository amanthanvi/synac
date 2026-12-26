import { getConvexSize, getDocumentSize } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';

type DatabaseCtx = Pick<QueryCtx | MutationCtx, 'db'>;
type EntryType = Doc<'entries'>['entryType'];
type BrowseList = Pick<
  Doc<'browseChunks'>,
  'syncVersion' | 'entryType' | 'letter' | 'sort'
>;
export type BrowseItem = Doc<'browseChunks'>['items'][number];

export const BROWSE_PAGE_MAX = 10;
export const BROWSE_PAGE_SIZE_MAX = 100;
/** No page shows an item past this position, so lists end here. */
const MAX_LISTED_ITEMS = BROWSE_PAGE_MAX * BROWSE_PAGE_SIZE_MAX;
/** One page of the website, which then reads exactly one chunk. */
const ITEMS_PER_CHUNK = 50;
/**
 * A step reads every entry of a letter. Convex stops a transaction at 16 MiB and
 * its code after one second, and a letter of 11.2 MB took 0.9 seconds on a fast
 * PC. The largest letter today has 849 entries, about 1.1 MB. A letter above
 * one of these limits gets no list, and readers scan it.
 */
const MAX_LETTER_BYTES = 4 * 1024 * 1024;
const MAX_LETTER_ENTRIES = 3_000;
/** Below the 1 MiB that Convex allows for a document. Today's largest is 21 KB. */
const MAX_CHUNK_BYTES = 900_000;
/**
 * Raise this when `browseItems`, `sortForBrowse` or the letters change. Readers
 * then ignore lists from older code, and the next sync replaces them. A new
 * stored field has to be optional in the schema, because Convex checks the old
 * rows against it when the functions are deployed.
 */
export const BROWSE_LIST_FORMAT = 1;

/** The build goes through these in order, one per step. */
const LISTED_LETTERS = (['TERM', 'ACRONYM'] as const).flatMap((entryType) =>
  [...'abcdefghijklmnopqrstuvwxyz', '0-9'].map((letter) => ({
    entryType,
    letter,
  })),
);

export async function browseTags(ctx: DatabaseCtx, syncVersion: string) {
  return await ctx.db
    .query('tags')
    .withIndex('by_syncVersion_and_slug', (q) =>
      q.eq('syncVersion', syncVersion),
    )
    .take(500);
}

/** Entries of one letter in index order, which is not the order readers get. */
export function letterEntries(
  ctx: DatabaseCtx,
  syncVersion: string,
  entryType: EntryType,
  letter: string,
) {
  const [start, end] =
    letter === '0-9' ? ['0', '9\uffff'] : [letter, `${letter}\uffff`];
  return ctx.db
    .query('entries')
    .withIndex('by_syncVersion_and_entryType_and_normalizedTitle', (q) =>
      q
        .eq('syncVersion', syncVersion)
        .eq('entryType', entryType)
        .gte('normalizedTitle', start)
        .lt('normalizedTitle', end),
    );
}

export function sortForBrowse(
  entries: Doc<'entries'>[],
  sort: BrowseList['sort'],
) {
  entries.sort(
    (a, b) =>
      (sort === 'updated' ? b.updatedAt - a.updatedAt : 0) ||
      a.normalizedTitle.localeCompare(b.normalizedTitle),
  );
}

/** What a list shows of each entry. Scans and stored lists both use this. */
export function browseItems(
  entries: Doc<'entries'>[],
  tags: Doc<'tags'>[],
): BrowseItem[] {
  const names = new Map(tags.map((tag) => [tag.slug, tag.name]));
  return entries.map((entry) => ({
    key: entry.key,
    entryType: entry.entryType,
    slug: entry.slug,
    title: entry.title,
    summaryText: entry.summaryText ?? null,
    senseSummary: entry.senseSummary ?? null,
    updatedAt: entry.updatedAt,
    tags: (entry.tags ?? []).flatMap(({ slug, assignedBy }) => {
      const name = names.get(slug);
      return name === undefined ? [] : [{ slug, name, assignedBy }];
    }),
  }));
}

/** Chunks that start at `from` or later, and before `to`. */
function chunksBetween(
  ctx: DatabaseCtx,
  list: BrowseList,
  from: number,
  to: number,
) {
  return ctx.db
    .query('browseChunks')
    .withIndex(
      'by_syncVersion_and_entryType_and_letter_and_sort_and_start',
      (q) =>
        q
          .eq('syncVersion', list.syncVersion)
          .eq('entryType', list.entryType)
          .eq('letter', list.letter)
          .eq('sort', list.sort)
          .gte('start', from)
          .lt('start', to),
    );
}

function builtLists(ctx: DatabaseCtx, syncVersion: string) {
  return ctx.db
    .query('browseLists')
    .withIndex('by_syncVersion', (q) => q.eq('syncVersion', syncVersion));
}

export async function hasBrowseLists(
  ctx: DatabaseCtx,
  syncVersion: string,
): Promise<boolean> {
  const built = await builtLists(ctx, syncVersion).first();
  return built?.format === BROWSE_LIST_FORMAT;
}

/** Looks at every letter, because a build can be started partway by hand. */
async function finishBrowseLists(
  ctx: MutationCtx,
  syncVersion: string,
): Promise<void> {
  for (const letter of LISTED_LETTERS)
    for (const sort of ['title', 'updated'] as const) {
      const list = { syncVersion, ...letter, sort };
      const first = await chunksBetween(ctx, list, 0, 1).first();
      if (first?.format !== BROWSE_LIST_FORMAT) {
        console.error(
          `no browse list for ${letter.entryType} ${letter.letter}`,
        );
        return;
      }
    }
  if (await hasBrowseLists(ctx, syncVersion)) return;
  await ctx.db.insert('browseLists', {
    syncVersion,
    format: BROWSE_LIST_FORMAT,
  });
}

/**
 * Stores one letter in both sort orders, in place of what is stored for it.
 * `false` means there are no more letters.
 */
export async function buildBrowseListStep(
  ctx: MutationCtx,
  syncVersion: string,
  step: number,
): Promise<boolean> {
  if (step === 0)
    for await (const built of builtLists(ctx, syncVersion))
      await ctx.db.delete(built._id);
  const target = LISTED_LETTERS[step];
  if (!target) {
    await finishBrowseLists(ctx, syncVersion);
    return false;
  }
  const entries: Doc<'entries'>[] = [];
  let bytes = 0;
  for await (const entry of letterEntries(
    ctx,
    syncVersion,
    target.entryType,
    target.letter,
  )) {
    bytes += getDocumentSize(entry);
    entries.push(entry);
    if (bytes > MAX_LETTER_BYTES || entries.length > MAX_LETTER_ENTRIES) break;
  }
  let skipped = bytes > MAX_LETTER_BYTES || entries.length > MAX_LETTER_ENTRIES;
  const tags = await browseTags(ctx, syncVersion);
  const lists = (['title', 'updated'] as const).map((sort) => {
    sortForBrowse(entries, sort);
    const items = browseItems(entries.slice(0, MAX_LISTED_ITEMS), tags);
    // A letter without entries gets one empty chunk, which holds its total.
    const chunks = [items.slice(0, ITEMS_PER_CHUNK)];
    for (let at = ITEMS_PER_CHUNK; at < items.length; at += ITEMS_PER_CHUNK)
      chunks.push(items.slice(at, at + ITEMS_PER_CHUNK));
    return { sort, chunks };
  });
  skipped ||= lists.some(({ chunks }) =>
    chunks.some((items) => getConvexSize(items) > MAX_CHUNK_BYTES),
  );
  if (skipped)
    console.warn(
      `${target.entryType} ${target.letter} is too large for a browse list (${entries.length} entries or more, ${bytes} bytes), so readers scan it`,
    );
  for (const { sort, chunks } of lists) {
    const list = { syncVersion, ...target, sort };
    for await (const chunk of chunksBetween(ctx, list, 0, Infinity))
      await ctx.db.delete(chunk._id);
    for (const [index, items] of (skipped ? [[]] : chunks).entries())
      await ctx.db.insert('browseChunks', {
        ...list,
        start: index * ITEMS_PER_CHUNK,
        total: skipped ? 0 : entries.length,
        format: BROWSE_LIST_FORMAT,
        skipped,
        items,
      });
  }
  return true;
}

function isUsable(chunk: Doc<'browseChunks'>): boolean {
  return chunk.format === BROWSE_LIST_FORMAT && !chunk.skipped;
}

/**
 * Items `from` up to `to` of a list, and how many entries its letter has.
 * `null` means the list is missing, and the caller has to scan the letter.
 */
export async function readBrowseList(
  ctx: DatabaseCtx,
  list: BrowseList,
  from: number,
  to: number,
): Promise<{ items: BrowseItem[]; total: number } | null> {
  const start = from - (from % ITEMS_PER_CHUNK);
  const stored: BrowseItem[] = [];
  let total: number | undefined;
  for await (const chunk of chunksBetween(ctx, list, start, to)) {
    if (!isUsable(chunk)) return null;
    stored.push(...chunk.items);
    total = chunk.total;
  }
  if (total === undefined) {
    // Past the end there is no chunk, but the first one still has the total.
    const first = await chunksBetween(ctx, list, 0, 1).first();
    if (!first || !isUsable(first)) return null;
    total = first.total;
  }
  const items = stored.slice(from - start, to - start);
  // Fewer items than the total promises means that a chunk is missing.
  return items.length === Math.max(0, Math.min(total, to) - from)
    ? { items, total }
    : null;
}
