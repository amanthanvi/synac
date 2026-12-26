import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';

export const entryType = v.union(v.literal('TERM'), v.literal('ACRONYM'));
export const browseSort = v.union(v.literal('title'), v.literal('updated'));
export const relationshipType = v.union(
  v.literal('RELATED'),
  v.literal('SEE_ALSO'),
  v.literal('CONTRAST'),
);

export const contentMode = v.union(
  v.literal('QUOTED'),
  v.literal('SUMMARIZED'),
  v.literal('PARAPHRASED'),
);

export const citationValidator = v.object({
  sourceSlug: v.string(),
  sourceName: v.string(),
  url: v.string(),
  documentTitle: v.optional(v.string()),
  citationText: v.optional(v.string()),
  licenseNote: v.optional(v.string()),
  licenseUrl: v.optional(v.string()),
  publicStatement: v.optional(v.string()),
  contentMode: v.optional(contentMode),
  /** Digest of the fetched document the wording came from. */
  documentSha256: v.optional(v.string()),
  attributionText: v.string(),
  accessedAt: v.number(),
  locator: v.optional(v.string()),
});

/** One source's wording for a sense; index 0 is the wording the page renders. */
export const attestationValidator = v.object({
  key: v.string(),
  sourceSlug: v.string(),
  sourceName: v.string(),
  definitionMd: v.string(),
  definitionText: v.string(),
  citation: citationValidator,
});

export const entryTagValidator = v.object({
  slug: v.string(),
  assignedBy: v.union(v.literal('EDITORIAL'), v.literal('AUTO')),
  score: v.optional(v.number()),
});

/** One row of a browse page, as readers get it. */
const browseItemValidator = v.object({
  key: v.string(),
  entryType,
  slug: v.string(),
  title: v.string(),
  summaryText: v.union(v.string(), v.null()),
  senseSummary: v.union(v.string(), v.null()),
  updatedAt: v.number(),
  tags: v.array(
    v.object({
      slug: v.string(),
      name: v.string(),
      assignedBy: v.union(v.literal('EDITORIAL'), v.literal('AUTO')),
    }),
  ),
});

export const exampleValidator = v.object({
  md: v.string(),
  text: v.string(),
});

export const generationCountsValidator = v.object({
  sources: v.number(),
  tags: v.number(),
  entries: v.number(),
  senses: v.number(),
  entryTags: v.number(),
  entrySources: v.number(),
  relationships: v.number(),
  redirects: v.number(),
  tagRedirects: v.number(),
});

/** How far one entry type's slug list has been built. */
const slugListProgress = v.object({ count: v.number(), lastSlug: v.string() });

