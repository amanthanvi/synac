/**
 * Pushes the compiled content/ dataset into a Convex deployment through the
 * internal sync mutations, then prints the deployment's sync status.
 *
 * Usage: tsx src/sync.ts [--prod]
 *   - locally: uses the deployment configured by `npx convex dev` (.env.local)
 *   - in CI:   set CONVEX_DEPLOY_KEY and pass --prod
 */
import path from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';

import { compileContent } from './compile.js';
import {
  callWithRetries,
  connect,
  type FunctionKind,
} from './convex-client.js';
import { loadContentDir } from './load.js';
import type { CompiledDataset } from './model.js';
import {
  createSyncPlan,
  isSyncCommitApplied,
  isSyncConverged,
  stripUndefined,
  type SyncBatchKind,
} from './sync-plan.js';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const prod = process.argv.includes('--prod');

const CONVERGENCE_TIMEOUT_MS = 300_000;

async function callConvex<T>(
  kind: FunctionKind,
  fn: string,
  args: unknown,
  options: Parameters<typeof callWithRetries>[4] = {},
): Promise<T> {
  return (await callWithRetries(transport, kind, fn, args, options)) as T;
}

const SYNC_FUNCTIONS: Record<SyncBatchKind, string> = {
  sources: 'sync:upsertSources',
  tags: 'sync:upsertTags',
  entries: 'sync:upsertEntries',
  relationships: 'sync:upsertRelationships',
  redirects: 'sync:upsertRedirects',
  tagRedirects: 'sync:upsertTagRedirects',
};

async function pushDataset(dataset: CompiledDataset): Promise<void> {
  const plan = createSyncPlan(dataset);
  const begin = await callConvex<{
    alreadyCurrent: boolean;
    nextBatchOrdinal: number;
  }>('mutation', 'sync:begin', {
    syncVersion: plan.syncVersion,
    manifestHash: plan.manifestHash,
    batchHashes: plan.batchHashes,
    expectedCounts: plan.expectedCounts,
    expectedTagCounts: plan.expectedTagCounts,
    expectedSourceCounts: plan.expectedSourceCounts,
  });
  if (begin.alreadyCurrent) return;
  if (
    begin.nextBatchOrdinal < 0 ||
    begin.nextBatchOrdinal > plan.batches.length
  ) {
    throw new Error(
      `pending sync returned invalid next batch ordinal ${begin.nextBatchOrdinal}`,
    );
  }
  let entryChunk = plan.batches
    .slice(0, begin.nextBatchOrdinal)
    .filter((batch) => batch.kind === 'entries').length;
  for (
    let ordinal = begin.nextBatchOrdinal;
    ordinal < plan.batches.length;
    ordinal += 1
  ) {
    const batch = plan.batches[ordinal];
    if (!batch) throw new Error(`sync plan batch ${ordinal} is missing`);
    await callConvex('mutation', SYNC_FUNCTIONS[batch.kind], {
      syncVersion: plan.syncVersion,
      manifestHash: plan.manifestHash,
      ordinal,
      batchHash: batch.hash,
      rows: stripUndefined(batch.rows),
    });
    if (batch.kind === 'entries') {
      entryChunk += 1;
      console.log(
        `entries: chunk ${entryChunk} pushed (${batch.rows.length} rows)`,
      );
    }
  }
  await callConvex(
    'mutation',
    'sync:commit',
    {
      syncVersion: plan.syncVersion,
      manifestHash: plan.manifestHash,
    },
    {
      reconcile: async () =>
        isSyncCommitApplied(
          await callConvex<{ contentVersion?: string }>(
            'query',
            'sync:status',
            {},
            // The commit retries around this, so keep its own retries short.
            { noAnswerDelaysMs: [1_000, 2_000] },
          ),
          plan.syncVersion,
        ),
    },
  );
}

async function waitForConvergence(expectedVersion: string): Promise<string> {
  const deadline = Date.now() + CONVERGENCE_TIMEOUT_MS;
  for (;;) {
    const status = await callConvex<{
      contentVersion?: string;
      prunePending?: boolean;
    }>('query', 'sync:status', {}, { deadline });
    if (status.contentVersion !== expectedVersion) {
      throw new Error(
        `sync status version ${status.contentVersion ?? 'missing'} does not match ${expectedVersion}`,
      );
    }
    if (isSyncConverged(status)) return JSON.stringify(status, null, 2);
    if (Date.now() >= deadline)
      throw new Error(
        `content sync did not finish stale-row pruning within ${CONVERGENCE_TIMEOUT_MS / 1_000} seconds`,
      );
    await sleep(1_000);
  }
}

async function verifyTagConvergence(dataset: CompiledDataset): Promise<void> {
  const actualTags = await callConvex<
    Array<{ slug: string; entryCount: number }>
  >('query', 'tags:directory', {});
  const expectedBySlug = new Map(
    dataset.tags.map((tag) => [tag.slug, tag.entryCount]),
  );
  if (actualTags.length !== dataset.tags.length) {
    throw new Error(
      `production tag count ${actualTags.length} does not match compiled count ${dataset.tags.length}`,
    );
  }
  for (const tag of actualTags) {
    const expectedCount = expectedBySlug.get(tag.slug);
    if (expectedCount === undefined || expectedCount !== tag.entryCount) {
      throw new Error(
        `production tag ${tag.slug} declares ${tag.entryCount}; compiled dataset declares ${expectedCount ?? 'missing'}`,
      );
    }
    const entryKeys = new Set<string>();
    for (let page = 1; page <= 100; page += 1) {
      const result = await callConvex<{
        entries: Array<{ key: string }>;
        hasMore: boolean;
      }>('query', 'tags:entriesForTag', {
        tagSlug: tag.slug,
        entryType: null,
        page,
        pageSize: 100,
      });
      for (const entry of result.entries) {
        if (entryKeys.has(entry.key))
          throw new Error(
            `production tag ${tag.slug} repeats entry ${entry.key}`,
          );
        entryKeys.add(entry.key);
      }
      if (!result.hasMore) break;
      if (page === 100)
        throw new Error(
          `production tag ${tag.slug} exceeds the supported 10,000-entry verification bound`,
        );
    }
    if (entryKeys.size !== expectedCount) {
      throw new Error(
        `production tag ${tag.slug} enumerates ${entryKeys.size}; expected ${expectedCount}`,
      );
    }
  }
}

const contentDir =
  process.env.SYNAC_CONTENT_DIR ?? path.join(repoRoot, 'content');
const loaded = await loadContentDir(contentDir);
if (!loaded.ok) {
  for (const error of loaded.errors) console.error(`  ✗ ${error}`);
  process.exit(1);
}
const result = compileContent(loaded.input);
if (!result.ok) {
  for (const error of result.errors) console.error(`  ✗ ${error}`);
  process.exit(1);
}

console.log(
  `syncing ${result.dataset.entries.length} entries (version ${result.dataset.contentVersion.slice(0, 12)}) ` +
    `to ${prod ? 'production' : 'the local dev deployment'}`,
);
const transport = await connect({ repoRoot, prod });
await pushDataset(result.dataset);
console.log(
  `sync status: ${await waitForConvergence(result.dataset.contentVersion)}`,
);
await verifyTagConvergence(result.dataset);
console.log('tag convergence: verified');
