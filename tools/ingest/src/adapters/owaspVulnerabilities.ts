import { slugify } from '@synac/content-tools';

import { safeFetch } from '../net/safeFetch.js';
import {
  decodeHtmlEntities,
  extractFirstInnerHtmlByClass,
  extractHrefPaths,
  stripHtmlTags,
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

export const ADAPTER_VERSION = 'owasp-vulnerabilities/1.0.0';
const INDEX_DOCUMENT_KEY = 'owasp-vulnerabilities-index';
const PAGE_PATH_PREFIX = '/vulnerabilities/';
const USER_AGENT = 'synac-ingest/1.0 (+https://github.com/amanthanvi/synac)';

export type ParsedOwaspVulnerability = {
  title: string;
  overviewMd: string;
};

function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function htmlToText(value: string): string {
  return normalizeText(decodeHtmlEntities(stripHtmlTags(value)));
}

function extractOverviewParagraph(html: string): string | null {
  const section = html.match(
    /<h2[^>]*\bid=["']overview["'][^>]*>[\s\S]*?<\/h2>([\s\S]*?)(<h2|$)/i,
  );
  const block = section?.[1];
  if (!block) return null;
  const p = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
  if (!p?.[1]) return null;
  return htmlToText(p[1]);
}

/** Parses an OWASP community vulnerability page; returns null when title or overview is missing. */
export function parseOwaspVulnerabilityPage(
  html: string,
): ParsedOwaspVulnerability | null {
  const titleHtml = extractFirstInnerHtmlByClass(html, 'h1', 'page-title');
  const title = titleHtml ? htmlToText(titleHtml) : null;
  if (!title) return null;

  const overview = extractOverviewParagraph(html);
  if (!overview) return null;

  return { title, overviewMd: overview };
}

/** Stable natural id for a vulnerability page, from the /vulnerabilities/<segment> path. */
export function vulnerabilitySlugFromUrl(pageUrl: string): string | null {
  const segment =
    new URL(pageUrl).pathname.split('/').filter(Boolean).pop() ?? '';
  const slug = slugify(decodeURIComponent(segment));
  return slug || null;
}

const documentKeyFor = (slug: string) => `vuln-${slug}`;

export async function runOwaspVulnerabilities(
  ctx: AdapterContext,
): Promise<BundleFile> {
  const base = new URL(ctx.source.baseUrl);
  const origin = base.origin;
  const allowedHosts = [base.hostname];
  const fetchImpl = ctx.fetch ?? safeFetch;

  // Only per-vulnerability pages revalidate: a 304 on the index would leave this
  // run with no link list to crawl.
  const fetchPage = (url: string, revalidate = false) =>
    fetchImpl({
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

  const indexUrl = new URL(PAGE_PATH_PREFIX, origin).toString();
  const indexRes = await fetchPage(indexUrl);
  if (indexRes.status !== 200) {
    throw new Error(
      `OWASP vulnerabilities index fetch failed (${indexRes.status}) for ${indexUrl}`,
    );
  }

  const indexHtml = indexRes.body.toString('utf8');
  const hrefs = extractHrefPaths(indexHtml, PAGE_PATH_PREFIX);

  const seen = new Set<string>();
  const pageUrls: string[] = [];
  for (const href of hrefs) {
    const abs = new URL(href, origin).toString();
    if (seen.has(abs)) continue;
    seen.add(abs);
    pageUrls.push(abs);
    if (pageUrls.length >= ctx.maxItems) break;
  }
  if (pageUrls.length === 0) {
    throw new Error(
      `OWASP vulnerabilities index lists no vulnerability pages: ${indexUrl}`,
    );
  }
  const listedKeys = new Set([
    INDEX_DOCUMENT_KEY,
    ...pageUrls.map((url) =>
      documentKeyFor(vulnerabilitySlugFromUrl(url) ?? ''),
    ),
  ]);
  // The previous bundle may hold addresses from before the site moved hosts, and
  // only the current host may be fetched, so keep the page name and rebase it.
  for (const url of unlistedPreviousUrls(ctx.previous, listedKeys)) {
    const page = new URL(url).pathname.split('/').filter(Boolean).pop();
    if (page) pageUrls.push(new URL(`./${page}`, indexUrl).toString());
  }

  const fetchedAt = ctx.now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const documents: DraftDocument[] = [
    {
      key: INDEX_DOCUMENT_KEY,
      url: indexUrl,
      title: 'OWASP Community Vulnerabilities index',
      contentType: shortContentType(indexRes.contentType, 'text/html'),
      contentSha256: indexRes.sha256,
      fetchedAt,
      ...documentValidators(indexRes),
    },
  ];
  const entries: DraftEntry[] = [];
  const seenEntryKeys = new Set<string>();
  let readPages = 0;
  let keptPages = 0;
  const seenDocumentKeys = new Set<string>([INDEX_DOCUMENT_KEY]);

  for (const pageUrl of pageUrls) {
    const res = await fetchPage(pageUrl, true);
    if (isGone(res.status)) continue;

    const pageSlug = vulnerabilitySlugFromUrl(pageUrl);
    if (!pageSlug) continue;
    const documentKey = documentKeyFor(pageSlug);
    const parsed =
      res.status === 200
        ? parseOwaspVulnerabilityPage(res.body.toString('utf8'))
        : null;
    if (!parsed) {
      // Unchanged (304), failing, or unreadable: carry the previous run's
      // document and the entries citing it forward.
      const reused = reusePreviousDocument(
        ctx.previous,
        pageUrl,
        documentKey,
        ADAPTER_VERSION,
      );
      const kept = (reused?.entries ?? []).filter(
        (entry) => !seenEntryKeys.has(`${entry.entryType}:${entry.slug}`),
      );
      if (res.status === 304) readPages += 1;
      else if (kept.length > 0 || res.status !== 200) {
        if (kept.length > 0) keptPages += 1;
        console.warn(
          `[owasp-vulnerabilities] ${kept.length > 0 ? 'kept the previous copy of' : 'skipped'} ${pageUrl}: ${
            res.status === 200 ? 'page did not parse' : `HTTP ${res.status}`
          }`,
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
          entries.push(entry);
        }
      }
      continue;
    }

    readPages += 1;
    const slug = slugify(parsed.title);
    if (!slug) continue;
    const entryKey = `TERM:${slug}`;
    if (seenEntryKeys.has(entryKey)) continue;

    if (seenDocumentKeys.has(documentKey)) continue;

    seenEntryKeys.add(entryKey);
    seenDocumentKeys.add(documentKey);

    documents.push({
      key: documentKey,
      url: pageUrl,
      title: parsed.title,
      contentType: shortContentType(res.contentType, 'text/html'),
      contentSha256: res.sha256,
      fetchedAt,
      ...documentValidators(res),
    });

    entries.push({
      entryType: 'TERM',
      slug,
      title: parsed.title,
      aliases: [],
      tags: [],
      summaryMd: parsed.overviewMd,
      senses: [
        {
          key: pageSlug,
          definitionMd: parsed.overviewMd,
          examples: [],
          citation: {
            documentKey,
            citationText: `OWASP Community Pages, "${parsed.title}"`,
            locator: '#overview',
          },
        },
      ],
      relationships: [],
    });
  }

  if (keptPages > 0 && readPages === 0)
    throw new Error(
      `no page could be read; ${keptPages} failed or did not parse`,
    );

  return finalizeBundle({
    source: ctx.source,
    adapterVersion: ADAPTER_VERSION,
    documents,
    entries,
    previous: ctx.previous,
    now: ctx.now,
  });
}
