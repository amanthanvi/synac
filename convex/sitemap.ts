import { v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { query } from './_generated/server';
import { entryType } from './schema';
import { activeGeneration } from './lib/contentGeneration';
import { readSlugs } from './lib/slugLists';

const LIST_CURSOR = /^slugs:(\d+)$/;

/** `null` for a cursor that a walk over the entries returned. */
function listPosition(cursor: string | null): number | null {
  if (cursor === null) return 0;
  const position = LIST_CURSOR.exec(cursor)?.[1];
  return position === undefined ? null : Number(position);
}

/**
 * Entry slugs for the sitemaps; callers page through with the cursor. Pages
 * come from the generation's slug lists and can hold more than `numItems`.
 * While those lists are missing, each page walks `numItems` entries.
 */
export const entrySlugsPage = query({
  args: {
    entryType,
    paginationOpts: paginationOptsValidator,
    expectedVersion: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const expectedVersion = args.expectedVersion ?? null;
    const generation = await activeGeneration(ctx);
    if (!generation) {
      return {
        page: [],
        isDone: true,
        continueCursor: '',
        contentVersion: null,
        generationChanged: expectedVersion !== null,
      };
    }
    if (expectedVersion !== null && expectedVersion !== generation.version) {
      return {
        page: [],
        isDone: true,
        continueCursor: '',
        contentVersion: generation.version,
        generationChanged: true,
      };
    }
    const position = listPosition(args.paginationOpts.cursor);
    const listed =
      position === null
        ? null
        : await readSlugs(ctx, generation.version, args.entryType, position);
    if (listed) {
      return {
        page: listed.slugs,
        isDone: listed.nextPosition === null,
        continueCursor:
          listed.nextPosition === null ? '' : `slugs:${listed.nextPosition}`,
        contentVersion: generation.version,
        generationChanged: false,
      };
    }
    // A list cursor means nothing to the walk below, so the caller starts over.
    if (args.paginationOpts.cursor !== null && position !== null) {
      return {
        page: [],
        isDone: true,
        continueCursor: '',
        contentVersion: generation.version,
        generationChanged: true,
      };
    }
    const page = await ctx.db
      .query('entries')
      .withIndex('by_syncVersion_and_entryType_and_slug', (q) =>
        q.eq('syncVersion', generation.version).eq('entryType', args.entryType),
      )
      .paginate(args.paginationOpts);
    return {
      ...page,
      page: page.page.map((entry) => ({
        slug: entry.slug,
        updatedAt: entry.updatedAt,
      })),
      contentVersion: generation.version,
      generationChanged: false,
    };
  },
});

export const tagSlugs = query({
  args: {},
  handler: async (ctx) => {
    const generation = await activeGeneration(ctx);
    if (!generation) return [];
    const tags = await ctx.db
      .query('tags')
      .withIndex('by_syncVersion_and_slug', (q) =>
        q.eq('syncVersion', generation.version),
      )
      .take(1000);
    return tags.map((tag) => ({ slug: tag.slug }));
  },
});

export const sourceSlugs = query({
  args: {},
  handler: async (ctx) => {
    const generation = await activeGeneration(ctx);
    if (!generation) return [];
    const sources = await ctx.db
      .query('sources')
      .withIndex('by_syncVersion_and_slug', (q) =>
        q.eq('syncVersion', generation.version),
      )
      .take(1000);
    return sources.map((source) => ({
      slug: source.slug,
      lastVerifiedAt: source.lastVerifiedAt,
    }));
  },
});
