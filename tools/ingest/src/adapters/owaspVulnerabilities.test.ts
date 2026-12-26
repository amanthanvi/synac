import { sourceFileSchema } from '@synac/content-tools';
import { describe, expect, it, vi } from 'vitest';

import type { SafeFetchOptions, SafeFetchResult } from '../net/safeFetch.js';
import {
  parseOwaspVulnerabilityPage,
  runOwaspVulnerabilities,
  vulnerabilitySlugFromUrl,
} from './owaspVulnerabilities.js';

function htmlResponse(
  url: string,
  body: string,
  sha256: string,
): SafeFetchResult {
  return {
    url,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    etag: null,
    lastModified: null,
    body: Buffer.from(body),
    sha256,
  };
}

describe('owasp vulnerability page parsing', () => {
  it('parses the page title and the first overview paragraph', () => {
    const html = [
      '<html><body>',
      '<h1 class="page-title">SQL Injection</h1>',
      '<h2 id="overview">Overview</h2>',
      '<p>A SQL injection attack consists of insertion or &quot;injection&quot; of a SQL query',
      '  via the input data from the client to the application.</p>',
      '<p>A second paragraph that should be ignored.</p>',
      '<h2 id="risk-factors">Risk Factors</h2>',
      '<p>Not part of the overview.</p>',
      '</body></html>',
    ].join('\n');

    const parsed = parseOwaspVulnerabilityPage(html);
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe('SQL Injection');
    expect(parsed!.overviewMd).toBe(
      'A SQL injection attack consists of insertion or "injection" of a SQL query via the input data from the client to the application.',
    );
  });

  it('returns null when the title or overview section is missing', () => {
    expect(
      parseOwaspVulnerabilityPage(
        '<h2 id="overview">Overview</h2><p>orphan overview</p>',
      ),
    ).toBeNull();
    expect(
      parseOwaspVulnerabilityPage('<h1 class="page-title">No Overview</h1>'),
    ).toBeNull();
  });
});

describe('owasp page url natural ids', () => {
  it('derives a stable slug from the vulnerability path segment', () => {
    expect(
      vulnerabilitySlugFromUrl(
        'https://community.owasp.org/vulnerabilities/SQL_Injection',
      ),
    ).toBe('sql-injection');
  });
});

describe('owasp vulnerability ingest freshness', () => {
  it('re-fetches vulnerability pages when the index document is unchanged', async () => {
    const source = sourceFileSchema.parse({
      slug: 'owasp-vulnerabilities',
      name: 'OWASP Community Vulnerabilities',
      baseUrl: 'https://community.owasp.org/vulnerabilities/',
      license: {
        type: 'CC_BY_SA_4_0',
        contentMode: 'QUOTED',
        allowedUse: 'Reproduce and adapt with attribution.',
        attributionRequirements: 'OWASP Foundation',
      },
      accessMethod: 'HTML',
      trustTier: 'TIER2',
      enabled: true,
      lastVerifiedAt: '2026-07-01',
    });
    const indexUrl = 'https://community.owasp.org/vulnerabilities/';
    const pageUrl = 'https://community.owasp.org/vulnerabilities/SQL_Injection';
    const indexHtml =
      '<a href="/vulnerabilities/SQL_Injection">SQL Injection</a>';
    const pageHtml = (overview: string) =>
      `<h1 class="page-title">SQL Injection</h1><h2 id="overview">Overview</h2><p>${overview}</p>`;

    const fetchFor = (overview: string, sha: string) =>
      vi.fn((options: SafeFetchOptions) =>
        Promise.resolve(
          options.url === indexUrl
            ? htmlResponse(indexUrl, indexHtml, 'a'.repeat(64))
            : htmlResponse(pageUrl, pageHtml(overview), sha),
        ),
      );

    const firstFetch = fetchFor('First overview.', 'b'.repeat(64));
    const previous = await runOwaspVulnerabilities({
      source,
      previous: null,
      maxItems: 1,
      now: new Date('2026-07-01T00:00:00Z'),
      fetch: firstFetch,
    });

    const secondFetch = fetchFor('Corrected overview.', 'c'.repeat(64));
    const current = await runOwaspVulnerabilities({
      source,
      previous,
      maxItems: 1,
      now: new Date('2026-07-02T00:00:00Z'),
      fetch: secondFetch,
    });

    expect(current.entries[0]?.senses[0]?.definitionMd).toBe(
      'Corrected overview.',
    );
    expect(firstFetch).toHaveBeenCalledTimes(2);
    expect(secondFetch).toHaveBeenCalledTimes(2);
  });
});

