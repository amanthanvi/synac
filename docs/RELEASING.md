# Releasing SynAc

Deployment is continuous. Every push to `main` triggers the `Deploy` workflow,
which runs the full repository gate, deploys the Convex functions, syncs the
compiled content, waits until stale rows are pruned and the stored lists are
ready, and then asks the web app to revalidate its cached pages. A failed gate or
a non-convergent sync never reports a successful content deployment. If the sync
stops with `listsReady=false`, the new content is live and correct but some pages
are slow. The next sync builds the lists again. Vercel builds the web app from
`main` independently.

The revalidate step is the last one. It sends `POST` to
`$NEXT_PUBLIC_SITE_URL/api/v1/internal/revalidate` with an
`Authorization: Bearer $SYNAC_REVALIDATE_SECRET` header and the body
`{"tags":["content"]}`. Pages read through a tagged server-side data cache, so
without this call a merged content change can stay invisible for up to a day,
until the cache entry expires on its own. The step retries up to five times when
the site is unreachable or answers with a server error. It also runs when the
sync step fails, because a sync can fail after it activates the new generation.
If the step still fails, re-run the failed job, unless a newer run has finished
since: a re-run deploys its own older commit.

There is no manual deploy trigger. `workflow_dispatch` was removed from the
`Deploy` workflow. To force a redeploy, push to `main`:

```sh
git commit --allow-empty -m "chore: redeploy"
git push
```

Content sync stages a complete, hash-bound generation while the prior
generation remains active. Activation is one Convex mutation after exact
batch, table, tag, and source counters match. A failed stage is safe to retry;
if its content version is unchanged, the client resumes at the first
unacknowledged batch. To abandon a stale pending generation, run
`npx convex run sync:abortPending '{"syncVersion":"<pending-version>"}' --prod`
and wait until `sync:status` no longer reports `pending` before deploying a
different generation.

Deploy is push-only. The assignment-history gate receives the trusted previous
`main` SHA from GitHub and fails if accepted assignments disappear without
reviewed removals. Recovery uses a reviewed `main` commit; there is no
operator-supplied history baseline.

`pnpm gate` runs the compiler first, then assignment history. Outside CI, the
history check uses the merge base with `origin/main` when available. Set
`SYNAC_ASSIGNMENTS_BASE_REF=<trusted-base-sha>` only when reproducing a specific
CI comparison locally.

## Tag taxonomy and assignment releases

Tag classification is an offline, one-off GitOps operation. It has no schedule
and no request-time model dependency. Transport request/response files and raw
review events stay ignored or in the external sealed store; only reviewed
assignments, manifests, hashes, and aggregate reports enter Git.

1. Prepare and run the pinned classifier generation under
   `experiments/tagging/production-backfill/`.
2. Collect only matching, evidence-valid proposals from both order-reversed
   passes.
3. Run the independent local adversarial reviewers. Any disagreement, invalid
   evidence, prompt-injection signal, unavailable model, or incomplete output
   abstains.
4. Emit `content/tag-assignments.json` and its deterministic report with
   `emit-assignments.ts`. Never edit the artifact by hand.
5. Review added/removed pairs, per-Tag counts, corpus coverage, provenance
   hashes and any explicit removal records. Run `pnpm gate`,
   `pnpm content:check:strict` and `pnpm tagging:check:live`. The last command
   verifies frozen reference quotes and rubric anchors against live entries.
   Refresh outdated controls before releasing tags. Ordinary content edits
   and takedowns run the harness unit tests without requiring frozen quotes.
6. Merge through the normal content PR. CI runs both release checks on every pull
   request that changes `content/tags.json` or `content/tag-assignments.json`.
   Deployment stages and verifies the complete generation before the atomic
   activation described above.

Taxonomy v2 fails closed without a release assignment artifact. Removing a
prior accepted pair requires a reviewed removal record. If inference or review
fails, commit nothing; the previous content generation remains
production-active. Rollback is a reviewed revert of the taxonomy/assignment
commit followed by the normal sync.

### Between tagging runs

The artifact records the classification hash of every Entry the run saw
(`classifiedEntries`), and each assignment carries the hash of its own Entry.
Editing one Entry invalidates only that Entry's automatic tags.

