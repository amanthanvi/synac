# Runbook: Ingest halted

Ingest runs as the scheduled `Ingest` GitHub Actions workflow, which
regenerates `content/generated/*` bundles and opens a PR when content changed.

## Triage

- Check the latest `Ingest` workflow runs (Actions tab) for failures.
- Each source has its own `Regenerate <source>` job. A failed source is left out,
  and the others still open a pull request, so a red run can still publish.
- After an upstream outage clears, use "Re-run failed jobs" within three days,
  before the saved diffs expire. "Re-run all jobs" can reuse a diff from the
  earlier attempt when its source then fails.
- After merging a fix, start a new run with `source` left empty. A re-run uses
  the old commit.
- `Regenerate nist-csrc-glossary` runs out of time every week. NIST asks for 10
  seconds between requests, which is about 28 hours of crawling. The other
  sources are not affected.
- A failing adapter prints a failure line naming the source slug and the error
  in the "Regenerate bundle" step. Typical causes are a changed upstream
  HTML or JSON layout, an upstream outage, or a moved URL.
- `kept the previous copy of <url>` lines are pages that failed or no longer
  parse. Their entries stay as they were. Many of these lines at once mean the
  source changed its layout. If one page repeats every week, its source dropped
  the definition. Suppress that entry in `content/overrides/` to retire it.
- `removed <entry>` lines name every entry the new bundle no longer has. That
  happens when its page answers 404 or 410 and the index no longer lists it, or
  when the source renamed it. Check each one when you review the content pull
  request.
- `refusing to remove` means a run would have removed more than half of a
  source's entries, or left it more than a tenth smaller. Nothing was written. If
  the source really changed that much, adjust the limits in
  `tools/ingest/src/bundle.ts`.
- `[crawl] retry` lines are NIST pages that timed out, lost their connection, or
  answered 429, 500, 502, 503 or 504. The crawler tries a page three times. After
  a third timeout or dropped connection the run fails. After a third error status
  on a term page, that page's entry stays as it was.
- `failed 10 pages in a row` means NIST is down or refusing the crawler. The run
  stops and nothing is written.
- If `pnpm content:check` reports `is stale`, `corpus hash`,
  `unknown or suppressed entry` or `is not a live entry`, the source changed
  its entries and needs a new tagging run. See [Releasing](../RELEASING.md).
  For `is not a live entry`, also replace the example in `content/tags.json`.
  Treat other content schema failures as adapter bugs.

## Mitigation

- Reproduce locally: `pnpm ingest -- --source <slug>`.
- Upstream outage: re-run the `Ingest` workflow later. It still has a
  `workflow_dispatch` trigger with an optional `source` input.
- Parser drift: fix the adapter in `tools/ingest/src/adapters/` (tests live
  next to each adapter).
- Broken source: set `"enabled": false` in `content/sources/<slug>.json` via
  PR; its content stops being served after the next sync, and the adapter is
  skipped.
