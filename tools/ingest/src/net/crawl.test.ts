import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createCrawler,
  isPathAllowed,
  isTransientFetchError,
  parseRobotsTxt,
} from './crawl.js';
import type { SafeFetchOptions, SafeFetchResult } from './safeFetch.js';

function response(url: string, body: string, status = 200): SafeFetchResult {
  return {
    url,
    status,
    contentType: 'text/plain',
    etag: null,
    lastModified: null,
    body: Buffer.from(body),
    sha256: 'a'.repeat(64),
  };
}

const PAGE_OPTIONS = {
  allowedHosts: ['example.gov'],
  allowedContentTypePrefixes: ['text/html'],
  maxRedirects: 3,
  timeoutMs: 1000,
  maxBytes: 1024,
} satisfies Omit<SafeFetchOptions, 'url'>;

afterEach(() => {
  vi.useRealTimers();
});

describe('parseRobotsTxt', () => {
  it('reads the wildcard group and ignores other agents', () => {
    const robots = parseRobotsTxt(
      [
        'User-agent: BadBot',
        'Disallow: /',
        '',
        'User-agent: *',
        '# comment',
        'Disallow: /private',
        'Allow: /private/public',
        'Crawl-delay: 2',
        '',
        'User-agent: OtherBot',
        'Crawl-delay: 60',
      ].join('\n'),
    );

    expect(robots.rules).toEqual([
      { allow: false, path: '/private' },
      { allow: true, path: '/private/public' },
    ]);
    expect(robots.crawlDelayMs).toBe(2000);
  });

  it('treats an empty Disallow as no restriction', () => {
    expect(parseRobotsTxt('User-agent: *\nDisallow:').rules).toEqual([]);
  });
});

describe('isPathAllowed', () => {
  it('lets the longest matching rule win, with allow breaking ties', () => {
    const robots = parseRobotsTxt(
      ['User-agent: *', 'Disallow: /glossary', 'Allow: /glossary/term/'].join(
        '\n',
      ),
    );

    expect(isPathAllowed(robots, '/glossary/term/domain')).toBe(true);
    expect(isPathAllowed(robots, '/glossary?index=A')).toBe(false);
    expect(isPathAllowed(robots, '/about')).toBe(true);
  });

  it('supports wildcard and end-of-path patterns', () => {
    const robots = parseRobotsTxt(
      ['User-agent: *', 'Disallow: /*.pdf$'].join('\n'),
    );

    expect(isPathAllowed(robots, '/docs/report.pdf')).toBe(false);
    expect(isPathAllowed(robots, '/docs/report.pdf.html')).toBe(true);
  });
});

