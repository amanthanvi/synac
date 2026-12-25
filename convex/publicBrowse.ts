import { v } from 'convex/values';
import { query } from './_generated/server';
import { browseSort, entryType } from './schema';
import type { EntrySummary } from './publicEntries';
import {
  BROWSE_PAGE_MAX,
  BROWSE_PAGE_SIZE_MAX,
  browseItems,
  browseTags,
  letterEntries,
  readBrowseList,
  sortForBrowse,
} from './lib/browseLists';
import { activeGeneration } from './lib/contentGeneration';

// Filtered pages, and letters without a stored list, scan at most this many
// index rows. In a letter larger than this, entries past it are not found.
const LETTER_SCAN_LIMIT = 1000;

export const browse = query({
  args: {
    entryType,
    letter: v.string(),
    page: v.number(),
    pageSize: v.number(),
    sort: browseSort,
    query: v.string(),
    tagSlug: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    const generation = await activeGeneration(ctx);
    if (!generation) {
      return {
        activeTag: null,
        tags: [],
        entries: [],
        totalMatches: 0,
        hasMore: false,
      };
    }
    const page = Math.max(1, Math.min(BROWSE_PAGE_MAX, Math.floor(args.page)));
    const pageSize = Math.max(
      1,
      Math.min(BROWSE_PAGE_SIZE_MAX, Math.floor(args.pageSize)),
    );
    const from = (page - 1) * pageSize;
    const to = page * pageSize;

    const allTags = await browseTags(ctx, generation.version);
    const activeTag = args.tagSlug
      ? (allTags.find((tag) => tag.slug === args.tagSlug) ?? null)
      : null;

    const filterQuery = args.query.trim().toLowerCase();
    const listed =
      filterQuery || activeTag
        ? null
        : await readBrowseList(
            ctx,
            {
              syncVersion: generation.version,
              entryType: args.entryType,
              letter: args.letter,
              sort: args.sort,
            },
            from,
            to,
          );
    let entries: EntrySummary[];
    let totalMatches: number;
    if (listed) {
      entries = listed.items;
      totalMatches = listed.total;
    } else {
      let rows = await letterEntries(
        ctx,
        generation.version,
        args.entryType,
        args.letter,
      ).take(LETTER_SCAN_LIMIT);
      if (filterQuery) {
        rows = rows.filter(
          (entry) =>
            entry.normalizedTitle.includes(filterQuery) ||
            entry.slug.includes(filterQuery) ||
            entry.aliases.some((alias) =>
              alias.toLowerCase().includes(filterQuery),
            ),
        );
      }
      if (activeTag) {
        rows = rows.filter((entry) => entry.tagSlugs.includes(activeTag.slug));
      }
      sortForBrowse(rows, args.sort);
      entries = browseItems(rows.slice(from, to), allTags);
      totalMatches = rows.length;
    }

    return {
      activeTag: activeTag
        ? { slug: activeTag.slug, name: activeTag.name }
        : null,
      tags: allTags.map((tag) => ({ slug: tag.slug, name: tag.name })),
      entries,
      totalMatches,
      hasMore: totalMatches > to,
    };
  },
});
