import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';

/** Older pages are fetched again instead of being mixed into a new crawl. */
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** Ends a crawl without a bundle. Nothing went wrong and nothing changes. */
export class CrawlPaused extends Error {}

export type ProgressFile = { path: string; runId: string; attempt?: string };

type Line<Page> =
  | { version: string; startedAt: string }
  | { page: Page }
  | { finishedBy: string; attempt?: string };

/**
 * Finished pages of a crawl that is too long for one job. Each page is appended
 * as it arrives, so a job that stops or dies loses only the pages in flight.
 *
 * Later jobs in one attempt skip a finished crawl. Retrying that run must
 * rebuild the diff from saved pages in case validation or upload failed.
 * A new run starts a fresh crawl once the previous one finished.
 */
export function openProgress<Page extends { url: string }>(
  file: ProgressFile,
  version: string,
  now: Date,
) {
  const saved = existsSync(file.path) ? readFileSync(file.path, 'utf8') : '';
  const lines = saved.split('\n').flatMap((line): Array<Line<Page>> => {
    if (!line) return [];
    try {
      return [JSON.parse(line) as Line<Page>];
    } catch {
      // A job may have been killed while appending a page.
      return [];
    }
  });

  const header = lines[0];
  if (
    saved &&
    (!header ||
      typeof header !== 'object' ||
      !('version' in header) ||
      !('startedAt' in header))
  )
    throw new Error('Expected a crawl progress file, refusing to overwrite it');
  const finished = lines.filter((line) => 'finishedBy' in line).at(-1);
  const usable =
    header &&
    'version' in header &&
    header.version === version &&
    now.getTime() - Date.parse(header.startedAt) < MAX_AGE_MS &&
    (!finished || finished.finishedBy === file.runId);

  const pages = new Map<string, Page>();
  if (usable) {
    for (const line of lines)
      if ('page' in line) pages.set(line.page.url, line.page);
  } else {
    const first: Line<Page> = { version, startedAt: now.toISOString() };
    writeFileSync(file.path, `${JSON.stringify(first)}\n`);
  }

  // A leading newline keeps a line that was cut short from swallowing this one.
  const append = (line: Line<Page>) =>
    appendFileSync(file.path, `\n${JSON.stringify(line)}\n`);

  return {
    pages,
    finished: usable && !!finished && finished.attempt === file.attempt,
    add(page: Page) {
      pages.set(page.url, page);
      append({ page });
    },
    finish() {
      append({ finishedBy: file.runId, attempt: file.attempt });
    },
  };
}