describe('createCrawler', () => {
  it('refuses paths the wildcard group disallows', async () => {
    const fetchImpl = vi.fn((options: SafeFetchOptions) =>
      Promise.resolve(
        options.url.endsWith('/robots.txt')
          ? response(options.url, 'User-agent: *\nDisallow: /glossary')
          : response(options.url, '<html></html>'),
      ),
    );
    const crawler = createCrawler({
      userAgent: 'test',
      fetchImpl,
      minDelayMs: 0,
    });

    await expect(
      crawler.fetch({
        ...PAGE_OPTIONS,
        url: 'https://example.gov/glossary/term/domain',
      }),
    ).rejects.toThrow('Blocked by robots.txt');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('crawls when robots.txt is missing or is an HTML page', async () => {
    for (const robots of [
      response('https://example.gov/robots.txt', 'Not found', 404),
      response('https://example.gov/robots.txt', '<html>Home</html>'),
    ]) {
      const fetchImpl = vi.fn((options: SafeFetchOptions) =>
        Promise.resolve(
          options.url.endsWith('/robots.txt')
            ? robots
            : response(options.url, '<html></html>'),
        ),
      );
      const crawler = createCrawler({
        userAgent: 'test',
        fetchImpl,
        minDelayMs: 0,
      });

      const res = await crawler.fetch({
        ...PAGE_OPTIONS,
        url: 'https://example.gov/glossary',
      });
      expect(res.status).toBe(200);
    }
  });

  it('refuses to crawl a host whose robots.txt cannot be read', async () => {
    for (const robots of [
      () => Promise.reject(new Error('ETIMEDOUT')),
      () =>
        Promise.resolve(
          response('https://example.gov/robots.txt', 'Gateway', 502),
        ),
    ]) {
      const fetchImpl = vi.fn((options: SafeFetchOptions) =>
        options.url.endsWith('/robots.txt')
          ? robots()
          : Promise.resolve(response(options.url, '<html></html>')),
      );
      const crawler = createCrawler({
        userAgent: 'test',
        fetchImpl,
        minDelayMs: 0,
      });

      await expect(
        crawler.fetch({ ...PAGE_OPTIONS, url: 'https://example.gov/glossary' }),
      ).rejects.toThrow('robots.txt unreachable for example.gov');
      // The page itself was never requested.
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it('paces concurrent request starts per host and fetches robots.txt once', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    const starts: number[] = [];
    const fetchImpl = vi.fn((options: SafeFetchOptions) => {
      if (options.url.endsWith('/robots.txt'))
        return Promise.resolve(response(options.url, '', 404));
      starts.push(Date.now());
      return Promise.resolve(response(options.url, '<html></html>'));
    });
    const crawler = createCrawler({
      userAgent: 'test',
      fetchImpl,
      minDelayMs: 250,
    });

    const pending = Promise.all(
      ['a', 'b', 'c'].map((slug) =>
        crawler.fetch({
          ...PAGE_OPTIONS,
          url: `https://example.gov/glossary/term/${slug}`,
        }),
      ),
    );

    await vi.advanceTimersByTimeAsync(600);
    await pending;

    expect(starts).toEqual([0, 250, 500]);
    expect(
      fetchImpl.mock.calls.filter(([o]) => o.url.endsWith('/robots.txt')),
    ).toHaveLength(1);
  });

  it('rechecks the interval if a timer wakes early', async () => {
    vi.useFakeTimers();
    const starts: number[] = [];
    const crawler = createCrawler({
      userAgent: 'test',
      paceRobots: true,
      minDelayMs: 10_000,
      fetchImpl: ({ url }) => {
        starts.push(performance.now());
        return Promise.resolve(response(url, ''));
      },
    });
    const schedule = globalThis.setTimeout;
    const timer = vi.spyOn(globalThis, 'setTimeout');
    timer.mockImplementationOnce((callback, ms) =>
      schedule(callback, Number(ms) - 1),
    );
    try {
      const request = crawler.fetch({
        ...PAGE_OPTIONS,
        url: 'https://example.gov/page',
      });
      await vi.advanceTimersByTimeAsync(10_000);
      await request;
      expect(starts).toEqual([0, 10_000]);
    } finally {
      timer.mockRestore();
    }
  });

  it('honors a Crawl-delay larger than the configured minimum', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    const starts: number[] = [];
    const fetchImpl = vi.fn((options: SafeFetchOptions) => {
      if (options.url.endsWith('/robots.txt')) {
        return Promise.resolve(
          response(options.url, 'User-agent: *\nCrawl-delay: 1'),
        );
      }
      starts.push(Date.now());
      return Promise.resolve(response(options.url, '<html></html>'));
    });
    const crawler = createCrawler({
      userAgent: 'test',
      fetchImpl,
      minDelayMs: 250,
    });

    const pending = Promise.all(
      ['a', 'b'].map((slug) =>
        crawler.fetch({
          ...PAGE_OPTIONS,
          url: `https://example.gov/glossary/term/${slug}`,
        }),
      ),
    );

    await vi.advanceTimersByTimeAsync(1500);
    await pending;

    expect(starts).toEqual([0, 1000]);
  });

  describe('retries', () => {
    const PAGE_URL = 'https://example.gov/glossary/term/a';
    const timeout = () =>
      new DOMException('This operation was aborted', 'AbortError');

    /** Fails the page with each error or status in turn, then answers it. */
    function setup(failures: Array<Error | number>) {
      vi.useFakeTimers();
      vi.setSystemTime(0);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const starts: number[] = [];
      const fetchImpl = vi.fn((options: SafeFetchOptions) => {
        if (options.url.endsWith('/robots.txt'))
          return Promise.resolve(response(options.url, '', 404));
        starts.push(Date.now());
        const failure = failures.shift() ?? 200;
        return typeof failure === 'number'
          ? Promise.resolve(response(options.url, '<html></html>', failure))
          : Promise.reject(failure);
      });
      const crawler = createCrawler({
        userAgent: 'test',
        fetchImpl,
        minDelayMs: 250,
        retryDelaysMs: [1000, 3000],
      });
      const settled = crawler
        .fetch({ ...PAGE_OPTIONS, url: PAGE_URL })
        .then((res) => res.status)
        .catch((error: unknown) => (error as Error).message);
      return { settled, starts };
    }

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('tries a page again after a timeout and a dropped connection', async () => {
      const { settled, starts } = setup([
        timeout(),
        new TypeError('fetch failed'),
      ]);
      await vi.advanceTimersByTimeAsync(5000);

      await expect(settled).resolves.toBe(200);
      expect(starts).toEqual([0, 1000, 4000]);
    });

    it('gives up with the last error once every retry is spent', async () => {
      const { settled, starts } = setup([timeout(), timeout(), timeout()]);
      await vi.advanceTimersByTimeAsync(5000);

      await expect(settled).resolves.toBe('This operation was aborted');
      expect(starts).toHaveLength(3);
    });

    it('tries a page again after a 429 or a 5xx answer', async () => {
      const { settled, starts } = setup([429, 503]);
      await vi.advanceTimersByTimeAsync(5000);

      await expect(settled).resolves.toBe(200);
      expect(starts).toEqual([0, 1000, 4000]);
    });

    it('returns the last error status once every retry is spent', async () => {
      const { settled, starts } = setup([503, 503, 503]);
      await vi.advanceTimersByTimeAsync(5000);

      await expect(settled).resolves.toBe(503);
      expect(starts).toHaveLength(3);
    });

    it('ends the crawl for every worker after ten failed pages in a row', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(0);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      // Nine failures, a good page that resets the count, then ten failures
      // while one more successful response is still in flight.
      const statuses = [...Array.from({ length: 9 }, () => 403), 200];
      let requests = 0;
      const crawler = createCrawler({
        userAgent: 'test',
        minDelayMs: 1000,
        fetchImpl: (options) => {
          if (options.url.endsWith('/robots.txt'))
            return Promise.resolve(response(options.url, '', 404));
          requests += 1;
          // This success arrives after the tenth refusal, before the next slot.
          if (requests === 11)
            return new Promise((resolve) =>
              setTimeout(() => resolve(response(options.url, '', 200)), 10_500),
            );
          return Promise.resolve(
            response(options.url, '', statuses.shift() ?? 403),
          );
        },
      });
      const worker = async () => {
        for (;;) await crawler.fetch({ ...PAGE_OPTIONS, url: PAGE_URL });
      };
      let stoppedAt = Infinity;
      const workers = Promise.allSettled(
        Array.from({ length: 8 }, worker),
      ).then((results) => {
        stoppedAt = Date.now();
        return results;
      });
      await vi.advanceTimersByTimeAsync(60_000);

      for (const result of await workers)
        expect(result).toMatchObject({
          reason: { message: 'example.gov failed 10 pages in a row' },
        });
      expect(requests).toBe(21);
      // The tenth refusal arrives at 20s. At most one turn is already asleep.
      expect(stoppedAt).toBeLessThanOrEqual(21_000);
    });

    it('does not retry a 404', async () => {
      const { settled, starts } = setup([404]);
      await vi.advanceTimersByTimeAsync(5000);

      await expect(settled).resolves.toBe(404);
      expect(starts).toEqual([0]);
    });

    it('waits for a paced turn when the retry delay is shorter than Crawl-delay', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(0);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const starts: Array<[string, number]> = [];
      const fetchImpl = vi.fn((options: SafeFetchOptions) => {
        if (options.url.endsWith('/robots.txt'))
          return Promise.resolve(
            response(options.url, 'User-agent: *\nCrawl-delay: 5'),
          );
        starts.push([options.url.slice(-1), Date.now()]);
        return starts.length === 1
          ? Promise.reject(timeout())
          : Promise.resolve(response(options.url, '<html></html>'));
      });
      const crawler = createCrawler({
        userAgent: 'test',
        fetchImpl,
        minDelayMs: 250,
        retryDelaysMs: [1000],
      });

      const pending = Promise.all(
        ['a', 'b'].map((slug) =>
          crawler.fetch({
            ...PAGE_OPTIONS,
            url: `https://example.gov/glossary/term/${slug}`,
          }),
        ),
      );
      await vi.advanceTimersByTimeAsync(12_000);
      await pending;

      // Page b already holds the turn at 5 s, so the retry of a goes at 10 s.
      expect(starts).toEqual([
        ['a', 0],
        ['b', 5000],
        ['a', 10_000],
      ]);
    });

    it('does not retry a failure that would repeat', async () => {
      const { settled, starts } = setup([
        new Error('Forbidden hostname: localhost'),
      ]);
      await vi.advanceTimersByTimeAsync(5000);

      await expect(settled).resolves.toBe('Forbidden hostname: localhost');
      expect(starts).toEqual([0]);
    });
  });
});

describe('isTransientFetchError', () => {
  it('accepts coded DNS errors and rejects anything else', () => {
    expect(
      isTransientFetchError(
        Object.assign(new Error('queryA'), { code: 'ETIMEOUT' }),
      ),
    ).toBe(true);
    expect(
      isTransientFetchError(
        Object.assign(new Error('queryA'), { code: 'EREFUSED' }),
      ),
    ).toBe(false);
    expect(isTransientFetchError(new TypeError('Invalid URL'))).toBe(false);
    expect(isTransientFetchError('aborted')).toBe(false);
  });
});
