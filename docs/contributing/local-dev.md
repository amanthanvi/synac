# Local development

The quickest path to run SynAc locally.

## Prereqs

- Node `24` (see `.node-version`)
- pnpm (see `package.json#packageManager`; `corepack enable` handles it)

No database to install: local development uses a throwaway anonymous Convex
backend that the Convex CLI downloads and runs for you.

## Setup

1. `pnpm install`
2. Start the local backend (keeps running; deploys the functions and writes
   `.env.local`):

   ```sh
   CONVEX_AGENT_MODE=anonymous npx convex dev
   ```

3. Configure the service key on the local deployment (any value):

   ```sh
   npx convex env set SYNAC_CONVEX_SERVICE_KEY local-dev
   ```

4. Seed it from the repo content:

   ```sh
   pnpm --filter @synac/content-tools sync
   ```

5. Run the web app in another terminal:

   ```sh
   NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210 \
   SYNAC_CONVEX_SERVICE_KEY=local-dev \
   SYNAC_RATE_LIMIT_SALT=local-dev \
   pnpm --filter @synac/web dev
   ```

## Everyday commands

- `pnpm gate:changed` runs only the gate steps whose inputs changed since
  `origin/main`. Use it while you iterate.
- `pnpm gate` runs the full verification gate. Run it before every PR.
- `pnpm content:check` validates and compiles `content/` only.
- `pnpm content:check:strict` also fails when the content has drifted from the
  last tagging run or misses a release floor. Run it before a tagging release.
- `pnpm test:convex` runs the backend test suite with convex-test. No running
  backend needed.
- `pnpm ingest -- --source rfc4949` regenerates one source bundle from
  upstream.

## Verification gate

`pnpm gate` runs these steps in order:

1. `pnpm lint`
2. `pnpm lint:convex`
3. `pnpm format`
4. `pnpm typecheck`
5. `pnpm typecheck:convex`
6. `pnpm test`
7. `pnpm tagging:check`
8. `pnpm content:check`
9. `pnpm content:history`
10. `pnpm build`

CI uses `pnpm lint:strict` for the lint step. Pull requests that change
`content/tags.json` or `content/tag-assignments.json` also run
`pnpm content:check:strict` and `pnpm tagging:check:live`. Changes to the
synthetic reference code, controls or benchmark inputs also run the live
check. Run the gate before pushing.

`pnpm gate` does not run the end-to-end suite. The `Quality` workflow runs
that.

## End-to-end tests

The e2e suite needs the full local stack, including a production build of the
web app. Install the browser once:

```sh
npx playwright install --with-deps chromium
```

Then bring the stack up, each step in order:

1. Start the local backend and leave it running:

   ```sh
   CONVEX_AGENT_MODE=anonymous npx convex dev
   ```

2. Set the service key on the local deployment:

   ```sh
   npx convex env set SYNAC_CONVEX_SERVICE_KEY local-dev
   ```

3. Seed it from the repo content:

   ```sh
   pnpm --filter @synac/content-tools sync
   ```

4. Build the web app:

   ```sh
   NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210 \
   SYNAC_CONVEX_SERVICE_KEY=local-dev \
   SYNAC_RATE_LIMIT_SALT=local-dev \
   NEXT_PUBLIC_SITE_URL=http://localhost:3000 \
   pnpm --filter @synac/web build
   ```

5. Serve the build:

   ```sh
   NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210 \
   SYNAC_CONVEX_SERVICE_KEY=local-dev \
   SYNAC_RATE_LIMIT_SALT=local-dev \
   NEXT_PUBLIC_SITE_URL=http://localhost:3000 \
   pnpm --filter @synac/web start
   ```

6. Run the suite against it:

   ```sh
   E2E_BASE_URL=http://localhost:3000 pnpm --filter @synac/e2e test:e2e
   ```

The suite is Playwright plus axe, chromium only.

`errorRetry.spec.ts` starts its own server from the build in step 4, on a free
port, and fails that server's backend calls. Run it on the machine that built
the app.

## Editing content

See `content/README.md` and the "Contributing content" section of
`CONTRIBUTING.md`. After editing content, re-run the sync (step 4) to see it
locally.

The local sync does not drop the web app's content cache, which lasts a day. If
a page still shows old or empty content after a sync, stop the web app, delete
`apps/web/.next`, and start it again. Build again first if you serve a
production build.
