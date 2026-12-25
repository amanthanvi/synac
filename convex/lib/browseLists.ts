import { getDocumentSize } from 'convex/values';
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
 * A step reads every entry of a letter, and Convex stops a transaction at
 * 16 MiB. The largest letter has 849 entries, about 1.1 MB. In a corpus ten
 * times as large it had 8,490 entries, 11.2 MB. A letter above this limit gets
 * no list, and readers scan it. The build goes on with the next letter.
 */
const MAX_LETTER_BYTES = 12 * 1024 * 1024;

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

/** Steps run in order, so the last list exists only after a complete build. */
export async function hasBrowseLists(
  ctx: DatabaseCtx,
  syncVersion: string,
): Promise<boolean> {
  const last = LISTED_LETTERS.at(-1);
  if (!last) return true;
  const list = { syncVersion, ...last, sort: 'updated' as const };
  return (await chunksBetween(ctx, list, 0, 1).first()) !== null;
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
  const target = LISTED_LETTERS[step];
  if (!target) return false;
  const entries: Doc<'entries'>[] = [];
  let bytes = 0;
  for await (const entry of letterEntries(
    ctx,
    syncVersion,
    target.entryType,
    target.letter,
  )) {
    bytes += getDocumentSize(entry);
    if (bytes > MAX_LETTER_BYTES) return true;
    entries.push(entry);
  }
  const tags = await browseTags(ctx, syncVersion);
  for (const sort of ['title', 'updated'] as const) {
    const list = { syncVersion, ...target, sort };
    for await (const chunk of chunksBetween(ctx, list, 0, Infinity))
      await ctx.db.delete(chunk._id);
    sortForBrowse(entries, sort);
    const items = browseItems(entries.slice(0, MAX_LISTED_ITEMS), tags);
    // A letter without entries gets one empty chunk, which holds its total.
    let start = 0;
    do {
      await ctx.db.insert('browseChunks', {
        ...list,
        start,
        total: entries.length,
        items: items.slice(start, start + ITEMS_PER_CHUNK),
      });
      start += ITEMS_PER_CHUNK;
    } while (start < items.length);
  }
  return true;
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
    stored.push(...chunk.items);
    total = chunk.total;
  }
  // Past the end there is no chunk, but the first one still has the total.
  total ??= (await chunksBetween(ctx, list, 0, 1).first())?.total;
  if (total === undefined) return null;
  const items = stored.slice(from - start, to - start);
  // Fewer items than the total promises means that a chunk is missing.
  return items.length === Math.max(0, Math.min(total, to) - from)
    ? { items, total }
    : null;
}
