import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';

import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  callWithRetries,
  connect,
  httpTransport,
  localTarget,
  redact,
} from './convex-client.js';

const SECRET = 'not-a-real-key';
const KEY = `prod:example-animal-123|${SECRET}`;
const FAST = {
  noAnswerDelaysMs: [1, 1, 1, 1, 1],
  refusedDelaysMs: [1, 1],
};

type SeenRequest = {
  url: string | undefined;
  authorization: string | undefined;
  body: unknown;
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function serve(
  handler: (
    attempt: number,
    response: ServerResponse,
    request: IncomingMessage,
  ) => void,
) {
  const requests: SeenRequest[] = [];
  let connections = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString();
      requests.push({
        url: request.url,
        authorization: request.headers.authorization,
        body: text === '' ? undefined : (JSON.parse(text) as unknown),
      });
      handler(requests.length, response, request);
    });
  });
  server.on('connection', () => {
    connections += 1;
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    connections: () => connections,
  };
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

const success = (value: unknown) => ({ status: 'success', value });

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return inspect(error, { depth: 10 });
  }
  throw new Error('expected the call to fail');
}

describe('httpTransport', () => {
  test('sends the documented request and reuses its connection', async () => {
    const server = await serve((attempt, response) => {
      reply(response, 200, success(attempt));
    });
    const transport = httpTransport({ url: server.url, key: KEY });
    for (let call = 1; call <= 20; call += 1)
      expect(await transport('mutation', 'sync:begin', { call })).toBe(call);
    expect(await transport('query', 'sync:status', {})).toBe(21);

    expect(server.requests[0]).toEqual({
      url: '/api/mutation',
      authorization: `Convex ${KEY}`,
      body: { path: 'sync:begin', args: { call: 1 }, format: 'json' },
    });
    expect(server.requests[20]?.url).toBe('/api/query');
    // fetch may open a second socket before the first one is free again.
    expect(server.connections()).toBeLessThanOrEqual(2);
  });

  test('reports a function error that arrives with any HTTP status', async () => {
    for (const status of [200, 560]) {
      const server = await serve((_attempt, response) => {
        reply(response, status, {
          status: 'error',
          errorMessage: 'batch payload hash mismatch',
        });
      });
      const transport = httpTransport({ url: server.url, key: KEY });
      await expect(transport('mutation', 'sync:begin', {})).rejects.toThrow(
        'batch payload hash mismatch',
      );
    }
  });
});

