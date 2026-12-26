# Architecture overview

SynAc is a GitOps content system: the repository is the source of truth for
everything the site serves, and the runtime is a thin, read-mostly serving
layer. There are no user accounts anywhere.

```
content/  ──compile──▶  tools/content  ──sync──▶  Convex  ◀──queries──  apps/web
   ▲                                                                      (Next.js)
   │ PRs (humans + scheduled ingest workflow)
tools/ingest
```

## Content plane (git)

- `content/sources/*.json` is the source registry: license terms, attribution
  requirements, trust tier, ingest adapter config. A source contributes
  content only when enabled with complete license terms.
- `content/tags.json` is the curated taxonomy.
- `content/tag-assignments.json` holds reviewed, content-addressed automatic tag
  assignments and classifier provenance. Manual add/remove overrides remain
  authoritative.
- `content/generated/<source>.json` holds machine-owned per-source bundles
  (entries, senses, citations). Written only by `tools/ingest`; deterministic,
  so unchanged upstream content produces zero diff.
- `content/overrides/{term,acronym}/<slug>.json` holds sparse human curation:
  summaries, tags, aliases, relationships, editorial senses, and suppression
  (the takedown mechanism).
- `content/redirects.json` holds slug redirects for renamed entries.

`tools/content` validates all of it (`pnpm content:check`, run on every PR)
and compiles bundles + overrides into normalized rows with resolved citations,
search documents, and denormalized counts. The compiler output carries a
`contentVersion` hash of the whole dataset.

After the compiler resolves citations it groups near-identical senses across
sources into meanings. The lead sense of a group supplies the definition the
page renders; every other source in the group is attached to it as an
attestation carrying that source's own wording, citation, and license. When two
meanings are alike enough to confuse a reader and neither carries a label, the
compiler emits a `needsLabel` warning for a maintainer to resolve with an
override. Grouping is deterministic, so the same content always compiles to the
same meanings. See `docs/content/senses.md`.

## Sync (CI → Convex)

On every push to `main`, the deploy workflow runs `npx convex deploy`, builds a
deterministic batch manifest, and stages an immutable generation through
chunked internal mutations (`convex/sync.ts`). Batch hashes, table counts, tag
counts, and source counts must match before one mutation atomically changes the
active `contentVersion`. Public queries pin that active generation, so a failed
or partial stage leaves the prior dataset intact. Stale generations are pruned
only after activation. Re-running an acknowledged batch or active manifest
changes no content; reverting a content PR converges the deployment back.
Runtime tables are never touched by sync.

Each entry batch also appends its slugs to `slugChunks`, in slug order and in
the same transaction. `slugLists` counts them. The commit marks the lists ready
only if the counts match the manifest, in the mutation that changes
`contentVersion`. Sitemaps and the dataset export read these lists.

If the active generation has no complete lists, readers walk its entries, which
is slower and returns the same slugs. This happens when functions without slug
lists staged the content. The next sync schedules `sync:rebuildSlugLists`, which
fills the lists from the stored entries, even if the content did not change. To
run it by hand, pass the active `contentVersion` as `syncVersion`. Each run does
one step and schedules the next. `sync:status` reports `listsReady` once all are
done.
The sync tool waits for it, so a build that does not finish fails the deploy
workflow after the new content is active.

After the commit, `sync:buildBrowseLists` sorts the entries of one browse letter
per step and stores them in `browseChunks`, 50 list items per row, in both sort
orders. A browse page reads only the rows it shows instead of every entry of
its letter. It scans the letter's entries when the letter has no rows yet, and
always when a text or tag filter is set. A scan stops at 1,000 entries, so in a
larger letter a filter does not see the rest. A letter with more than 3,000
entries or 4 MiB gets no list and is always scanned, and the build logs a
warning. The next sync starts a missing
build, even if the content did not change, and `listsReady` covers these lists
too. Raise `BROWSE_LIST_FORMAT` after a change to the sort order or to the stored
fields: readers then ignore the old lists, and the next sync replaces them. A new
stored field has to be optional in the schema, or the deploy fails on the old
rows. To
run the build by hand, pass the active `contentVersion` as `syncVersion` and `0`
as `step`.

## Serving plane (Convex + Next.js)

- `convex/schema.ts` declares native `v.id()` relations and literal-union types.
  Content tables (sources, tags, entries, senses, entryTags, entrySources,
  relationships, redirects, tagRedirects, slugLists, slugChunks, browseChunks)
  are populated only by sync. The rate limiter component holds the only runtime
  state, and sync never touches it.
- Public queries (`publicEntries`, `publicBrowse`, `tags`, `sources`,
  `search`, `sitemap`) are indexed, bounded reads; counts are denormalized at
  compile time, never computed by scanning.
- The one runtime mutation (`rateLimit.consume`) requires
  `SYNAC_CONVEX_SERVICE_KEY`, held only by the Next.js server, and computes all
  timestamps server-side. Rate limiting uses the official
  `@convex-dev/rate-limiter` component.
- `apps/web` is a server-first Next.js app; it imports typed function
  references from `convex/_generated/api` via `src/lib/convex.ts`.

Pages and API routes read through a server-side data cache keyed by cache tags.
Content refreshes when something drops the `content` tag, not on a schedule. The
deploy workflow calls the revalidate endpoint once the content sync finishes,
which drops the tag. The next request for each entry still gets the old copy and
starts the refresh; the one after that gets the new generation.

Entries also expire after one day (`CONTENT_TTL_SECONDS` in
`apps/web/src/lib/convex.ts`). That is a backstop. It limits how long an old
page, or a 404 for an entry that now exists, survives a missed revalidate call.
A shorter expiry repeats reads of content that has not changed. A longer one
leaves a missed call visible for longer. The same limit covers preview
deployments, whose separate cache the workflow never drops. Searches, typed
filters and tag filters expire after one hour, so that made-up text does not
fill the cache. The health check's read also keeps one hour.

## Ingest plane (GitHub Actions)

`tools/ingest` holds one adapter per source (NIST CSRC, NICCS, RFC 4949,
OWASP, MITRE ATT&CK) plus an SSRF-safe fetcher. Adapters are pure producers:
fetch → parse → emit a bundle. A weekly scheduled workflow (`ingest.yml`)
regenerates bundles and opens a pull request only when something changed;
review happens as ordinary PR review.

## Decisions of record

- No accounts, no admin surface: all write paths are pull requests;
  GitHub authenticates contributors; git history is the audit log; takedowns
  are `suppress` overrides. (Replaced the former Clerk + admin UI + RBAC
  tables.)
- Native Convex IDs: the former string-UUID `id` + `by_appId`
  compatibility layer from the Postgres era was removed in the GitOps
  cutover; the deployment is rebuilt from repo content, so data migrations
  are replaced by re-syncs.
- Ingest runs in CI, not in Convex: adapters stay plain, testable Node
  code with no runtime limits, and their output is reviewable before it
  publishes.
