# Runbook: Ingest halted

Ingest runs as the scheduled `Ingest` GitHub Actions workflow, which
regenerates `content/generated/*` bundles and opens a PR when content changed.

## Triage

- Check the latest `Ingest` workflow runs (Actions tab) for failures.
- Each source has its own `Regenerate <source>` job. A failed source is left out,
  and the others still open a pull request, so a red run can still publish.
- After fixing a failed source, use "Re-run failed jobs". "Re-run all jobs" can
  reuse a diff from the earlier attempt when its source then fails.
- `Regenerate nist-csrc-glossary` runs out of time every week. NIST asks for 10
  seconds between requests, which is about 28 hours of crawling. The other
  sources are not affected.
- A failing adapter prints a failure line naming the source slug and the error
  in the "Regenerate bundle" step. Typical causes are a changed upstream
  HTML or JSON layout, an upstream outage, or a moved URL.
- `[crawl] retry` lines are NIST pages that timed out, lost their connection, or
  answered 429, 500, 502, 503 or 504. The crawler tries a page three times. After
  a third timeout or dropped connection the run fails. After a third error status
  on a term page, that page's entry stays as it was.
- `failed 10 pages in a row` means NIST is down or refusing the crawler. The run
  stops and nothing is written.
- `pnpm content:check` failures that say `is stale` or `corpus hash` mean the
  source changed its entries, so the tags need a new tagging run. See
  [Releasing](../RELEASING.md). Any other failure means the bundle violates the
  content schema. Treat that as an adapter bug.

## Mitigation

- Reproduce locally: `pnpm ingest -- --source <slug>`.
- Upstream outage: re-run the `Ingest` workflow later. It still has a
  `workflow_dispatch` trigger with an optional `source` input.
- Parser drift: fix the adapter in `tools/ingest/src/adapters/` (tests live
  next to each adapter).
- Broken source: set `"enabled": false` in `content/sources/<slug>.json` via
  PR; its content stops being served after the next sync, and the adapter is
  skipped.
