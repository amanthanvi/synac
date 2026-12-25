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
- `pnpm content:check` failures that say `is stale`, `corpus hash`, `unknown or
suppressed entry` or `is not a live entry` mean the source changed its entries,
  so the tags need a new tagging run. See [Releasing](../RELEASING.md). The last
  one also needs a new example in `content/tags.json`. Any other failure means the bundle violates the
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
