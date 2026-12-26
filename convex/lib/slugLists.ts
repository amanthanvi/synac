import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';

type DatabaseCtx = Pick<QueryCtx | MutationCtx, 'db'>;
type EntryType = Doc<'entries'>['entryType'];
type EntrySlug = Pick<Doc<'entries'>, 'entryType' | 'slug' | 'updatedAt'>;

/**
 * Most slugs one read returns. Convex rejects arrays above 8,192 items, and the
 * web app caches each read as one item of at most 2 MB: 8,000 slugs at the
 * 120-character limit come to about 1.4 MB.
 */
const MAX_SLUGS_PER_READ = 8_000;
const ENTRIES_PER_STEP = 500;
const CHUNKS_PER_DELETE = 200;

async function slugLists(ctx: DatabaseCtx, syncVersion: string) {
  return await ctx.db
    .query('slugLists')
    .withIndex('by_syncVersion', (q) => q.eq('syncVersion', syncVersion))
    .unique();
}

export async function hasSlugLists(
  ctx: DatabaseCtx,
  syncVersion: string,
): Promise<boolean> {
  return (await slugLists(ctx, syncVersion))?.ready ?? false;
}

/**
 * Creates empty lists for a generation. Rows can already exist for it when a
 * rollback removed the functions that prune them. Those go first. If more are
 * left than one call deletes, no lists are created, and the rebuild calls again.
 */
export async function startSlugLists(
  ctx: MutationCtx,
  syncVersion: string,
): Promise<void> {
  const lists = await slugLists(ctx, syncVersion);
  if (lists) await ctx.db.delete(lists._id);
  const leftovers = await ctx.db
    .query('slugChunks')
    .withIndex('by_syncVersion', (q) => q.eq('syncVersion', syncVersion))
    .take(CHUNKS_PER_DELETE);
  for (const chunk of leftovers) await ctx.db.delete(chunk._id);
  if (leftovers.length === CHUNKS_PER_DELETE) return;
  await ctx.db.insert('slugLists', {
    syncVersion,
    ready: false,
    TERM: { count: 0, lastSlug: '' },
    ACRONYM: { count: 0, lastSlug: '' },
  });
}

/**
 * Appends entries in the transaction that stages them. Entries of one type
 * must arrive in slug order, which is the order readers get. If they do not,
 * the lists are dropped here and rebuilt from the entries after the commit.
 * `false` means there are no lists to append to, or no longer.
 */
export async function appendSlugs(
  ctx: MutationCtx,
  syncVersion: string,
  entries: EntrySlug[],
): Promise<boolean> {
  const lists = await slugLists(ctx, syncVersion);
  if (!lists) return false;
  const progress = { TERM: lists.TERM, ACRONYM: lists.ACRONYM };
  for (const entryType of ['TERM', 'ACRONYM'] as const) {
    const slugs = entries
      .filter((entry) => entry.entryType === entryType)
      .map(({ slug, updatedAt }) => ({ slug, updatedAt }));
    if (slugs.length === 0) continue;
    const { count: start } = progress[entryType];
    let { lastSlug } = progress[entryType];
    for (const { slug } of slugs) {
      if (slug <= lastSlug) {
        await ctx.db.delete(lists._id);
        return false;
      }
      lastSlug = slug;
    }
    await ctx.db.insert('slugChunks', { syncVersion, entryType, start, slugs });
    progress[entryType] = { count: start + slugs.length, lastSlug };
  }
  await ctx.db.patch(lists._id, progress);
  return true;
}

/**
 * Lets readers use the lists once they hold every entry of the generation.
 * Incomplete lists are dropped, so that a rebuild starts from nothing.
 */
export async function finishSlugLists(
  ctx: MutationCtx,
  syncVersion: string,
  entryCount: number,
): Promise<boolean> {
  const lists = await slugLists(ctx, syncVersion);
  if (!lists) return false;
  if (lists.ready) return true;
  if (lists.TERM.count + lists.ACRONYM.count !== entryCount) {
    await ctx.db.delete(lists._id);
    return false;
  }
  await ctx.db.patch(lists._id, { ready: true });
  return true;
}

/**
 * One bounded step of a rebuild from stored entries. After `failed` the lists
 * are gone, so the next sync starts a new rebuild instead of repeating this one.
 */
export async function rebuildSlugListsStep(
  ctx: MutationCtx,
  syncVersion: string,
  entryCount: number,
): Promise<'more' | 'done' | 'failed'> {
  const lists = await slugLists(ctx, syncVersion);
  if (lists?.ready) return 'done';
  if (!lists) {
    await startSlugLists(ctx, syncVersion);
    return 'more';
  }
  for (const entryType of ['TERM', 'ACRONYM'] as const) {
    const entries = await ctx.db
      .query('entries')
      .withIndex('by_syncVersion_and_entryType_and_slug', (q) =>
        q
          .eq('syncVersion', syncVersion)
          .eq('entryType', entryType)
          .gt('slug', lists[entryType].lastSlug),
      )
      .take(ENTRIES_PER_STEP);
    if (entries.length > 0) {
      if (await appendSlugs(ctx, syncVersion, entries)) return 'more';
      console.error('stored entries repeat a slug or are out of slug order');
      return 'failed';
    }
  }
  if (await finishSlugLists(ctx, syncVersion, entryCount)) return 'done';
  console.error(`rebuilt slug lists do not hold ${entryCount} entries`);
  return 'failed';
}

/**
 * Reads slugs from a position in a generation's list. `null` means the lists
 * are not ready, or a rebuild moved the rows since the caller got its position.
 */
export async function readSlugs(
  ctx: DatabaseCtx,
  syncVersion: string,
  entryType: EntryType,
  position: number,
): Promise<{
  slugs: Doc<'slugChunks'>['slugs'];
  nextPosition: number | null;
} | null> {
  const lists = await slugLists(ctx, syncVersion);
  if (!lists?.ready) return null;
  const chunks = ctx.db
    .query('slugChunks')
    .withIndex('by_syncVersion_and_entryType_and_start', (q) =>
      q
        .eq('syncVersion', syncVersion)
        .eq('entryType', entryType)
        .gte('start', position),
    );
  const slugs: Doc<'slugChunks'>['slugs'] = [];
  for await (const chunk of chunks) {
    if (chunk.start !== position + slugs.length) return null;
    if (
      slugs.length > 0 &&
      slugs.length + chunk.slugs.length > MAX_SLUGS_PER_READ
    )
      return { slugs, nextPosition: chunk.start };
    slugs.push(...chunk.slugs);
  }
  // This also catches a position that no row starts at.
  if (position + slugs.length !== lists[entryType].count) return null;
  return { slugs, nextPosition: null };
}
