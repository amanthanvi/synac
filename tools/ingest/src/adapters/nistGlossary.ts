import { normalizeTitle, slugify } from '@synac/content-tools';
import { z } from 'zod';

import {
  classifyEntryType,
  isInitialism,
  isInitialismOf,
} from '../classify.js';
import { createCrawler, isTransientFetchError } from '../net/crawl.js';
import { safeFetch } from '../net/safeFetch.js';
import { unzipSingleFile } from '../net/zip.js';
import { CrawlPaused, withProgress, type Progress } from '../progress.js';
import {
  extractAllByIdPrefix,
  extractFirstById,
  extractHrefById,
  extractHrefPaths,
  lastPathSegment,
} from '../html.js';
import {
  conditionalHeaders,
  documentValidators,
  isGone,
  reusePreviousDocument,
  unlistedPreviousUrls,
} from '../net/conditional.js';
import {
  finalizeBundle,
  shortContentType,
  type AdapterContext,
  type DraftDocument,
  type DraftEntry,
} from '../bundle.js';
import type { BundleFile } from '@synac/content-tools';

export const ADAPTER_VERSION = 'nist-glossary/2.0.0';
const INDEX_DOCUMENT_KEY = 'nist-glossary-index';
const USER_AGENT = 'synac-ingest/1.0 (+https://github.com/amanthanvi/synac)';
const TERM_FETCH_CONCURRENCY = 8;
const PROGRESS_INTERVAL = 100;
const MAX_SENSES = 50;
const MAX_ALIASES = 50;
const MAX_RELATIONSHIPS = 100;
const TERM_PATH_PREFIX = '/glossary/term/';
const TERM_URL_BASE = 'https://csrc.nist.gov';
const EXPORT_PATH = '/csrc/media/glossary/glossary-export.zip';
const EXPORT_MAX_BYTES = 20 * 1024 * 1024;
const EXPORT_MAX_JSON_BYTES = 200 * 1024 * 1024;

