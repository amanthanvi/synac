/**
 * Calls Convex functions for the sync tool.
 *
 * The normal route is Convex's HTTP API (`/api/query` and `/api/mutation`) with
 * an `Authorization: Convex <key>` header, so calls reuse an open connection
 * instead of each starting a CLI process. The CLI stays as the route for targets
 * whose URL and key this process cannot obtain, such as a cloud dev deployment
 * reached through a developer's own login.
 *
 * Keys never reach an error message or a log line. See `redact`.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';

export type FunctionKind = 'query' | 'mutation';

/** Makes one attempt at one call. */
export type Transport = (
  kind: FunctionKind,
  fn: string,
  args: unknown,
) => Promise<unknown>;

export type ConvexTarget = { url: string; key: string };

type Env = Record<string, string | undefined>;

/** No usable answer arrived, so the call may or may not have been applied. */
class NoAnswerError extends Error {}

const NO_ANSWER_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
const REFUSED_DELAYS_MS = [2_000, 4_000];
/** Per attempt. A hung connection would otherwise wait for Node's 300 seconds. */
const CALL_TIMEOUT_MS = 30_000;
/** The CLI process that looks up the deployment URL. */
const LOOKUP_TIMEOUT_MS = 60_000;
/** One call through the CLI, which takes a few seconds when it works. */
const CLI_CALL_TIMEOUT_MS = 120_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Removes a key, and the secret half of a `name|secret` key, from text. */
export function redact(text: string, key: string | undefined): string {
  if (!key) return text;
  const secret = key.slice(key.indexOf('|') + 1);
  return [key, key.trim(), secret, secret.trim()]
    .filter((value) => value.length > 0)
    .reduce((result, value) => result.replaceAll(value, '[redacted]'), text);
}

