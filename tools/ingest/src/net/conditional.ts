import type { BundleFile } from '@synac/content-tools';

import type { SafeFetchResult } from './safeFetch.js';

type BundleDocument = BundleFile['documents'][number];
type BundleEntry = BundleFile['entries'][number];

/**
 * Validators for a conditional GET of `url`, taken from the previous bundle's
 * record of that same URL. They are withheld when the previous bundle came from
 * a different adapter version, because a version bump has to reparse the source
 * even when the bytes upstream are unchanged.
 */
export function conditionalHeaders(
  previous: BundleFile | null,
  url: string,
  adapterVersion: string,
): Record<string, string> {
  if (!previous || previous.adapterVersion !== adapterVersion) return {};
  const document = previous.documents.find((doc) => doc.url === url);
  if (!document) return {};

  const headers: Record<string, string> = {};
  if (document.etag) headers['if-none-match'] = document.etag;
  if (document.lastModified)
    headers['if-modified-since'] = document.lastModified;
  return headers;
}

/** Validators to record on the document this fetch produced, for the next run. */
export function documentValidators(
  result: Pick<SafeFetchResult, 'etag' | 'lastModified'>,
): { etag?: string; lastModified?: string } {
  const validators: { etag?: string; lastModified?: string } = {};
  if (result.etag) validators.etag = result.etag;
  if (result.lastModified) validators.lastModified = result.lastModified;
  return validators;
}

/**
 * True when a page says it no longer exists. That removes its entry only when
 * the index has dropped the page too. Any other failure never removes one.
 */
export function isGone(status: number): boolean {
  return status === 404 || status === 410;
}

/**
 * Pages the previous bundle holds that this run's index does not list. They are
 * crawled too, so an incomplete index cannot remove an entry: its own page has
 * to say it is gone.
 */
export function unlistedPreviousUrls(
  previous: BundleFile | null,
  listedDocumentKeys: ReadonlySet<string>,
): string[] {
  return (previous?.documents ?? [])
    .filter((doc) => !listedDocumentKeys.has(doc.key))
    .map((doc) => doc.url);
}

/**
 * What a page without new content lets this run reuse: the previous bundle's
 * document for it and the entries whose senses cite it. `documentKey` finds the
 * document after its address changed. Entries drop `updatedAt` so
 * `finalizeBundle` re-derives it, which keeps an unchanged entry's date stable.
 *
 * A document from another adapter version loses its validators. Otherwise the
 * next run would get a 304 and never reparse the page with the new version.
 */
export function reusePreviousDocument(
  previous: BundleFile | null,
  url: string,
  documentKey: string,
  adapterVersion: string,
):
  | { document: BundleDocument; entries: Array<Omit<BundleEntry, 'updatedAt'>> }
  | undefined {
  if (!previous) return undefined;
  const document =
    previous.documents.find((doc) => doc.url === url) ??
    previous.documents.find((doc) => doc.key === documentKey);
  if (!document) return undefined;

  const entries = previous.entries.flatMap(
    ({ updatedAt: _updatedAt, ...draft }) =>
      draft.senses.some((sense) => sense.citation.documentKey === document.key)
        ? [draft]
        : [],
  );
  if (previous.adapterVersion === adapterVersion) return { document, entries };
  const { etag: _etag, lastModified: _lastModified, ...reparsed } = document;
  return { document: reparsed, entries };
}
