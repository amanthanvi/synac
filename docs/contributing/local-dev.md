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
- `pnpm test:convex` runs the backend test suite with convex-test. No running
  backend needed.
- `pnpm ingest -- --source rfc4949` regenerates one source bundle from
  upstream.

## Verification gate

`pnpm gate` runs the steps in the `gate` script of `package.json`. Run it before
you push. CI runs the same steps, but lints with `pnpm lint:strict`, which fails
on any warning, and first deploys the Convex functions to a throwaway local
backend. Other workflows run the end-to-end suite, Lighthouse, the link check,
and the security scans.

## End-to-end tests

The e2e suite needs the full local stack, including a production build of the
web app. Install the browser once:

```sh
npx playwright install --with-deps chromium
```

Then bring the stack up, each step in order:

1. Follow Setup steps 1 to 4 and leave the backend running.
2. Build and serve the web app:

   ```sh
   export NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210
   export SYNAC_CONVEX_SERVICE_KEY=local-dev
   export SYNAC_RATE_LIMIT_SALT=local-dev
   export NEXT_PUBLIC_SITE_URL=http://localhost:3000
   pnpm --filter @synac/web build && pnpm --filter @synac/web start
   ```

3. Run the suite against it, in another terminal:

   ```sh
   E2E_BASE_URL=http://localhost:3000 pnpm --filter @synac/e2e test:e2e
   ```

The suite is Playwright plus axe, chromium only.

## Editing content

See `content/README.md` and the "Contributing content" section of
`CONTRIBUTING.md`. After editing content, re-run the sync (step 4) to see it
locally.
