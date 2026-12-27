import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';

import { z } from 'zod';

const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** A planned stop leaves the previous bundle intact. */
export class CrawlPaused extends Error {}

export type ProgressFile = { path: string; runId: string; attempt?: string };

export type Progress<Page> = {
  pages: Map<string, Page>;
  finished: boolean;
  add(page: Page): void;
  finish(): void;
};

const header = z.strictObject({
  version: z.string(),
  startedAt: z.iso.datetime(),
});
const completion = z.strictObject({
  finishedBy: z.string(),
  attempt: z.string().optional(),
});

/** Ignore a torn append. A complete record must still pass its schema. */
function records(saved: string): unknown[] {
  const lines: unknown[] = [];
  for (const line of saved.split('\n')) {
    if (!line) continue;
    try {
      lines.push(JSON.parse(line));
    } catch {
      // The process may have stopped mid-record before the next job resumed.
    }
  }
  return lines;
}

/**
 * Keep the same file open through validation, reset and all appends. Never
 * reopen a path that might now refer to a different file.
 */
export async function withProgress<Page extends { url: string }, Result>(
  file: ProgressFile | undefined,
  version: string,
  now: Date,
  schema: z.ZodType<Page>,
  crawl: (progress?: Progress<Page>) => Promise<Result>,
): Promise<Result> {
  if (!file) return crawl();
  // Windows append-only handles cannot truncate expired checkpoints.
  const flags =
    constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(file.path, flags, 0o600);
  try {
    const append = (record: object) => {
      // A leading newline separates this record from a previous torn write.
      const bytes = Buffer.from(`\n${JSON.stringify(record)}\n`);
      const offset = fstatSync(fd).size;
      if (writeSync(fd, bytes, 0, bytes.length, offset) !== bytes.length)
        throw new Error('Incomplete checkpoint write');
    };
    const saved = readFileSync(fd, 'utf8');
    const [first, ...rest] = records(saved);
    const meta = header.safeParse(first).data;
    if (saved && !meta)
      throw new Error(
        'Expected a crawl progress file, refusing to overwrite it',
      );

    const pages = new Map<string, Page>();
    const pageRecord = z.strictObject({ page: schema });
    const checked = (value: unknown, saving?: Page) => {
      const parsed = pageRecord.safeParse(value);
      if (!parsed.success) {
        // Never log response headers, query strings or unvalidated cache data.
        const location = saving
          ? `saving ${JSON.stringify(saving.url.split(/[?#]/)[0]?.slice(0, 256))}`
          : 'restoring saved pages';
        throw new Error(`Invalid checkpoint page while ${location}`);
      }
      return parsed.data;
    };
    let finished: z.infer<typeof completion> | undefined;
    const fresh =
      meta?.version === version &&
      now.getTime() - Date.parse(meta.startedAt) < MAX_AGE_MS;
    if (fresh) {
      for (const record of rest) {
        if (record && typeof record === 'object' && 'finishedBy' in record) {
          const parsed = completion.safeParse(record);
          if (!parsed.success)
            throw new Error('Invalid checkpoint completion record');
          finished = parsed.data;
        } else {
          const { page } = checked(record);
          pages.set(page.url, page);
        }
      }
    }
    // A retry of the same run can rebuild a failed upload from saved pages.
    // A new run starts over unless the previous crawl was interrupted.
    if (!fresh || (finished && finished.finishedBy !== file.runId)) {
      pages.clear();
      finished = undefined;
      ftruncateSync(fd, 0);
      append({ version, startedAt: now.toISOString() });
    }

    return await crawl({
      pages,
      finished: !!finished && finished.attempt === file.attempt,
      add(page) {
        const record = checked({ page }, page);
        append(record);
        pages.set(record.page.url, record.page);
      },
      finish() {
        append({ finishedBy: file.runId, attempt: file.attempt });
      },
    });
  } finally {
    closeSync(fd);
  }
}