describe('owasp vulnerability conditional requests', () => {
  it('replays recorded validators and reuses the previous entry on a 304', async () => {
    const source = sourceFileSchema.parse({
      slug: 'owasp-vulnerabilities',
      name: 'OWASP Community Vulnerabilities',
      baseUrl: 'https://community.owasp.org/vulnerabilities/',
      license: {
        type: 'CC_BY_SA_4_0',
        contentMode: 'QUOTED',
        allowedUse: 'Reproduce and adapt with attribution.',
        attributionRequirements: 'OWASP Foundation',
      },
      accessMethod: 'HTML',
      trustTier: 'TIER2',
      enabled: true,
      lastVerifiedAt: '2026-07-01',
    });
    const indexUrl = 'https://community.owasp.org/vulnerabilities/';
    const pageUrl = 'https://community.owasp.org/vulnerabilities/SQL_Injection';
    const indexHtml =
      '<a href="/vulnerabilities/SQL_Injection">SQL Injection</a>';
    const pageHtml =
      '<h1 class="page-title">SQL Injection</h1><h2 id="overview">Overview</h2><p>First overview.</p>';

    const firstFetch = vi.fn((options: SafeFetchOptions) =>
      Promise.resolve(
        options.url === indexUrl
          ? htmlResponse(indexUrl, indexHtml, 'a'.repeat(64))
          : {
              ...htmlResponse(pageUrl, pageHtml, 'b'.repeat(64)),
              etag: 'W/"v1"',
              lastModified: 'Tue, 01 Jul 2026 00:00:00 GMT',
            },
      ),
    );
    const previous = await runOwaspVulnerabilities({
      source,
      previous: null,
      maxItems: 1,
      now: new Date('2026-07-01T00:00:00Z'),
      fetch: firstFetch,
    });
    expect(previous.documents[1]).toMatchObject({
      etag: 'W/"v1"',
      lastModified: 'Tue, 01 Jul 2026 00:00:00 GMT',
    });

    const secondFetch = vi.fn((options: SafeFetchOptions) =>
      Promise.resolve(
        options.url === indexUrl
          ? htmlResponse(indexUrl, indexHtml, 'a'.repeat(64))
          : {
              ...htmlResponse(pageUrl, '', 'd'.repeat(64)),
              status: 304,
              etag: 'W/"v1"',
            },
      ),
    );
    const current = await runOwaspVulnerabilities({
      source,
      previous,
      maxItems: 1,
      now: new Date('2026-07-02T00:00:00Z'),
      fetch: secondFetch,
    });

    const pageRequest = secondFetch.mock.calls
      .map(([options]) => options)
      .find((options) => options.url === pageUrl);
    expect(pageRequest?.headers).toMatchObject({
      'if-none-match': 'W/"v1"',
      'if-modified-since': 'Tue, 01 Jul 2026 00:00:00 GMT',
    });
    expect(
      secondFetch.mock.calls.map(
        ([options]) => options.headers?.['if-none-match'],
      ),
    ).toContain(undefined);
    expect(current.entries).toEqual(previous.entries);
    expect(current.documents).toEqual(previous.documents);
  });
});

