import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test } from '@playwright/test';

const WEB_DIR = path.resolve(__dirname, '../../web');

/** One worker, so the file starts one server. */
test.describe.configure({ mode: 'default' });

let server: ChildProcess | undefined;
let origin: string;

async function setBackend(state: 'up' | 'down') {
  if (!server) throw new Error('the test server is not running');
  server.send(state);
  await once(server, 'message');
}

async function freePort(): Promise<number> {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, 'close');
  return port;
}

/** A second server on the build under test, with a backend that can fail. */
test.beforeAll(async () => {
  const port = await freePort();
  origin = `http://localhost:${port}`;
  server = fork(
    path.join(WEB_DIR, 'node_modules/next/dist/bin/next'),
    ['start', '-p', String(port)],
    {
      cwd: WEB_DIR,
      execArgv: [
        '--import',
        pathToFileURL(path.join(__dirname, 'backendSwitch.ts')).href,
      ],
      // The outage logs errors on purpose; keep them out of the report.
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  );
  await expect
    .poll(
      () =>
        fetch(`${origin}/robots.txt`).then(
          (response) => response.status,
          () => 0,
        ),
      { message: 'next start did not answer; build the web app first' },
    )
    .toBe(200);
});

test.afterAll(async () => {
  if (!server || server.exitCode !== null) return;
  server.kill();
  await once(server, 'exit');
});

for (const via of ['direct load', 'client-side navigation']) {
  test(`Try again recovers a failed ${via}`, async ({ page, context }) => {
    // A filter nobody has used, so the data cache cannot hide the outage.
    const filter = `retry-${crypto.randomUUID()}`;

    if (via === 'direct load') {
      await setBackend('down');
      await page.goto(`${origin}/terms?letter=a&q=${filter}`);
    } else {
      await setBackend('up');
      await page.goto(`${origin}/terms`, { waitUntil: 'networkidle' });
      await setBackend('down');
      await page.getByLabel('Filter entries').fill(filter);
    }

    const main = page.getByRole('main');
    const error = main.getByRole('heading', { name: 'Something went wrong' });
    const tryAgain = main.getByRole('button', { name: 'Try again' });
    await expect(error).toBeVisible();
    await page.waitForLoadState('networkidle');

    const requests: string[] = [];
    page.on('request', (request) => {
      if (request.isNavigationRequest() || 'rsc' in request.headers()) {
        requests.push(request.url());
      }
    });

    // Still down: one request, and the error page stays usable.
    await tryAgain.press('Enter');
    await expect.poll(() => requests.length).toBe(1);
    await expect(tryAgain).toHaveAttribute('aria-disabled', 'false');
    await expect(tryAgain).toBeFocused();
    await expect(error).toBeVisible();

    // Offline: no request, and the browser's error page does not take over.
    await context.setOffline(true);
    await tryAgain.press('Enter');
    await expect(main.getByRole('status')).toContainText('You are offline');
    await context.setOffline(false);

    await setBackend('up');
    await tryAgain.press('Enter');
    await expect(
      main.getByRole('heading', { level: 1, name: 'Terms' }),
    ).toBeVisible();
    await expect(main).toContainText('No published terms yet');
    expect(requests).toHaveLength(2);
  });
}