// Fields added after the first production generation are optional so a
// schema push validates rows the next sync replaces; the sync always writes
// them and readers fall back to defaults.
// Content tables are populated exclusively by the sync pipeline from the
// compiled content/ dataset. `syncVersion` carries the contentVersion hash of
// the sync that last touched a row; pruning deletes rows from older versions.
export default defineSchema({
  sources: defineTable({
    slug: v.string(),
    name: v.string(),
    baseUrl: v.string(),
    licenseType: v.string(),
    licenseUrl: v.optional(v.string()),
    licenseNotes: v.optional(v.string()),
    publicStatement: v.optional(v.string()),
    contentMode: v.optional(contentMode),
    allowedUse: v.string(),
    attributionRequirements: v.string(),
    trustTier: v.string(),
    enabled: v.boolean(),
    lastVerifiedAt: v.number(),
    citedEntryCount: v.number(),
    syncVersion: v.string(),
  })
    .index('by_slug', ['slug'])
    .index('by_syncVersion_and_slug', ['syncVersion', 'slug'])
    .index('by_syncVersion', ['syncVersion']),

  tags: defineTable({
    slug: v.string(),
    name: v.string(),
    description: v.optional(v.string()),
    entryCount: v.number(),
    editorialCount: v.optional(v.number()),
    autoCount: v.optional(v.number()),
    syncVersion: v.string(),
  })
    .index('by_slug', ['slug'])
    .index('by_syncVersion_and_slug', ['syncVersion', 'slug'])
    .index('by_syncVersion', ['syncVersion']),

  entries: defineTable({
    key: v.string(),
    entryType,
    slug: v.string(),
    title: v.string(),
    normalizedTitle: v.string(),
    aliases: v.array(v.string()),
    summaryMd: v.optional(v.string()),
    summaryText: v.optional(v.string()),
    snippetText: v.optional(v.string()),
    matchTerms: v.optional(v.array(v.string())),
    editorialNotes: v.optional(v.string()),
    updatedAt: v.number(),
    senseCount: v.number(),
    senseSummary: v.optional(v.string()),
    searchDocument: v.string(),
    tags: v.optional(v.array(entryTagValidator)),
    tagSlugs: v.array(v.string()),
    citedSourceSlugs: v.array(v.string()),
    syncVersion: v.string(),
  })
    .index('by_key', ['key'])
    .index('by_entryType_and_slug', ['entryType', 'slug'])
    .index('by_entryType_and_normalizedTitle', ['entryType', 'normalizedTitle'])
    .index('by_entryType_and_updatedAt', ['entryType', 'updatedAt'])
    .index('by_normalizedTitle', ['normalizedTitle'])
    .index('by_updatedAt', ['updatedAt'])
    .index('by_syncVersion_and_key', ['syncVersion', 'key'])
    .index('by_syncVersion_and_entryType_and_slug', [
      'syncVersion',
      'entryType',
      'slug',
    ])
    .index('by_syncVersion_and_entryType_and_normalizedTitle', [
      'syncVersion',
      'entryType',
      'normalizedTitle',
    ])
    .index('by_syncVersion_and_entryType_and_updatedAt', [
      'syncVersion',
      'entryType',
      'updatedAt',
    ])
    .index('by_syncVersion_and_normalizedTitle', [
      'syncVersion',
      'normalizedTitle',
    ])
    .index('by_syncVersion_and_updatedAt', ['syncVersion', 'updatedAt'])
    .index('by_syncVersion', ['syncVersion'])
    .searchIndex('search_searchDocument', {
      searchField: 'searchDocument',
      filterFields: ['syncVersion', 'entryType'],
    }),

  senses: defineTable({
    entryId: v.id('entries'),
    entryKey: v.string(),
    // Copied from the entry so meaning-level search can filter without a join.
    entryType: v.optional(entryType),
    key: v.string(),
    order: v.number(),
    label: v.optional(v.string()),
    labelFallback: v.optional(v.string()),
    disambiguationNote: v.optional(v.string()),
    needsLabel: v.optional(v.boolean()),
    normalizedLabel: v.optional(v.string()),
    definitionMd: v.string(),
    definitionText: v.string(),
    expandedForm: v.optional(v.string()),
    isEditorial: v.boolean(),
    editorialRationale: v.optional(v.string()),
    isPreferred: v.boolean(),
    examples: v.array(exampleValidator),
    attestations: v.optional(v.array(attestationValidator)),
    citations: v.array(citationValidator),
    syncVersion: v.string(),
  })
    .index('by_entryId', ['entryId'])
    .index('by_entryKey_and_key', ['entryKey', 'key'])
    .index('by_syncVersion_and_entryKey_and_key', [
      'syncVersion',
      'entryKey',
      'key',
    ])
    .index('by_syncVersion', ['syncVersion'])
    .searchIndex('search_definition', {
      searchField: 'definitionText',
      filterFields: ['syncVersion', 'entryType'],
    }),

  entryTags: defineTable({
    entryId: v.id('entries'),
    entryKey: v.string(),
    tagSlug: v.string(),
    assignedBy: v.optional(v.union(v.literal('EDITORIAL'), v.literal('AUTO'))),
    score: v.optional(v.number()),
    // Optional for the one deployment that backfills existing links. Every
    // current sync writes it; the compound index makes type-filtered tag
    // pagination bounded without fetching unrelated Entries.
    entryType: v.optional(entryType),
    updatedAt: v.number(),
    syncVersion: v.string(),
  })
    .index('by_entryKey_and_tagSlug', ['entryKey', 'tagSlug'])
    .index('by_tagSlug_and_updatedAt', ['tagSlug', 'updatedAt'])
    .index('by_syncVersion_and_entryKey_and_tagSlug', [
      'syncVersion',
      'entryKey',
      'tagSlug',
    ])
    .index('by_syncVersion_and_tagSlug_and_updatedAt', [
      'syncVersion',
      'tagSlug',
      'updatedAt',
    ])
    .index('by_syncVersion_and_tagSlug_and_entryType_and_updatedAt', [
      'syncVersion',
      'tagSlug',
      'entryType',
      'updatedAt',
    ])
    .index('by_syncVersion', ['syncVersion']),

  entrySources: defineTable({
    entryId: v.id('entries'),
    entryKey: v.string(),
    sourceSlug: v.string(),
    normalizedTitle: v.string(),
    syncVersion: v.string(),
  })
    .index('by_entryKey_and_sourceSlug', ['entryKey', 'sourceSlug'])
    .index('by_sourceSlug_and_normalizedTitle', [
      'sourceSlug',
      'normalizedTitle',
    ])
    .index('by_syncVersion_and_entryKey_and_sourceSlug', [
      'syncVersion',
      'entryKey',
      'sourceSlug',
    ])
    .index('by_syncVersion_and_sourceSlug_and_normalizedTitle', [
      'syncVersion',
      'sourceSlug',
      'normalizedTitle',
    ])
    .index('by_syncVersion', ['syncVersion']),

  relationships: defineTable({
    fromEntryId: v.id('entries'),
    toEntryId: v.id('entries'),
    fromKey: v.string(),
    toKey: v.string(),
    type: relationshipType,
    syncVersion: v.string(),
  })
    .index('by_fromKey_and_toKey_and_type', ['fromKey', 'toKey', 'type'])
    .index('by_fromEntryId', ['fromEntryId'])
    .index('by_syncVersion_and_fromKey_and_toKey_and_type', [
      'syncVersion',
      'fromKey',
      'toKey',
      'type',
    ])
    .index('by_syncVersion', ['syncVersion']),

  redirects: defineTable({
    entryType,
    fromSlug: v.string(),
    toSlug: v.string(),
    syncVersion: v.string(),
  })
    .index('by_entryType_and_fromSlug', ['entryType', 'fromSlug'])
    .index('by_syncVersion_and_entryType_and_fromSlug', [
      'syncVersion',
      'entryType',
      'fromSlug',
    ])
    .index('by_syncVersion', ['syncVersion']),

  tagRedirects: defineTable({
    fromSlug: v.string(),
    toSlug: v.optional(v.string()),
    syncVersion: v.string(),
  })
    .index('by_fromSlug', ['fromSlug'])
    .index('by_syncVersion_and_fromSlug', ['syncVersion', 'fromSlug'])
    .index('by_syncVersion', ['syncVersion']),

  // Every slug of a generation in slug order, so that list readers do not load
  // whole entries. `slugLists` proves that the chunks are complete. Both are
  // tables of their own, not fields on `syncMeta`, so that a rollback to a
  // schema without them still validates.
  slugLists: defineTable({
    ready: v.boolean(),
    TERM: slugListProgress,
    ACRONYM: slugListProgress,
    syncVersion: v.string(),
  }).index('by_syncVersion', ['syncVersion']),

  slugChunks: defineTable({
    entryType,
    /** Position of the first slug in the whole list. */
    start: v.number(),
    slugs: v.array(v.object({ slug: v.string(), updatedAt: v.number() })),
    syncVersion: v.string(),
  })
    .index('by_syncVersion_and_entryType_and_start', [
      'syncVersion',
      'entryType',
      'start',
    ])
    .index('by_syncVersion', ['syncVersion']),

  // Each browse letter in both sort orders, so that a page does not load every
  // entry of its letter. Rows hold exactly what `browse` returns, and depend
  // only on the content that `syncVersion` names.
  browseChunks: defineTable({
    entryType,
    letter: v.string(),
    sort: browseSort,
    /** Position of the first item in the sorted letter. */
    start: v.number(),
    /** Entries under the letter. The items stop where the last page ends. */
    total: v.number(),
    /** `BROWSE_LIST_FORMAT` of the code that wrote the row. */
    format: v.number(),
    /** The letter is too large for a list, so readers scan it. */
    skipped: v.boolean(),
    items: v.array(browseItemValidator),
    syncVersion: v.string(),
  })
    .index('by_syncVersion_and_entryType_and_letter_and_sort_and_start', [
      'syncVersion',
      'entryType',
      'letter',
      'sort',
      'start',
    ])
    .index('by_syncVersion', ['syncVersion']),

  /** One row per generation, written once every letter has its list. */
  browseLists: defineTable({
    syncVersion: v.string(),
    /** `BROWSE_LIST_FORMAT` of the code that built the lists. */
    format: v.number(),
  }).index('by_syncVersion', ['syncVersion']),

  syncMeta: defineTable({
    key: v.literal('content'),
    contentVersion: v.string(),
    syncedAt: v.number(),
    entryCount: v.number(),
    formatVersion: v.optional(v.number()),
    prunePending: v.optional(v.boolean()),
    pending: v.optional(
      v.object({
        state: v.union(v.literal('STAGING'), v.literal('ABORTING')),
        startedAt: v.number(),
        syncVersion: v.string(),
        manifestHash: v.string(),
        batchHashes: v.array(v.string()),
        nextBatchOrdinal: v.number(),
        lastBatchOrdinal: v.optional(v.number()),
        lastBatchHash: v.optional(v.string()),
        expectedCounts: generationCountsValidator,
        observedCounts: generationCountsValidator,
        expectedTagCounts: v.record(v.string(), v.number()),
        observedTagCounts: v.record(v.string(), v.number()),
        expectedSourceCounts: v.record(v.string(), v.number()),
        observedSourceCounts: v.record(v.string(), v.number()),
      }),
    ),
  }).index('by_key', ['key']),
});
