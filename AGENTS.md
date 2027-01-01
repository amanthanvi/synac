# SynAc (monorepo) — Agent Notes

Source of truth: `docs/architecture/overview.md` (architecture) + `SPEC.md` (product background).

## Stack

- Web: Next.js App Router + TypeScript (`apps/web`), server-first, no client Convex hooks
- Backend: Convex (`convex/`) — read-only public queries + service-key-guarded runtime mutations
- Content: `content/` is the source of truth; compiled + synced by `tools/content`
- Ingest: `tools/ingest` adapters run in GitHub Actions and open PRs
- Styling: CSS Modules (`*.module.css`) + global tokens in `apps/web/src/app/globals.css`
- Package manager: pnpm (see `package.json#packageManager`)

## Workspace layout

- `apps/web/src/app/*`: public routes + `api/v1/*`
- `apps/web/src/components/*`: shared UI (`components/ui/*` primitives)
- `convex/*`: schema, public queries, sync mutations, runtime mutations
- `content/*`: sources, tags, generated bundles, overrides (see `content/README.md`)
- `tools/content`, `tools/ingest`: content pipeline + ingest adapters
- `tests/convex`: convex-test suite

## Guardrails (most common)

- Never hand-edit `content/generated/**` — regenerate via `pnpm ingest` or curate via `content/overrides/**`.
- Convex code follows `convex/_generated/ai/guidelines.md`: validators on every function, indexed queries only (no `.filter()`), bounded reads, `internal*` for private functions.
- No TS suppression (`as any`, `@ts-ignore`, `@ts-expect-error`, `as never`).
- No CSS frameworks (Tailwind/styled-components/etc). CSS Modules only.
- There is no auth surface; do not add accounts, sessions, or admin routes.
- `convex/` and `tests/convex/` are linted by `pnpm lint:convex` and typechecked by `pnpm typecheck:convex`. New Convex code must pass both.
- `tsconfig.base.json` enables `noUncheckedIndexedAccess`, `noImplicitOverride`, and `noFallthroughCasesInSwitch`. Narrow an index access before you use it; do not reach for a suppression.

## Golden commands

- Full verification gate: `pnpm gate`. It runs, in order: `lint`, `lint:convex`, `format`, `typecheck`, `typecheck:convex`, `test`, `tagging:check`, `content:check`, `content:history`, `build`.
- While iterating: `pnpm gate:changed`. It runs only the gate steps whose inputs changed since `origin/main`; `--list` prints the plan. Run `pnpm gate` once, on the final head.
- End-to-end suite: `pnpm --filter @synac/e2e test:e2e`. It needs a running local stack and is not part of `pnpm gate`.
- Content validation: `pnpm content:check`
- Convex tests: `pnpm test:convex`
- Local backend: `CONVEX_AGENT_MODE=anonymous npx convex dev`, then `pnpm --filter @synac/content-tools sync`
- Regenerate a bundle: `pnpm ingest -- --source rfc4949`

## Sharing the machine

Several agents usually work in parallel worktrees on one PC, so every local job slows the others and skews their timings.

- Pick the cheapest check that can fail for your change: one test file, then the package, then `pnpm gate:changed`.
- `pnpm test:convex` needs no backend. Start `convex dev` or build the web app only when a check has to load real pages. Each local backend holds 0.4 to 1 GB of memory until it stops.
- Before you finish, stop the backend, web server, and watchers you started, by the PID you recorded. Leave everyone else's running.
- Wait for a long job once, with a long timeout, and write its progress to a file.

## Waiting less

- Run a job that takes over two minutes in the background, work on something else, and let the harness tell you when it ends. This includes `pnpm gate` and CI checks. Loop with `sleep` only for something the harness cannot see, such as a server becoming ready, and give the loop a 60-second deadline.
- Shell calls sent together still run one after another. To run independent slow commands side by side, start each with `&` in one call and `wait` on each PID, because a bare `wait` returns 0 even when a job failed.
- Size a benchmark to finish in about a minute. Compare counts, bytes, and CPU time first: they hold on a busy machine and need no exclusive lock. Time latency last, alternating the two versions.

## Cloud Agent notes

- Node must be `24` (see `.node-version`). If the base image ships an older `node` ahead of nvm on `PATH` (e.g. `/exec-daemon/node`), put the nvm Node 24 bin directory first: `export PATH="$NVM_DIR/versions/node/$(nvm version 24)/bin:$PATH"`.
- After the anonymous Convex backend is ready, set `npx convex env set SYNAC_CONVEX_SERVICE_KEY local-dev` before `pnpm --filter @synac/content-tools sync`. Web env placeholders: `SYNAC_CONVEX_SERVICE_KEY=local-dev`, `SYNAC_RATE_LIMIT_SALT=local-dev`, `NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210`.

## Design system

- Tokens live in `apps/web/src/app/globals.css` (single source of truth).
- Prefer updating primitives in `apps/web/src/components/ui/*` rather than ad-hoc styles.

## Learned User Preferences

- When CI fails, keep iterating with real fixes until checks pass; do not skip tests or otherwise fake a green pipeline.

<!-- convex-ai-start -->

This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read
`convex/_generated/ai/guidelines.md` first** for important guidelines on
how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running
`npx convex ai-files install`.

<!-- convex-ai-end -->
