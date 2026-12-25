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

export type ProgressFile = { path: string; runId: string };

type Line<Page> =
  | { version: string; startedAt: string }
  | { page: Page }
  | { finishedBy: string };

/**
 * Finished pages of a crawl that is too long for one job. Each page is appended
 * as it arrives, so a job that stops or dies loses only the pages in flight.
 *
 * An unfinished crawl carries over to the next job or run. A finished one is
 * done for the run that finished it, and any other run starts over.
 */
export function openProgress<Page extends { url: string }>(
  file: ProgressFile,
  version: string,
  now: Date,
) {
  const lines = existsSync(file.path)
    ? readFileSync(file.path, 'utf8')
        .split('\n')
        .flatMap((line): Array<Line<Page>> => {
          try {
            return [JSON.parse(line) as Line<Page>];
          } catch {
            // The blank last line, or one cut short when a job was killed.
            return [];
          }
        })
    : [];

  const header = lines.find((line) => 'version' in line);
  const finished = lines.find((line) => 'finishedBy' in line);
  const usable =
    header?.version === version &&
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
    finished: usable && finished !== undefined,
    add(page: Page) {
      pages.set(page.url, page);
      append({ page });
    },
    finish() {
      append({ finishedBy: file.runId });
    },
  };
}