export function httpTransport(
  { url, key }: ConvexTarget,
  timeoutMs = CALL_TIMEOUT_MS,
): Transport {
  return async (kind, fn, args) => {
    let response: Response;
    let body: string;
    try {
      response = await fetch(new URL(`/api/${kind}`, url), {
        method: 'POST',
        headers: {
          Authorization: `Convex ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ path: fn, args, format: 'json' }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      body = await response.text();
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      const detail = cause ? `: ${messageOf(cause)}` : '';
      throw new NoAnswerError(redact(`${messageOf(error)}${detail}`, key));
    }

    let answer: { status?: unknown; value?: unknown; errorMessage?: unknown };
    try {
      answer = JSON.parse(body) as typeof answer;
    } catch {
      answer = {};
    }
    if (answer.status === 'success') return answer.value;
    if (answer.status === 'error')
      throw new Error(redact(String(answer.errorMessage), key));
    const message = redact(`HTTP ${response.status}: ${body}`, key);
    if (
      response.ok ||
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500
    )
      throw new NoAnswerError(message);
    throw new Error(message);
  };
}

function runCli(
  repoRoot: string,
  args: string[],
  key: string | undefined,
  timeoutMs?: number,
): string {
  // Starting the CLI through node instead of `npx` also works on Windows,
  // where `npx` is a .cmd file that spawnSync cannot start.
  const result = spawnSync(
    process.execPath,
    [path.join(repoRoot, 'node_modules/convex/bin/main.js'), ...args],
    {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      timeout: timeoutMs,
    },
  );
  if (result.status === 0) return result.stdout.toString().trim();
  // `error` is set when the process could not start or ran out of time.
  const output = result.stderr?.toString() || result.stdout?.toString();
  const reason = [result.error?.message, output].filter(Boolean).join('\n');
  throw new Error(redact(reason || 'no output', key));
}

function cliTransport(
  repoRoot: string,
  prod: boolean,
  key: string | undefined,
): Transport {
  const call = (fn: string, args: unknown): unknown => {
    const raw = runCli(
      repoRoot,
      ['run', fn, JSON.stringify(args), ...(prod ? ['--prod'] : [])],
      key,
      CLI_CALL_TIMEOUT_MS,
    );
    // The CLI prints nothing when a function returns null.
    if (raw === '') return null;
    try {
      return JSON.parse(raw) as unknown;
    } catch (error) {
      throw new Error(`${fn}: Convex CLI returned non-JSON output`, {
        cause: error,
      });
    }
  };
  return (_kind, fn, args) =>
    new Promise((resolve) => {
      resolve(call(fn, args));
    });
}

/** Same precedence as the CLI: process, then .env.local, then .env. */
function loadEnv(repoRoot: string): Env {
  const env: Env = {};
  for (const file of ['.env', '.env.local']) {
    try {
      Object.assign(
        env,
        parseEnv(readFileSync(path.join(repoRoot, file), 'utf8')),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return Object.assign(env, process.env);
}

/**
 * Reads the address and admin key that `npx convex dev` saved for the local
 * backend, then checks that the backend answering there is the selected one.
 */
export async function localTarget(
  repoRoot: string,
  deployment: string | undefined,
  timeoutMs = CALL_TIMEOUT_MS,
): Promise<ConvexTarget> {
  const name = /^(?:anonymous|local):(.+)$/.exec(deployment ?? '')?.[1];
  if (!name)
    throw new Error('CONVEX_DEPLOYMENT does not name a local deployment');
  const config = JSON.parse(
    readFileSync(
      path.join(repoRoot, '.convex/local/default/config.json'),
      'utf8',
    ),
  ) as {
    adminKey?: string;
    deploymentName?: string;
    ports?: { cloud?: unknown };
  };
  const port = config.ports?.cloud;
  // Anything but a number could point the key at another host.
  if (
    config.deploymentName !== name ||
    !config.adminKey ||
    typeof port !== 'number' ||
    !Number.isInteger(port)
  )
    throw new Error(`no saved local configuration for ${name}`);
  const url = `http://127.0.0.1:${port}`;
  const response = await fetch(`${url}/instance_name`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if ((await response.text()) !== name)
    throw new Error(`the backend at ${url} is not ${name}`);
  return { url, key: config.adminKey };
}

/**
 * Asks the CLI which deployment the key belongs to. The URL cannot be derived
 * from the key, because a deployment may use a custom domain. The status call
 * proves the HTTP API accepts the key before the sync writes anything.
 */
async function deployKeyTarget(
  repoRoot: string,
  prod: boolean,
  key: string,
): Promise<ConvexTarget> {
  const spec = JSON.parse(
    runCli(
      repoRoot,
      ['function-spec', ...(prod ? ['--prod'] : [])],
      key,
      LOOKUP_TIMEOUT_MS,
    ),
  ) as { url?: unknown };
  if (typeof spec.url !== 'string')
    throw new Error('the Convex CLI did not report a deployment URL');
  const target = { url: spec.url, key };
  await callWithRetries(
    httpTransport(target),
    'query',
    'sync:status',
    {},
    // The CLI takes over when this fails, so a refusal needs no second try.
    { noAnswerDelaysMs: REFUSED_DELAYS_MS, refusedDelaysMs: [] },
  );
  return target;
}

export async function connect(options: {
  repoRoot: string;
  prod: boolean;
}): Promise<Transport> {
  const { repoRoot, prod } = options;
  const env = loadEnv(repoRoot);
  const key = env.CONVEX_DEPLOY_KEY || env.CONVEX_DEPLOYMENT_TOKEN;
  try {
    if (key) return httpTransport(await deployKeyTarget(repoRoot, prod, key));
    if (prod) throw new Error('CONVEX_DEPLOY_KEY is not set');
    return httpTransport(await localTarget(repoRoot, env.CONVEX_DEPLOYMENT));
  } catch (error) {
    console.warn(
      `calling Convex through the CLI, one process per call, because the ` +
        `direct connection is not available: ${redact(messageOf(error), key)}`,
    );
    return cliTransport(repoRoot, prod, key);
  }
}

/**
 * Retries a failed call. Every sync call is safe to repeat after a lost
 * response: the server treats a repeated batch as a no-op, `begin` resumes, and
 * `commit` is settled by `reconcile`. The waits between unanswered attempts add
 * up to 30 seconds, because a dropped connection fails at once where a CLI
 * process used to take about a second to start.
 */
export async function callWithRetries(
  transport: Transport,
  kind: FunctionKind,
  fn: string,
  args: unknown,
  options: {
    reconcile?: () => Promise<boolean>;
    noAnswerDelaysMs?: readonly number[];
    refusedDelaysMs?: readonly number[];
    /** No attempt starts after this time. */
    deadline?: number;
  } = {},
): Promise<unknown> {
  const {
    reconcile,
    noAnswerDelaysMs = NO_ANSWER_DELAYS_MS,
    refusedDelaysMs = REFUSED_DELAYS_MS,
    deadline = Infinity,
  } = options;
  for (let attempt = 1; ; attempt += 1) {
    let failure: unknown;
    try {
      return await transport(kind, fn, args);
    } catch (error) {
      failure = error;
    }
    let lastError = messageOf(failure);
    if (reconcile) {
      try {
        if (await reconcile()) return null;
      } catch (error) {
        lastError += `\nreconciliation failed: ${messageOf(error)}`;
      }
    }
    const delays =
      failure instanceof NoAnswerError ? noAnswerDelaysMs : refusedDelaysMs;
    const delay = delays[attempt - 1];
    if (delay === undefined || Date.now() + delay >= deadline)
      throw new Error(
        `convex ${kind} ${fn} failed after ${attempt} attempts:\n${lastError}`,
      );
    await sleep(delay);
  }
}