describe('owasp entries survive a bad crawl', () => {
  const source = sourceFileSchema.parse({
    slug: 'owasp-vulnerabilities',
    name: 'OWASP Community Vulnerabilities',
    baseUrl: 'https://community.owasp.org/vulnerabilities/',
    license: {
      type: 'CC_BY_SA_4_0',
      contentMode: 'QUOTED',
      allowedUse: 'Reproduce and adapt with attribution.',
      attributionRequirements: 'OWASP Foundation',
    },
    accessMethod: 'HTML',
    trustTier: 'TIER2',
    enabled: true,
    lastVerifiedAt: '2026-07-01',
  });
  const indexUrl = 'https://community.owasp.org/vulnerabilities/';
  const pageUrl = `${indexUrl}SQL_Injection`;
  const pageHtml =
    '<h1 class="page-title">SQL Injection</h1><h2 id="overview">Overview</h2><p>First overview.</p>';

  const run = (
    previous: Parameters<typeof runOwaspVulnerabilities>[0]['previous'],
    page: { status: number; body: string },
    indexHtml = '<a href="/vulnerabilities/SQL_Injection">a</a><a href="/vulnerabilities/Other">b</a>',
    other = page,
  ) =>
    runOwaspVulnerabilities({
      source,
      previous,
      maxItems: 10,
      now: new Date('2026-07-02T00:00:00Z'),
      fetch: ({ url }) => {
        if (url === indexUrl)
          return Promise.resolve(
            htmlResponse(indexUrl, indexHtml, 'a'.repeat(64)),
          );
        const { status, body } = url === pageUrl ? page : other;
        return Promise.resolve({
          ...htmlResponse(url, body, 'b'.repeat(64)),
          status,
        });
      },
    });
  const good = { status: 200, body: pageHtml };
  const otherGood = {
    status: 200,
    body: pageHtml.replaceAll('SQL Injection', 'Other'),
  };
  const firstRun = () => run(null, good, undefined, otherGood);

  it('rejects a 304 without a saved page to reuse', async () => {
    await expect(run(null, { status: 304, body: '' })).rejects.toThrow(
      /no page could be read/,
    );
  });

  it.each([
    ['answers 503', { status: 503, body: 'Unavailable' }],
    ['answers 404 but is still listed', { status: 404, body: 'Not found' }],
    ['no longer parses', { status: 200, body: '<p>Moved</p>' }],
  ])('keeps the previous entry when its page %s', async (_name, page) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const previous = await firstRun();
      expect(await run(previous, page, undefined, otherGood)).toBe(previous);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(pageUrl));

      // Every page failing is an outage, not a finished import.
      await expect(run(previous, page)).rejects.toThrow(
        /no page could be read/,
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('finds the previous entry after the page address changed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const previous = await firstRun();
      const moved = {
        ...previous,
        documents: previous.documents.map((doc) =>
          doc.url === pageUrl
            ? {
                ...doc,
                url: 'https://owasp.org/www-community/vulnerabilities/SQL_Injection',
              }
            : doc,
        ),
      };
      const current = await run(
        moved,
        { status: 503, body: 'Unavailable' },
        undefined,
        otherGood,
      );
      expect(current.entries).toEqual(previous.entries);
    } finally {
      warn.mockRestore();
    }
  });

  it('checks a page the index stopped listing, and drops it only on 404 or 410', async () => {
    const other =
      '<a href="/vulnerabilities/SQL_Injection">a</a><a href="/vulnerabilities/Other">b</a>';
    const pages = (gone: number) => (options: SafeFetchOptions) => {
      if (options.url === indexUrl)
        return Promise.resolve(
          htmlResponse(
            indexUrl,
            '<a href="/vulnerabilities/Other">b</a>',
            'a'.repeat(64),
          ),
        );
      const isOther = options.url.endsWith('/Other');
      return Promise.resolve({
        ...htmlResponse(
          options.url,
          isOther ? pageHtml.replaceAll('SQL Injection', 'Other') : pageHtml,
          'b'.repeat(64),
        ),
        status: isOther ? 200 : gone,
      });
    };
    const previous = await runOwaspVulnerabilities({
      source,
      previous: null,
      maxItems: 10,
      now: new Date('2026-07-01T00:00:00Z'),
      fetch: (options) =>
        options.url === indexUrl
          ? Promise.resolve(htmlResponse(indexUrl, other, 'a'.repeat(64)))
          : pages(200)(options),
    });
    const slugsAfter = async (status: number) =>
      (
        await runOwaspVulnerabilities({
          source,
          previous,
          maxItems: 10,
          now: new Date('2026-07-02T00:00:00Z'),
          fetch: pages(status),
        })
      ).entries.map((entry) => entry.slug);

    expect(await slugsAfter(200)).toEqual(['other', 'sql-injection']);
    expect(await slugsAfter(404)).toEqual(['other']);
    expect(await slugsAfter(410)).toEqual(['other']);
  });

  it('checks an unlisted page at the current address after the site moved', async () => {
    const previous = await firstRun();
    const moved = {
      ...previous,
      documents: previous.documents.map((doc) => ({
        ...doc,
        url: doc.url.replace(
          'https://community.owasp.org/',
          'https://owasp.org/www-community/',
        ),
      })),
    };
    const requested: string[] = [];
    const current = await runOwaspVulnerabilities({
      source,
      previous: moved,
      maxItems: 10,
      now: new Date('2026-07-02T00:00:00Z'),
      fetch: (options) => {
        requested.push(options.url);
        if (options.url === indexUrl)
          return Promise.resolve(
            htmlResponse(
              indexUrl,
              '<a href="/vulnerabilities/Other">b</a>',
              'a'.repeat(64),
            ),
          );
        const body = options.url === pageUrl ? pageHtml : '<p>No overview</p>';
        return Promise.resolve(htmlResponse(options.url, body, 'b'.repeat(64)));
      },
    });

    expect(requested).toEqual([indexUrl, `${indexUrl}Other`, pageUrl]);
    expect(current.entries).toEqual(previous.entries);
  });

  it('fails when the index lists no vulnerability pages', async () => {
    await expect(
      run(
        null,
        { status: 200, body: pageHtml },
        '<a href="/elsewhere/SQL_Injection">SQL Injection</a>',
      ),
    ).rejects.toThrow(/lists no vulnerability pages/);
  });
});
