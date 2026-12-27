/** Two isolated Actions jobs use the real checkpoint code without contacting NIST. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

import { sourceFileSchema } from '@synac/content-tools';

import { CrawlPaused } from '../../progress.js';
import { runNistGlossary } from '../nistGlossary.js';
import { siteFile } from './nistSite.js';

const [, , path] = process.argv;
const { GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt } = process.env;
assert(path && runId && attempt);
const resume = existsSync(path);
const source = sourceFileSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        '../../../../../content/sources/nist-csrc-glossary.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ),
);
const terms = ['first', 'second'];
const requested: string[] = [];
const crawl = runNistGlossary({
  source,
  previous: null,
  now: new Date(),
  progress: { path, runId, attempt },
  minRequestDelayMs: 0,
  maxItems: terms.length,
  get stopAt() {
    return !resume && requested.length > 0 ? 0 : undefined;
  },
  fetch: async ({ url }) => {
    const file = siteFile(url);
    if (file) return file;
    const term = url.split('/term/')[1];
    if (term) requested.push(term);
    const html = term
      ? `<h3 id="term-text">${term}</h3><span id="term-def-text-0">${term} defined.</span>`
      : terms
          .map((slug) => `<a href="/glossary/term/${slug}">${slug}</a>`)
          .join('');
    return {
      url,
      status: 200,
      contentType: 'text/html',
      etag: null,
      lastModified: null,
      body: Buffer.from(html),
      sha256: 'a'.repeat(64),
    };
  },
});

if (resume) {
  const bundle = await crawl;
  assert.deepEqual(requested, ['second']);
  assert.deepEqual(
    bundle.entries.map((entry) => entry.slug),
    terms,
  );
  console.log('Restored the first page and requested only the second.');
} else {
  await assert.rejects(crawl, CrawlPaused);
  assert.deepEqual(requested, ['first']);
  console.log('Paused after the first page.');
}