`pnpm content:check` reports drift from the classified corpus as warnings.
Both `pnpm gate` and the `Deploy` workflow use this default check.

- An Entry whose classified text changed loses its automatic tags until the
  next tagging run. The check names each dropped pair. An `addTags` override
  keeps a tag by hand in the meantime.
- One summary warning counts new, changed and removed Entries. A contract
  example that no longer refers to a live Entry also produces a warning.
- A suppressed Entry never blocks the check. Its tags stop serving, and the
  check warns if it was a Tag contract example.
- The release floors, 30% Entry coverage and 25 Entries per published Tag, are
  advisory. New untagged Entries and dropped stale tags can reduce coverage
  between tagging runs.

`pnpm content:check:strict` turns each of those warnings into an error, except
the suppression warnings: a takedown never waits on a tagging run. The floors
count only served Entries, as the emitter does, so a takedown can still take a
Tag below its floor. The default check warns, and the next tagging release has
to restore the floor or stop publishing the Tag. Both modes
fail on integrity problems: a taxonomy or thresholds hash mismatch, a foreign
run ID, a duplicate pair, a score below its threshold, a row whose hash is not
the one its run classified, and a published Tag above the 5000-Entry UI limit.
Any edit to `content/tags.json` changes the taxonomy hash, so it needs a new
tagging run in both modes.

A `schemaVersion` 1 artifact bound one hash over the whole corpus. Compile
rejects it. Convert it with
`pnpm --filter @synac/content-tools migrate:tag-assignments`, which succeeds
only when the live corpus reproduces that corpus hash exactly.

## Required configuration

GitHub repository secrets:

- `CONVEX_DEPLOY_KEY` is the production deploy key from the Convex dashboard,
  under Deployment settings then Deploy keys.
- `SYNAC_REVALIDATE_SECRET` is the bearer token the Deploy workflow presents to
  the revalidate endpoint. It must match the value set in Vercel.

Convex production deployment environment variables:

- `SYNAC_CONVEX_SERVICE_KEY` is a random secret shared with the web server.

Vercel environment variables (see `.env.example`):

- `NEXT_PUBLIC_CONVEX_URL` points at the production Convex deployment.
- `NEXT_PUBLIC_SITE_URL` is `https://synac.app` in production.
- `SYNAC_CONVEX_SERVICE_KEY` matches the value set on the Convex deployment.
- `SYNAC_RATE_LIMIT_SALT` is required in production. The server refuses to
  start without it; there is no development fallback value.
- `SYNAC_REVALIDATE_SECRET` matches the GitHub repository secret of the same
  name.

Rotating any of these means setting the new value in both places before the
next deploy. See `docs/runbooks/suspected-compromise.md`.

## Vercel project settings

The Vercel project's Root Directory is `apps/web`, and the only Vercel config
is `apps/web/vercel.json`. It changes to the repository root to install the
whole workspace and build `@synac/web`, then points Vercel at `.next` inside
the app. Do not add a `vercel.json` at the repository root: with the Root
Directory set to `apps/web` it resolves paths twice (`apps/web/apps/web/.next`)
and the deploy fails after a successful build.

## Cutting a versioned release

1. Confirm CI is green on `main`.
2. Update `CHANGELOG.md`, which is canonical, and mirror the entry in
   `apps/web/src/changelog.ts`.
3. Bump `version` in the root `package.json` and in every workspace
   `package.json`.
4. Bump `version` in `CITATION.cff` to the same number.
5. Run `pnpm version:check`. It compares the root `package.json`, every
   workspace `package.json`, `CITATION.cff`, and the newest release heading in
   `CHANGELOG.md`, and it names every file that disagrees.
6. Run `pnpm gate`.
7. Tag and push: `git tag vX.Y.Z && git push --tags`.
8. Watch the `Deploy` workflow to the end, including the revalidate step, then
   load a changed entry page to confirm the cache picked up the new generation.

## Rollback

- Content problem: revert the offending content PR — the next sync converges
  the deployment to the reverted state.
- Function problem after the generation schema has shipped: repair forward with
  a compatibility-preserving function change. Do not redeploy a schema that
  rejects `syncMeta.pending`, generation metadata, typed tag links, or tag
  redirects already present in production.
- Catastrophic data problem: restore the latest Convex backup, then re-run
  the sync from `main`.
