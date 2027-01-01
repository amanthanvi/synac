import { afterEach, describe, expect, it, vi } from 'vitest';

const dnsMocks = vi.hoisted(() => ({
  cancel: vi.fn(),
  resolve4: vi.fn<() => Promise<string[]>>(),
  resolve6: vi.fn<() => Promise<string[]>>(),
}));

vi.mock('node:dns/promises', () => ({
  Resolver: class {
    cancel = dnsMocks.cancel;
    resolve4 = dnsMocks.resolve4;
    resolve6 = dnsMocks.resolve6;
  },
}));

import { createCrawler } from './crawl.js';
import { safeFetch } from './safeFetch.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('paces redirects and honors a longer delay after the last robots request', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  dnsMocks.resolve4.mockResolvedValue(['93.184.216.34']);
  dnsMocks.resolve6.mockResolvedValue([]);
  const starts: number[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    starts.push(Date.now());
    if (url.endsWith('/robots.txt') || url.endsWith('/page'))
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: '/target' },
        }),
      );
    return Promise.resolve(new Response('User-agent: *\nCrawl-delay: 15'));
  });
  const crawler = createCrawler({
    userAgent: 'test',
    minDelayMs: 10_000,
    paceRobots: true,
  });
  const request = crawler.fetch({
    url: 'https://example.com/page',
    allowedHosts: ['example.com'],
    allowedContentTypePrefixes: ['text/plain'],
    maxRedirects: 1,
    timeoutMs: 1000,
    maxBytes: 1024,
  });
  await vi.advanceTimersByTimeAsync(41_000);
  await request;
  expect(starts).toEqual([0, 10_000, 25_000, 40_000]);
});

describe('safeFetch response timeout', () => {
  it('times out while hostname resolution is stalled', async () => {
    vi.useFakeTimers();
    const rejectLookups: Array<(error: Error) => void> = [];
    dnsMocks.resolve4.mockImplementationOnce(
      () => new Promise((_, reject) => rejectLookups.push(reject)),
    );
    dnsMocks.resolve6.mockImplementationOnce(
      () => new Promise((_, reject) => rejectLookups.push(reject)),
    );
    dnsMocks.cancel.mockImplementationOnce(() => {
      const error = Object.assign(new Error('DNS query cancelled'), {
        code: 'ECANCELLED',
      });
      for (const reject of rejectLookups) reject(error);
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const request = safeFetch({
      url: 'https://example.com/stalled-dns',
      allowedHosts: ['example.com'],
      allowedContentTypePrefixes: ['text/plain'],
      maxRedirects: 0,
      timeoutMs: 100,
      maxBytes: 1024,
    });
    const rejection = expect(request).rejects.toMatchObject({
      name: 'AbortError',
    });

    await vi.advanceTimersByTimeAsync(100);

    await rejection;
    expect(dnsMocks.cancel).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([0, 10_000])(
    'aborts a stalled body after a %i ms pacing wait',
    async (wait) => {
      vi.useFakeTimers();
      dnsMocks.resolve4.mockResolvedValueOnce(['93.184.216.34']);
      dnsMocks.resolve6.mockResolvedValueOnce([]);

      let bodyController:
        ReadableStreamDefaultController<Uint8Array> | undefined;
      let requestSignal: AbortSignal | undefined;
      const fetchMock = vi.fn(
        (_url: string | URL | Request, init?: RequestInit) => {
          requestSignal = init?.signal ?? undefined;
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              bodyController = controller;
              requestSignal?.addEventListener('abort', () => {
                controller.error(
                  requestSignal?.reason ??
                    new DOMException('Aborted', 'AbortError'),
                );
              });
            },
          });

          return Promise.resolve(
            new Response(body, {
              status: 200,
              headers: { 'content-type': 'text/plain' },
            }),
          );
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      const request = safeFetch(
        {
          url: 'https://example.com/stalled',
          allowedHosts: ['example.com'],
          allowedContentTypePrefixes: ['text/plain'],
          maxRedirects: 0,
          timeoutMs: 100,
          maxBytes: 1024,
        },
        wait
          ? () => new Promise((resolve) => setTimeout(resolve, wait))
          : undefined,
      );

      await vi.advanceTimersByTimeAsync(wait);
      expect(fetchMock).toHaveBeenCalledOnce();

      try {
        const rejection = expect(request).rejects.toMatchObject({
          name: 'AbortError',
        });
        await vi.advanceTimersByTimeAsync(100);
        expect(requestSignal?.aborted).toBe(true);
        await rejection;
      } finally {
        if (!requestSignal?.aborted)
          bodyController?.error(new Error('test cleanup'));
        await request.catch(() => undefined);
      }
    },
  );
});

describe('safeFetch content type', () => {
  const fetchPage = (status: number) => {
    dnsMocks.resolve4.mockResolvedValueOnce(['93.184.216.34']);
    dnsMocks.resolve6.mockResolvedValueOnce([]);
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response('Busy', {
            status,
            headers: { 'content-type': 'text/plain' },
          }),
        ),
      ),
    );
    return safeFetch({
      url: 'https://example.com/page',
      allowedHosts: ['example.com'],
      allowedContentTypePrefixes: ['text/html'],
      maxRedirects: 0,
      timeoutMs: 1000,
      maxBytes: 1024,
    });
  };

  it('returns an error status whatever its type, so the caller can act on it', async () => {
    await expect(fetchPage(503)).resolves.toMatchObject({ status: 503 });
  });

  it('rejects a good response of the wrong type', async () => {
    await expect(fetchPage(200)).rejects.toThrow('Disallowed content-type');
  });
});