describe('callWithRetries', () => {
  test('repeats a call whose response was lost after it was applied', async () => {
    const applied: unknown[] = [];
    const server = await serve((attempt, response, request) => {
      if (attempt === 1) {
        applied.push(server.requests[0]?.body);
        request.socket.destroy();
        return;
      }
      reply(response, 200, success({ applied: false }));
    });
    expect(
      await callWithRetries(
        httpTransport({ url: server.url, key: KEY }),
        'mutation',
        'sync:upsertEntries',
        { ordinal: 7 },
        FAST,
      ),
    ).toEqual({ applied: false });
    expect(applied).toHaveLength(1);
    expect(server.requests[1]).toEqual(server.requests[0]);
  });

  test('repeats a call that is accepted but never fully answered', async () => {
    const server = await serve((attempt, response) => {
      if (attempt === 2) {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.write('{"status":');
      } else if (attempt === 3) {
        reply(response, 200, success({ applied: false }));
      }
    });
    expect(
      await callWithRetries(
        httpTransport({ url: server.url, key: KEY }, 100),
        'mutation',
        'sync:upsertEntries',
        {},
        FAST,
      ),
    ).toEqual({ applied: false });
    expect(server.requests).toHaveLength(3);
  });

  test('keeps trying through five unanswered attempts', async () => {
    const server = await serve((attempt, response, request) => {
      if (attempt === 6) reply(response, 200, success('ok'));
      else if (attempt % 2 === 0) reply(response, 503, { code: 'Overloaded' });
      else request.socket.destroy();
    });
    expect(
      await callWithRetries(
        httpTransport({ url: server.url, key: KEY }),
        'query',
        'sync:status',
        {},
        FAST,
      ),
    ).toBe('ok');
    expect(server.requests).toHaveLength(6);
  });

  test('starts no attempt after the deadline', async () => {
    const transport = vi.fn(() => Promise.reject(new Error('refused')));
    await expect(
      callWithRetries(
        transport,
        'query',
        'sync:status',
        {},
        {
          refusedDelaysMs: [0, 60_000],
          deadline: Date.now() + 1_000,
        },
      ),
    ).rejects.toThrow(/failed after 2 attempts/);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  test('gives up on a refused call after three attempts', async () => {
    const server = await serve((_attempt, response) => {
      reply(response, 401, { code: 'BadAdminKey', message: 'invalid key' });
    });
    const message = await failure(
      callWithRetries(
        httpTransport({ url: server.url, key: KEY }),
        'mutation',
        'sync:begin',
        {},
        FAST,
      ),
    );
    expect(message).toMatch(/sync:begin failed after 3 attempts/);
    expect(message).toMatch(/HTTP 401.*BadAdminKey/);
    expect(server.requests).toHaveLength(3);
  });

  test('accepts a commit that reconciliation finds already applied', async () => {
    const server = await serve((_attempt, _response, request) => {
      request.socket.destroy();
    });
    expect(
      await callWithRetries(
        httpTransport({ url: server.url, key: KEY }),
        'mutation',
        'sync:commit',
        {},
        { ...FAST, reconcile: () => Promise.resolve(true) },
      ),
    ).toBeNull();
    expect(server.requests).toHaveLength(1);
  });
});

describe('key handling', () => {
  test('keeps the key out of every kind of failure', async () => {
    const echo = await serve((attempt, response, request) => {
      const header = request.headers.authorization;
      if (attempt === 1)
        reply(response, 200, { status: 'error', errorMessage: header });
      else if (attempt === 2) reply(response, 403, { header });
      else reply(response, 500, { header });
    });
    const transport = httpTransport({ url: echo.url, key: KEY });
    const messages = [
      await failure(transport('query', 'sync:status', {})),
      await failure(transport('query', 'sync:status', {})),
      await failure(transport('query', 'sync:status', {})),
      // Nothing listens on port 1.
      await failure(
        httpTransport({ url: 'http://127.0.0.1:1', key: KEY })(
          'query',
          'sync:status',
          {},
        ),
      ),
      // fetch quotes a header value it rejects.
      await failure(
        httpTransport({ url: echo.url, key: `${KEY}\u0000` })(
          'query',
          'sync:status',
          {},
        ),
      ),
    ];
    expect(echo.requests).toHaveLength(3);
    for (const message of messages) expect(message).not.toContain(SECRET);
  });

  test('redacts the whole key and its secret half', () => {
    expect(redact(`a ${KEY} b ${SECRET} c`, KEY)).toBe(
      'a [redacted] b [redacted] c',
    );
    expect(redact('no key was set', undefined)).toBe('no key was set');
  });
});

describe('localTarget', () => {
  function repoWith(config: unknown): string {
    const root = mkdtempSync(path.join(tmpdir(), 'synac-sync-'));
    cleanups.push(() => {
      rmSync(root, { recursive: true });
    });
    const dir = path.join(root, '.convex/local/default');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
    return root;
  }

  test('uses the saved configuration of the selected deployment', async () => {
    const server = await serve((_attempt, response) => {
      response.end('anonymous-agent');
    });
    const root = repoWith({
      adminKey: KEY,
      deploymentName: 'anonymous-agent',
      ports: { cloud: server.port },
    });
    expect(await localTarget(root, 'anonymous:anonymous-agent')).toEqual({
      url: server.url,
      key: KEY,
    });
  });

  test('gives up on a backend that never answers', async () => {
    const server = await serve(() => undefined);
    const root = repoWith({
      adminKey: KEY,
      deploymentName: 'anonymous-agent',
      ports: { cloud: server.port },
    });
    await expect(
      localTarget(root, 'anonymous:anonymous-agent', 100),
    ).rejects.toThrow(/timeout/);
  });

  test('sends the key nowhere when the saved port is not a number', async () => {
    const server = await serve((_attempt, response) => {
      response.end('anonymous-agent');
    });
    for (const cloud of [undefined, `1@127.0.0.1:${server.port}`]) {
      const root = repoWith({
        adminKey: KEY,
        deploymentName: 'anonymous-agent',
        ports: { cloud },
      });
      await expect(
        localTarget(root, 'anonymous:anonymous-agent'),
      ).rejects.toThrow(/no saved local configuration/);
    }
    expect(server.requests).toEqual([]);
  });

  test('refuses a deployment it cannot identify', async () => {
    const server = await serve((_attempt, response) => {
      response.end('anonymous-other');
    });
    const root = repoWith({
      adminKey: KEY,
      deploymentName: 'anonymous-agent',
      ports: { cloud: server.port },
    });
    await expect(localTarget(root, 'dev:example-animal-123')).rejects.toThrow(
      /does not name a local deployment/,
    );
    await expect(localTarget(root, undefined)).rejects.toThrow(
      /does not name a local deployment/,
    );
    await expect(localTarget(root, 'local:local-team')).rejects.toThrow(
      /no saved local configuration for local-team/,
    );
    await expect(
      localTarget(root, 'anonymous:anonymous-agent'),
    ).rejects.toThrow(/is not anonymous-agent/);
  });
});

describe('connect', () => {
  /** A repository whose Convex CLI records its arguments and answers. */
  function repoWithCli(url: string) {
    const root = mkdtempSync(path.join(tmpdir(), 'synac-sync-'));
    cleanups.push(() => {
      rmSync(root, { recursive: true });
    });
    const bin = path.join(root, 'node_modules/convex/bin');
    const log = path.join(root, 'calls.log');
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      path.join(bin, 'main.js'),
      `const args = process.argv.slice(2);
      require('node:fs').appendFileSync(${JSON.stringify(log)}, args.join(' ') + '\\n');
      console.log(JSON.stringify(args[0] === 'function-spec' ? { url: ${JSON.stringify(url)} } : 'from the CLI'));`,
    );
    return {
      root,
      cliCalls: () =>
        existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [],
    };
  }

  test('checks a deploy key over HTTP, then stays on HTTP', async () => {
    const server = await serve((_attempt, response) => {
      reply(response, 200, success('from HTTP'));
    });
    const { root, cliCalls } = repoWithCli(server.url);
    vi.stubEnv('CONVEX_DEPLOY_KEY', KEY);
    const transport = await connect({ repoRoot: root, prod: true });
    expect(server.requests).toMatchObject([
      { url: '/api/query', body: { path: 'sync:status' } },
    ]);
    expect(await transport('mutation', 'sync:begin', {})).toBe('from HTTP');
    expect(cliCalls()).toEqual(['function-spec --prod']);
  });

  test('uses the CLI when the HTTP API refuses the key', async () => {
    const server = await serve((_attempt, response) => {
      reply(response, 403, { message: `refused ${KEY}` });
    });
    const { root, cliCalls } = repoWithCli(server.url);
    vi.stubEnv('CONVEX_DEPLOY_KEY', KEY);
    const warn = vi.spyOn(console, 'warn').mockReturnValue();
    const transport = await connect({ repoRoot: root, prod: true });
    expect(await transport('mutation', 'sync:begin', {})).toBe('from the CLI');
    expect(cliCalls()).toEqual([
      'function-spec --prod',
      'run sync:begin {} --prod',
    ]);
    expect(server.requests.map(({ url }) => url)).toEqual(['/api/query']);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/HTTP 403/);
    expect(String(warn.mock.calls[0]?.[0])).not.toContain(SECRET);
  });
});
