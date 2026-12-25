import {
  bundleFileSchema,
  type BundleFile,
  type SourceFile,
} from '@synac/content-tools';

import type { FetchImpl } from './net/safeFetch.js';

export type DraftDocument = BundleFile['documents'][number];
export type DraftEntry = Omit<BundleFile['entries'][number], 'updatedAt'>;

export type AdapterContext = {
  source: SourceFile;
  previous: BundleFile | null;
  maxItems: number;
  now: Date;
  /** Network seam; defaults to safeFetch. Tests pass a stub instead of mocking the module. */
  fetch?: FetchImpl;
  /** Per-host floor between request starts; defaults to the crawler's own floor. */
  minRequestDelayMs?: number;
};

export type Adapter = (ctx: AdapterContext) => Promise<BundleFile>;

/** `text/html; charset=utf-8` narrowed to the media type a bundle records. */
export function shortContentType(
  contentType: string,
  fallback: string,
): string {
  return contentType.split(';')[0]?.trim() || fallback;
}

/**
 * A run that removes more than this share of a source's entries is refused.
 * Small sources may lose a few entries without tripping it.
 */
const MAX_REMOVED_SHARE = 0.1;
const MAX_REMOVED_ENTRIES = 10;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, val: unknown) =>
    isPlainObject(val)
      ? Object.fromEntries(
          Object.entries(val).sort(([a], [b]) => a.localeCompare(b)),
        )
      : val,
  );
}

/**
 * Assembles a deterministic bundle:
 * - entries sorted by (type, slug), senses kept in adapter order
 * - each entry's updatedAt is preserved from the previous bundle when its
 *   content is unchanged, so re-runs only produce diffs for real changes
 * - if nothing changed at all, the previous bundle is returned byte-identical
 *   (generatedAt/fetchedAt included) so the ingest workflow opens no PR
 */
export function finalizeBundle(input: {
  source: SourceFile;
  adapterVersion: string;
  documents: DraftDocument[];
  entries: DraftEntry[];
  previous: BundleFile | null;
  now: Date;
}): BundleFile {
  const today = input.now.toISOString().slice(0, 10);
  const previousEntries = new Map(
    (input.previous?.entries ?? []).map((entry) => [
      `${entry.entryType}:${entry.slug}`,
      entry,
    ]),
  );

  const entries = [...input.entries]
    .sort(
      (a, b) =>
        a.entryType.localeCompare(b.entryType) || a.slug.localeCompare(b.slug),
    )
    .map((entry) => {
      const previous = previousEntries.get(`${entry.entryType}:${entry.slug}`);
      const unchanged =
        previous &&
        stableStringify({ ...previous, updatedAt: undefined }) ===
          stableStringify(entry);
      return { ...entry, updatedAt: unchanged ? previous.updatedAt : today };
    });

  const bundle: BundleFile = bundleFileSchema.parse({
    schemaVersion: 1,
    source: input.source.slug,
    generatedAt: input.now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    adapterVersion: input.adapterVersion,
    documents: [...input.documents].sort((a, b) => a.key.localeCompare(b.key)),
    entries,
  });

  const kept = new Set(entries.map((e) => `${e.entryType}:${e.slug}`));
  const removed = [...previousEntries.keys()].filter((key) => !kept.has(key));
  const limit = Math.max(
    MAX_REMOVED_ENTRIES,
    previousEntries.size * MAX_REMOVED_SHARE,
  );
  if (removed.length > 0 && (kept.size === 0 || removed.length > limit)) {
    throw new Error(
      `refusing to remove ${removed.length} of ${previousEntries.size} entries, starting with ${removed.slice(0, 3).join(', ')}`,
    );
  }
  for (const key of removed)
    console.warn(`[${input.source.slug}] removed ${key}`);

  // Byte-identical short-circuit: ignore run timestamps when comparing.
  if (input.previous) {
    const normalize = (b: BundleFile) =>
      stableStringify({
        ...b,
        generatedAt: undefined,
        documents: b.documents.map((doc) => ({ ...doc, fetchedAt: undefined })),
      });
    if (normalize(input.previous) === normalize(bundle)) return input.previous;
  }

  return bundle;
}
