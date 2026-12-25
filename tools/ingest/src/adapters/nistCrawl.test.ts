import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { sourceFileSchema } from '@synac/content-tools';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AdapterContext } from '../bundle.js';
import { CrawlPaused } from '../progress.js';
import { exportZip, siteFile } from './__fixtures__/nistSite.js';
import { runNistGlossary } from './nistGlossary.js';

const source = sourceFileSchema.parse({
  slug: 'nist-csrc-glossary',
  name: 'NIST CSRC Glossary',
  baseUrl: 'https://csrc.nist.gov/glossary',
  license: {
    type: 'US_GOV_PD',
    contentMode: 'QUOTED',
    allowedUse: 'Reproduce with citation.',
    attributionRequirements: 'NIST',
  },
  accessMethod: 'HTML',
  trustTier: 'TIER1',
  enabled: true,
  lastVerifiedAt: '2026-07-01',
});
const SLUGS = Array.from({ length: 20 }, (_, i) => `term_${i + 10}`);
const NOW = new Date('2026-07-02T00:00:00Z');

/** A site whose pages take a minute each; `answers` overrides single pages. */
function site(
  options: {
    listed?: string[];
    defined?: Record<string, boolean>;
    answers?: Record<string, number | Error>;
  } = {},
) {
  const requested: string[] = [];
  const fetch: NonNullable<AdapterContext['fetch']> = ({ url }) => {
    const slug = url.split('/term/')[1];
    const file = siteFile(url, exportZip(options.defined ?? { other: true }));
    if (file) return file;
    if (slug) requested.push(slug);
    vi.setSystemTime(Date.now() + 60_000);
    const answer = (slug && options.answers?.[slug]) || 200;
    if (answer instanceof Error) return Promise.reject(answer);
    const body = slug
      ? `<h3 id="term-text">${slug}</h3><span id="term-def-text-0">${slug} defined.</span>`
      : (options.listed ?? SLUGS)
          .map((s) => `<a href="/glossary/term/${s}">${s}</a>`)
          .join('');
    return Promise.resolve({
      url,
      status: answer,
      contentType: 'text/html',
      etag: null,
      lastModified: null,
      body: Buffer.from(body),
      sha256: 'a'.repeat(64),
    });
  };
  return { fetch, requested };
}

let dir: string;
let file: string;

async function crawl(
  options: Partial<AdapterContext> & Pick<AdapterContext, 'fetch'>,
) {
  const result = runNistGlossary({
    source,
    previous: null,
    maxItems: 100,
    now: NOW,
    minRequestDelayMs: 0,
    ...options,
  });
  result.catch(() => undefined);
  await vi.runAllTimersAsync();
  return result;
}

const slugsOf = (bundle: Awaited<ReturnType<typeof crawl>>) =>
  bundle.entries.map((entry) => entry.slug.replaceAll('-', '_'));

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'synac-nist-'));
  file = path.join(dir, 'progress.jsonl');
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('terms without a definition', () => {
  it('skips them until the export lists one, and takes no text from it', async () => {
    const before = site({ defined: { term_10: false } });
    const first = await crawl({ fetch: before.fetch });
    expect(before.requested).not.toContain('term_10');
    expect(slugsOf(first)).toEqual(SLUGS.slice(1));
    expect(JSON.stringify(first)).not.toContain('Not for publication');

    const after = site({ defined: { term_10: true } });
    const second = await crawl({ fetch: after.fetch, previous: first });
    expect(slugsOf(second)).toEqual(SLUGS);
  });

  it('still checks one the bundle already has', async () => {
    const previous = await crawl({ fetch: site().fetch });
    const { fetch, requested } = site({ defined: { term_10: false } });
    expect(await crawl({ fetch, previous })).toBe(previous);
    expect(requested).toContain('term_10');
  });
});

describe('a crawl split across jobs', () => {
  const run = (runId: string) => ({ path: file, runId });

  /** Stops part-way, and returns the pages that finished. */
  async function firstJob() {
    const { fetch, requested } = site();
    // The index and its 26 letter pages take the first 27 minutes.
    const stopAt = NOW.getTime() + 30 * 60_000;
    await expect(
      crawl({ fetch, progress: run('1'), stopAt }),
    ).rejects.toBeInstanceOf(CrawlPaused);
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.length).toBeLessThan(SLUGS.length);
    return requested;
  }

  it('fetches only what is left and ends with the same bundle', async () => {
    const done = await firstJob();
    const { fetch, requested } = site();
    const bundle = await crawl({ fetch, progress: run('1') });

    expect([...done, ...requested].sort()).toEqual(SLUGS);
    expect(bundle).toEqual(await crawl({ fetch: site().fetch }));
  });

  it('carries on after a job was killed while writing', async () => {
    const done = await firstJob();
    appendFileSync(file, '\n{"page":{"url":"https://csrc.ni');
    const { fetch, requested } = site();
    await crawl({ fetch, progress: run('2') });
    expect(requested).toHaveLength(SLUGS.length - done.length);
  });

  it('does nothing more in a run that finished, and starts over in the next', async () => {
    await crawl({ fetch: site().fetch, progress: run('1') });

    const same = site();
    await expect(
      crawl({ fetch: same.fetch, progress: run('1') }),
    ).rejects.toThrow(/already finished/);
    expect(same.requested).toEqual([]);

    const next = site();
    await crawl({ fetch: next.fetch, progress: run('2') });
    expect(next.requested).toEqual(SLUGS);
  });

  it('starts over when the unfinished crawl is too old', async () => {
    await firstJob();
    const { fetch, requested } = site();
    const now = new Date(NOW.getTime() + 15 * 24 * 60 * 60_000);
    await crawl({ fetch, progress: run('2'), now });
    expect(requested).toEqual(SLUGS);
  });
});

describe('pages that keep failing', () => {
  const timeout = () => new DOMException('Timed out', 'TimeoutError');

  it('keeps the previous copy of one page and finishes the rest', async () => {
    const previous = await crawl({ fetch: site().fetch });
    const { fetch } = site({ answers: { term_10: timeout() } });
    expect(await crawl({ fetch, previous })).toBe(previous);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('term_10: Timed out'),
    );
  });

  it('stops when every page fails, and tries them again next time', async () => {
    const progress = { path: file, runId: '1' };
    const down = Object.fromEntries(SLUGS.map((slug) => [slug, 503]));
    await expect(
      crawl({ fetch: site({ answers: down }).fetch, progress }),
    ).rejects.toThrow(/10 pages in a row/);

    const { fetch, requested } = site();
    await crawl({ fetch, progress });
    expect(requested).toEqual(SLUGS);
  });
});