const senseSchema = z.strictObject({
  /** N from `term-def-text-N`; used for the sense key and locator. */
  index: z.int().nonnegative(),
  definitionMd: z.string().min(1),
  label: z.string().nullable(),
  locator: z.string().regex(/^#term-def-text-\d+$/),
  citationText: z.string(),
});
export type ParsedNistSense = z.infer<typeof senseSchema>;

const termSchema = z.strictObject({
  title: z.string().min(1),
  entryType: z.enum(['TERM', 'ACRONYM']),
  senses: z.array(senseSchema).min(1).max(MAX_SENSES),
  aliases: z.array(z.string()).max(MAX_ALIASES),
  /** Term slugs linked from the abbreviation block that are not real short forms. */
  seeAlso: z.array(z.string()).max(MAX_RELATIONSHIPS),
});
export type ParsedNistTerm = z.infer<typeof termSchema>;

/** Only parsed term data and bounded HTTP metadata belong in a checkpoint. */
const field = z
  .string()
  .max(8192)
  .regex(/^[^\r\n]*$/);
const checkpointUrl = field.startsWith(TERM_URL_BASE + TERM_PATH_PREFIX);
const checkpointPage = z
  .strictObject({
    url: checkpointUrl,
    status: z.union([z.literal(200), z.literal(304)]),
    contentType: field,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    etag: field.nullable(),
    lastModified: field.nullable(),
    fetchedAt: z.iso.datetime(),
    parsed: termSchema.nullable(),
    emptyInRun: field.optional(),
    failedBefore: z.array(checkpointUrl).optional(),
  })
  .refine((page) => page.status === 200 || page.parsed === null);
type NistPage = Omit<z.infer<typeof checkpointPage>, 'status'> & {
  status: number;
};

type RawVariant = { text: string; href: string | null };

function collectVariants(html: string): RawVariant[] {
  const out: RawVariant[] = [];

  // Ids are contiguous per page; a missing index ends the list.
  for (let index = 0; index < MAX_ALIASES * 2; index += 1) {
    const linkText = extractFirstById(html, 'a', `term-abbr-link-${index}`);
    if (linkText) {
      out.push({
        text: linkText,
        href: extractHrefById(html, 'a', `term-abbr-link-${index}`),
      });
      continue;
    }
    const spanText = extractFirstById(html, 'span', `term-abbr-text-${index}`);
    if (spanText) {
      out.push({ text: spanText, href: null });
      continue;
    }
    break;
  }

  return out;
}

/**
 * NIST lists abbreviations, acronyms and synonyms in one block, so an unrelated
 * term can sit next to a real expansion. Only true short-form relations become
 * aliases; everything else is demoted to a SEE_ALSO relationship.
 */
function isAbbreviationRelation(variantText: string, title: string): boolean {
  // "Certificate Authority (CA)" names its own short form.
  if (normalizeTitle(title).endsWith(` (${normalizeTitle(variantText)})`))
    return true;
  if (isInitialism(title) && variantText.includes(' ')) return true;
  return isInitialismOf(variantText, title);
}

/** First publication credited for definition N, plus the heading it appears under. */
function senseSource(
  html: string,
  index: number,
  title: string,
): { source: string; label: string } | null {
  const source = extractFirstById(html, 'a', `term-def-src-link-${index}-0`);
  if (!source) return null;

  const under = extractFirstById(html, 'span', `term-def-src-under-${index}-0`);
  const underTerm = under ? under.replace(/^under\s+/i, '').trim() : '';
  const differs =
    Boolean(underTerm) && normalizeTitle(underTerm) !== normalizeTitle(title);

  return { source, label: differs ? `${source} under ${underTerm}` : source };
}

/** Parses a NIST CSRC glossary term page; returns null when title or definitions are missing. */
export function parseNistTermPage(html: string): ParsedNistTerm | null {
  const title = extractFirstById(html, 'h3', 'term-text');
  const definitions = extractAllByIdPrefix(html, 'span', 'term-def-text-');
  if (!title || definitions.length === 0) return null;

  const senses: ParsedNistSense[] = [];
  const senseByText = new Map<
    string,
    { sense: ParsedNistSense; sources: string[] }
  >();

  for (const [index, definitionMd] of definitions.entries()) {
    const credit = senseSource(html, index, title);
    const source = credit?.source ?? null;
    const merged = senseByText.get(definitionMd);

    if (merged) {
      // NIST repeats the same wording across publications; keep one sense.
      if (source && !merged.sources.includes(source)) {
        merged.sources.push(source);
        const [first, ...also] = merged.sources;
        merged.sense.citationText = `NIST CSRC Glossary, "${title}" (${first}${
          also.length ? `, also in ${also.join(', ')}` : ''
        })`;
      }
      continue;
    }

    const sense: ParsedNistSense = {
      index,
      definitionMd,
      label: credit?.label ?? null,
      locator: `#term-def-text-${index}`,
      citationText: source
        ? `NIST CSRC Glossary, "${title}" (${source})`
        : `NIST CSRC Glossary, "${title}"`,
    };
    senses.push(sense);
    senseByText.set(definitionMd, { sense, sources: source ? [source] : [] });
  }

  const normalizedTitle = normalizeTitle(title);
  const aliases: string[] = [];
  const seeAlso: string[] = [];
  const seenVariants = new Set<string>();
  const seenSeeAlso = new Set<string>();

  for (const variant of collectVariants(html)) {
    const key = normalizeTitle(variant.text);
    if (!key || key === normalizedTitle || seenVariants.has(key)) continue;
    seenVariants.add(key);

    if (isAbbreviationRelation(variant.text, title)) {
      aliases.push(variant.text);
      continue;
    }

    if (!variant.href?.startsWith(TERM_PATH_PREFIX)) continue;
    const toSlug = termSlugFromUrl(variant.href);
    if (!toSlug || seenSeeAlso.has(toSlug)) continue;
    seenSeeAlso.add(toSlug);
    seeAlso.push(toSlug);
  }

  return {
    title,
    entryType: classifyEntryType(title),
    senses: senses.slice(0, MAX_SENSES),
    aliases: aliases.slice(0, MAX_ALIASES),
    seeAlso: seeAlso.slice(0, MAX_RELATIONSHIPS),
  };
}

/** Stable natural id for a term page, derived from the /glossary/term/<segment> URL path. */
export function termSlugFromUrl(termUrl: string): string | null {
  const slug = slugify(lastPathSegment(new URL(termUrl, TERM_URL_BASE)));
  return slug || null;
}

const documentKeyFor = (slug: string) => `term-${slug}`;

const termId = (termUrl: string) =>
  lastPathSegment(new URL(termUrl, TERM_URL_BASE)).toLowerCase();

/**
 * Ids of the terms that NIST's daily export lists without a definition. About
 * half the glossary is only a pointer to another term, and those pages have
 * nothing to ingest.
 *
 * The export must not supply text: it keeps definitions from superseded
 * publications that the live pages no longer show.
 */
export function termsWithoutDefinition(archive: Buffer): Set<string> {
  const json = unzipSingleFile(archive, EXPORT_MAX_JSON_BYTES)
    .toString('utf8')
    .replace(/^\uFEFF/, '');
  const { parentTerms } = JSON.parse(json) as {
    parentTerms?: Array<{ link: string; definitions: unknown }>;
  };
  if (!Array.isArray(parentTerms) || parentTerms.length === 0)
    throw new Error('NIST glossary export lists no terms');
  return new Set(
    parentTerms
      .filter((term) => term.definitions === null)
      .map((term) => termId(term.link)),
  );
}

export async function runNistGlossary(
  ctx: AdapterContext,
): Promise<BundleFile> {
  return withProgress<NistPage, BundleFile>(
    ctx.progress,
    ADAPTER_VERSION,
    ctx.now,
    checkpointPage,
    (progress) => crawlGlossary(ctx, progress),
  );
}

async function crawlGlossary(
  ctx: AdapterContext,
  progress?: Progress<NistPage>,
): Promise<BundleFile> {
  if (progress?.finished)
    throw new CrawlPaused('this run already finished the crawl');

  const base = new URL(ctx.source.baseUrl);
  const origin = base.origin;
  const allowedHosts = [base.hostname];
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const crawler = createCrawler({
    userAgent: USER_AGENT,
    fetchImpl: ctx.fetch ?? safeFetch,
    minDelayMs: ctx.minRequestDelayMs ?? 10_000,
    paceRobots: true,
  });

  // Only term pages revalidate: a 304 on the index or a letter page would leave
  // this run with no term list to crawl.
  const fetchPage = (url: string, revalidate = false) =>
    crawler.fetch({
      url,
      allowedHosts,
      allowedContentTypePrefixes: ['text/html'],
      maxRedirects: 3,
      timeoutMs: 15_000,
      maxBytes: 5 * 1024 * 1024,
      headers: {
        'user-agent': USER_AGENT,
        ...(revalidate
          ? conditionalHeaders(ctx.previous, url, ADAPTER_VERSION)
          : {}),
      },
    });

  const indexUrl = new URL('/glossary', origin).toString();
  const indexRes = await fetchPage(indexUrl);
  if (indexRes.status !== 200) {
    throw new Error(
      `NIST glossary index fetch failed (${indexRes.status}) for ${indexUrl}`,
    );
  }

  const termUrls: string[] = [];
  const seen = new Set<string>();
  const collectTermUrls = (html: string) => {
    for (const href of extractHrefPaths(html, TERM_PATH_PREFIX)) {
      const abs = new URL(href, origin).toString();
      if (seen.has(abs)) continue;
      seen.add(abs);
      termUrls.push(abs);
      if (termUrls.length >= ctx.maxItems) break;
    }
  };

  collectTermUrls(indexRes.body.toString('utf8'));
  for (const letter of letters) {
    if (termUrls.length >= ctx.maxItems) break;
    const letterUrl = new URL(`/glossary?index=${letter}`, origin).toString();
    const res = await fetchPage(letterUrl);
    if (res.status !== 200) {
      throw new Error(
        `NIST glossary index fetch failed (${res.status}) for ${letterUrl}`,
      );
    }
    collectTermUrls(res.body.toString('utf8'));
  }
  if (termUrls.length === 0) {
    throw new Error(`NIST glossary index lists no terms: ${indexUrl}`);
  }

  const exportUrl = new URL(EXPORT_PATH, origin).toString();
  const exportRes = await crawler.fetch({
    url: exportUrl,
    allowedHosts,
    allowedContentTypePrefixes: ['application/x-zip', 'application/zip'],
    maxRedirects: 3,
    timeoutMs: 60_000,
    maxBytes: EXPORT_MAX_BYTES,
    headers: { 'user-agent': USER_AGENT },
  });
  if (exportRes.status !== 200) {
    throw new Error(
      `NIST glossary export fetch failed (${exportRes.status}) for ${exportUrl}`,
    );
  }
  const withoutDefinition = termsWithoutDefinition(exportRes.body);

  const fetchedAt = ctx.now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const documents: DraftDocument[] = [
    {
      key: INDEX_DOCUMENT_KEY,
      url: indexUrl,
      title: 'NIST CSRC Glossary index',
      contentType: shortContentType(indexRes.contentType, 'text/html'),
      contentSha256: indexRes.sha256,
      fetchedAt,
      ...documentValidators(indexRes),
    },
  ];
  const entries: DraftEntry[] = [];
  const seeAlsoBySlug = new Map<string, string[]>();
  const seenEntryKeys = new Set<string>();
  let readPages = 0;
  const seenDocumentKeys = new Set<string>([INDEX_DOCUMENT_KEY]);
  const listedTerms = termUrls.slice(0, ctx.maxItems);
  const listedKeys = new Set([
    INDEX_DOCUMENT_KEY,
    ...listedTerms.map((url) => documentKeyFor(termSlugFromUrl(url) ?? '')),
  ]);
  // A term this bundle already has is always checked, whatever the export says.
  const previousKeys = new Set(ctx.previous?.documents.map((doc) => doc.key));
  const previousUrls = new Set(ctx.previous?.documents.map((doc) => doc.url));
  const known = (url: string) =>
    previousUrls.has(url) ||
    previousKeys.has(documentKeyFor(termSlugFromUrl(url) ?? ''));
  const listedToFetch = listedTerms.filter(
    (url) => !withoutDefinition.has(termId(url)) || known(url),
  );
  const termsToFetch = [
    ...listedToFetch,
    ...unlistedPreviousUrls(ctx.previous, listedKeys),
  ];
  const pages = new Map<string, NistPage>();
  const failures = new Map<string, string>();
  const pendingFailures: string[] = [];
  for (const record of progress?.pages.values() ?? []) {
    if (
      record.parsed ||
      (record.status === 304 && previousUrls.has(record.url)) ||
      (record.emptyInRun === ctx.progress?.runId && !known(record.url))
    ) {
      pages.set(record.url, record);
      for (const url of record.failedBefore ?? [])
        failures.set(url, 'failed earlier in this crawl');
    }
  }
  const queue = termsToFetch.filter(
    (url) => !pages.has(url) && !failures.has(url),
  );
  const total = termsToFetch.length;
  let nextTermIndex = 0;
  let completedTerms = total - queue.length;
  let nextProgress = completedTerms + PROGRESS_INTERVAL;
  let paused = false;
  let failed = false;
  let firstError: unknown;
  const workerCount = Math.min(
    progress ? 1 : TERM_FETCH_CONCURRENCY,
    queue.length,
  );

  const skipped = listedTerms.length - listedToFetch.length;
  if (skipped > 0)
    console.log(
      `[nist-glossary] skipping ${skipped} terms without a definition`,
    );
  if (completedTerms > 0)
    console.log(`[nist-glossary] resuming after ${completedTerms} term pages`);
  console.log(
    `[nist-glossary] fetching ${queue.length} term pages (concurrency ${workerCount})`,
  );

  const fetchTerm = async (termUrl: string) => {
    let failure: string;
    try {
      const res = await fetchPage(termUrl, true);
      if (res.status === 200 || res.status === 304 || isGone(res.status)) {
        const page: NistPage = {
          url: termUrl,
          status: res.status,
          contentType: res.contentType,
          sha256: res.sha256,
          etag: res.etag,
          lastModified: res.lastModified,
          fetchedAt,
          parsed:
            res.status === 200
              ? parseNistTermPage(res.body.toString('utf8'))
              : null,
        };
        // A missing page can be a brief outage. Do not persist that answer
        // across jobs, or a resumed crawl could drop it without checking again.
        pages.set(termUrl, page);
        if (!progress || isGone(page.status)) return;
        if (page.status === 304 && !previousUrls.has(termUrl)) return;
        if (page.status === 200 && !page.parsed) {
          // An empty page after refusals might be part of the same outage.
          // Recheck the whole sequence if we stop before a usable response.
          if (known(termUrl) || pendingFailures.length > 0) return;
          // A fresh run may now have a definition for this term.
          page.emptyInRun = ctx.progress?.runId;
        } else if (pendingFailures.length > 0) {
          // Validate and append the failures with the page that ended them.
          // A torn record retries both. Saving only the good pages would
          // group scattered refusals into a false outage on resume.
          page.failedBefore = pendingFailures.splice(0);
        }
        progress.add(page);
        return;
      }
      failure = `HTTP ${res.status}`;
    } catch (error) {
      if (!isTransientFetchError(error)) throw error;
      failure = (error as Error).message;
    }

    // One bad page keeps its previous copy instead of ending a long crawl. The
    // crawler itself gives up when many pages fail in a row.
    failures.set(termUrl, failure);
    if (progress) pendingFailures.push(termUrl);
  };

  const fetchWorker = async () => {
    while (!failed) {
      const termUrl = queue[nextTermIndex];
      if (!termUrl) return;
      if (ctx.stopAt !== undefined && Date.now() >= ctx.stopAt) {
        paused = true;
        return;
      }
      nextTermIndex += 1;

      try {
        await fetchTerm(termUrl);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
        return;
      }
      completedTerms += 1;
      if (completedTerms >= nextProgress || completedTerms === total) {
        console.log(
          `[nist-glossary] fetched ${completedTerms}/${total} term pages`,
        );
        while (nextProgress <= completedTerms)
          nextProgress += PROGRESS_INTERVAL;
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, fetchWorker));
  if (failed) throw firstError;
  if (paused)
    throw new CrawlPaused(
      `paused after ${completedTerms} of ${total} term pages; the next job carries on`,
    );

  for (const termUrl of termsToFetch) {
    const page = pages.get(termUrl);
    const termSlug = termSlugFromUrl(termUrl);
    if (!termSlug) continue;
    const documentKey = documentKeyFor(termSlug);
    // A page the index still lists is more likely down than gone.
    if (page && isGone(page.status) && !listedKeys.has(documentKey)) {
      console.warn(
        `[nist-glossary] unlisted ${documentKey} returned HTTP ${page.status}`,
      );
      continue;
    }

    const parsed = page?.parsed;
    if (!page || !parsed) {
      // Unchanged (304), failing, or unreadable: carry the previous run's
      // document and the entries citing it forward. Their see-also targets
      // rejoin the pass below, which drops any target this run did not ingest.
      const reused = reusePreviousDocument(
        ctx.previous,
        termUrl,
        documentKey,
        ADAPTER_VERSION,
      );
      const kept = (reused?.entries ?? []).filter(
        (entry) => !seenEntryKeys.has(`${entry.entryType}:${entry.slug}`),
      );
      if (page?.status === 304 && reused) readPages += 1;
      else if (kept.length > 0 || page?.status !== 200) {
        const reason =
          page && page.status !== 200
            ? `HTTP ${page.status}`
            : (failures.get(termUrl) ?? 'page did not parse');
        console.warn(
          `[nist-glossary] ${kept.length > 0 ? 'kept the previous copy of' : 'skipped'} ${termUrl}: ${reason}`,
        );
      }
      if (
        reused &&
        kept.length > 0 &&
        !seenDocumentKeys.has(reused.document.key)
      ) {
        seenDocumentKeys.add(reused.document.key);
        documents.push(reused.document);
        for (const entry of kept) {
          seenEntryKeys.add(`${entry.entryType}:${entry.slug}`);
          seeAlsoBySlug.set(
            entry.slug,
            entry.relationships.map((relationship) => relationship.toSlug),
          );
          entries.push({ ...entry, relationships: [] });
        }
      }
      continue;
    }

    readPages += 1;
    const slug = slugify(parsed.title);
    if (!slug) continue;
    const entryKey = `${parsed.entryType}:${slug}`;
    if (seenEntryKeys.has(entryKey)) continue;

    if (seenDocumentKeys.has(documentKey)) continue;

    seenEntryKeys.add(entryKey);
    seenDocumentKeys.add(documentKey);

    documents.push({
      key: documentKey,
      url: termUrl,
      title: parsed.title,
      contentType: shortContentType(page.contentType, 'text/html'),
      contentSha256: page.sha256,
      fetchedAt: page.fetchedAt,
      ...documentValidators(page),
    });

    const single = parsed.senses.length === 1;

    entries.push({
      entryType: parsed.entryType,
      slug,
      title: parsed.title,
      aliases: parsed.aliases,
      tags: [],
      summaryMd: parsed.senses[0]!.definitionMd,
      senses: parsed.senses.map((sense) => ({
        key: single ? termSlug : `${termSlug}-${sense.index}`,
        label: sense.label ?? undefined,
        definitionMd: sense.definitionMd,
        examples: [],
        citation: {
          documentKey,
          citationText: sense.citationText,
          locator: sense.locator,
        },
      })),
      relationships: [],
    });
    seeAlsoBySlug.set(slug, parsed.seeAlso);
  }

  if (readPages === 0) throw new Error('no page could be read');

  // The content compiler rejects relationships to unknown entries, so a target
  // that this run did not ingest is dropped rather than guessed.
  const typeBySlug = new Map(
    entries.map((entry) => [entry.slug, entry.entryType]),
  );
  for (const entry of entries) {
    entry.relationships = (seeAlsoBySlug.get(entry.slug) ?? []).flatMap(
      (toSlug) => {
        const toType = typeBySlug.get(toSlug);
        if (!toType || toSlug === entry.slug) return [];
        return [{ toType, toSlug, type: 'SEE_ALSO' as const }];
      },
    );
  }

  const bundle = finalizeBundle({
    source: ctx.source,
    adapterVersion: ADAPTER_VERSION,
    documents,
    entries,
    previous: ctx.previous,
    now: ctx.now,
  });
  progress?.finish();
  return bundle;
}
