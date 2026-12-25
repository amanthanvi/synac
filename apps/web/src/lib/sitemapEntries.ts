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
 * than emitting a list that mixes two versions of the corpus.
 *
 * `fetchPage` may answer from a cache unless `fresh` is set. A cached page is as
 * good as a new one, because `expectedVersion` names its generation. A cached
 * "changed" is not: the generation it names can be gone by now. So that answer
 * counts only when it is fresh.
 */
export async function collectEntrySlugs(input: {
  entryType: EntrySitemapType;
  fetchPage: (args: {
    cursor: string | null;
    expectedVersion: string | null;
    fresh: boolean;
  }) => Promise<EntrySitemapPage>;
}): Promise<EntrySlugRecord[]> {
  const records: EntrySlugRecord[] = [];
  let cursor: string | null = null;
  let expectedVersion: string | null = null;
  let restarted = false;
  while (true) {
    const request = { cursor, expectedVersion };
    // The first page after a restart is fresh too. A cached one can come from
    // before a rebuild of the same version, and would lead to the same restart.
    const fresh = restarted && cursor === null;
    let page = await input.fetchPage({ ...request, fresh });
    if (page.generationChanged && !fresh)
      page = await input.fetchPage({ ...request, fresh: true });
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
