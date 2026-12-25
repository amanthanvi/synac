type EntrySitemapType = 'TERM' | 'ACRONYM';

export type EntrySlugRecord = { slug: string; updatedAt: number };

export type EntrySitemapPage = {
  page: EntrySlugRecord[];
  isDone: boolean;
  continueCursor: string;
  contentVersion: string | null;
  generationChanged: boolean;
};

/**
 * Walks every slug of one entry type. A content deploy swaps the whole
 * generation mid-walk, so a changed generation restarts the walk once rather
 * than emitting a list that mixes two versions of the corpus. `restarted` tells
 * `fetchPage` not to answer from a cache that still holds the old generation.
 */
export async function collectEntrySlugs(input: {
  entryType: EntrySitemapType;
  fetchPage: (args: {
    cursor: string | null;
    expectedVersion: string | null;
    restarted: boolean;
  }) => Promise<EntrySitemapPage>;
}): Promise<EntrySlugRecord[]> {
  const records: EntrySlugRecord[] = [];
  let cursor: string | null = null;
  let expectedVersion: string | null = null;
  let restarted = false;
  while (true) {
    const page = await input.fetchPage({
      cursor,
      expectedVersion,
      restarted,
    });
    if (page.generationChanged) {
      if (restarted) {
        throw new Error(
          `content generation changed twice while listing ${input.entryType.toLowerCase()} slugs`,
        );
      }
      restarted = true;
      records.length = 0;
      cursor = null;
      expectedVersion = page.contentVersion;
      continue;
    }
    expectedVersion = page.contentVersion;
    records.push(...page.page);
    if (page.isDone) return records;
    cursor = page.continueCursor;
  }
}
