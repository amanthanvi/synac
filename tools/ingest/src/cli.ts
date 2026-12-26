/**
 * Regenerates content/generated/<source>.json bundles from upstream sources.
 *
 * Usage:
 *   pnpm --filter @synac/ingest-tools ingest -- --source rfc4949
 *   pnpm --filter @synac/ingest-tools ingest -- --all
 *   pnpm --filter @synac/ingest-tools ingest -- --list [--source <slug>]
 *
 * A crawl too long for one job takes `--progress <file>`, which keeps finished
 * pages, and `--minutes <n>`, which stops it in time to hand over. Run the same
 * command again to carry on. No bundle is written until every page is done.
 *
 * `--list` prints the ingestable source slugs as a JSON array without fetching
 * anything; the scheduled workflow builds its per-source job matrix from it.
 *
 * Bundles are deterministic: a run against unchanged upstream content leaves
 * the files byte-identical, so the scheduled workflow only opens a PR when
 * something really changed.
 */
import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import {
  bundleFileSchema,
  sourceFileSchema,
  type SourceFile,
} from '@synac/content-tools';

import type { Adapter, AdapterContext } from './bundle.js';
import { CrawlPaused } from './progress.js';
import { runRfc4949 } from './adapters/rfc4949.js';
import { runNistGlossary } from './adapters/nistGlossary.js';
import { runNiccsGlossary } from './adapters/niccsGlossary.js';
import { runOwaspVulnerabilities } from './adapters/owaspVulnerabilities.js';
import { runMitreAttackCti } from './adapters/mitreAttackCti.js';
import {
  isIngestable,
  loadSourceRegistry,
  selectIngestSources,
} from './sources.js';

const ADAPTERS: Record<string, Adapter> = {
  rfc4949Glossary: runRfc4949,
  nistGlossary: runNistGlossary,
  niccsGlossary: runNiccsGlossary,
  owaspVulnerabilities: runOwaspVulnerabilities,
  mitreAttackCti: runMitreAttackCti,
};

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const contentDir =
  process.env.SYNAC_CONTENT_DIR ?? path.join(repoRoot, 'content');

async function readJson<T>(filePath: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function loadSource(slug: string): Promise<SourceFile | null> {
  const raw = await readJson(path.join(contentDir, 'sources', `${slug}.json`));
  if (!raw) return null;
  return sourceFileSchema.parse(raw);
}

async function runSource(
  source: SourceFile,
  limits: Pick<AdapterContext, 'progress' | 'stopAt'>,
): Promise<'updated' | 'unchanged' | 'skipped'> {
  if (!isIngestable(source)) return 'skipped';
  const adapter = ADAPTERS[source.ingest.adapter];
  if (!adapter)
    throw new Error(`${source.slug}: unknown adapter ${source.ingest.adapter}`);

  const bundlePath = path.join(contentDir, 'generated', `${source.slug}.json`);
  const previousRaw = await readJson(bundlePath);
  const previous = previousRaw ? bundleFileSchema.parse(previousRaw) : null;

  const bundle = await adapter({
    source,
    previous,
    maxItems: source.ingest.maxItems ?? 10000,
    now: new Date(),
    ...limits,
  });

  if (previous && bundle === previous) return 'unchanged';
  // A cancelled write must leave the checked-in bundle intact. Keep the
  // temporary file beside it so the final rename stays on one filesystem.
  const pending = `${bundlePath}.${process.pid}.tmp`;
  await writeFile(pending, `${JSON.stringify(bundle, null, 2)}\n`);
  await rename(pending, bundlePath);
  return 'updated';
}

const args = process.argv.slice(2);
const all = args.includes('--all');
const list = args.includes('--list');
const sourceFlag = args.indexOf('--source');
const requested = sourceFlag >= 0 ? args[sourceFlag + 1] : undefined;

if (sourceFlag >= 0 && (!requested || requested.startsWith('--'))) {
  console.error('usage: --source needs a source slug');
  process.exit(1);
}

if (list) {
  try {
    const registry = await loadSourceRegistry(contentDir);
    console.log(JSON.stringify(selectIngestSources(registry, requested)));
  } catch (error) {
    console.error(`✗ ${(error as Error).message}`);
    process.exit(1);
  }
  process.exit(0);
}

if (!all && !requested) {
  console.error('usage: ingest --source <slug> | --all | --list');
  process.exit(1);
}

function flagValue(name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (value && !value.startsWith('--')) return value;
  console.error(`usage: ${name} needs a value`);
  process.exit(1);
}

const progressPath = flagValue('--progress');
const minutes = flagValue('--minutes');
if (
  minutes !== undefined &&
  (!Number.isFinite(Number(minutes)) || Number(minutes) <= 0)
) {
  console.error('usage: --minutes needs a positive number');
  process.exit(1);
}
if (minutes && !progressPath) {
  console.error('usage: --minutes requires --progress to save completed pages');
  process.exit(1);
}
if (progressPath && (all || requested !== 'nist-csrc-glossary')) {
  console.error('usage: --progress requires --source nist-csrc-glossary');
  process.exit(1);
}
const limits = {
  progress: progressPath
    ? {
        path: path.resolve(progressPath),
        runId: process.env.GITHUB_RUN_ID ?? `local-${Date.now()}`,
        attempt: process.env.GITHUB_RUN_ATTEMPT,
      }
    : undefined,
  stopAt: minutes ? Date.now() + Number(minutes) * 60_000 : undefined,
};

const slugs = all
  ? (await readdir(path.join(contentDir, 'sources')))
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace(/\.json$/, ''))
  : [requested!];

let failures = 0;
for (const slug of slugs) {
  const source = await loadSource(slug);
  if (!source) {
    console.error(`✗ ${slug}: no source registry file`);
    failures += 1;
    continue;
  }
  try {
    const outcome = await runSource(source, limits);
    console.log(`${outcome === 'updated' ? '✳' : '·'} ${slug}: ${outcome}`);
  } catch (error) {
    if (error instanceof CrawlPaused) {
      console.log(`· ${slug}: ${error.message}`);
      continue;
    }
    failures += 1;
    console.error(`✗ ${slug}: ${(error as Error).message}`);
  }
}

if (failures > 0) process.exit(1);
