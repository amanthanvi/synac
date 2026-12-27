import {
  safeFetch,
  type FetchImpl,
  type SafeFetchOptions,
  type SafeFetchResult,
} from './safeFetch.js';

const DEFAULT_MIN_DELAY_MS = 250;
const ROBOTS_TIMEOUT_MS = 10_000;
const ROBOTS_MAX_BYTES = 512 * 1024;
/** Waits before the second and third try of a page that failed for now. */
const DEFAULT_RETRY_DELAYS_MS = [2_000, 10_000];
/** This many failed pages in a row means the host is down or refusing us. */
const MAX_FAILURES_IN_A_ROW = 10;

export type RobotsRules = {
  rules: Array<{ allow: boolean; path: string }>;
  crawlDelayMs: number | null;
};

const NO_RULES: RobotsRules = { rules: [], crawlDelayMs: null };

/**
 * Parses the `User-agent: *` groups of a robots.txt body. Groups aimed at other
 * agents are ignored, because this crawler only ever identifies as itself and
 * falls back to the wildcard group.
 */
export function parseRobotsTxt(body: string): RobotsRules {
  const rules: RobotsRules['rules'] = [];
  let crawlDelayMs: number | null = null;
  let wildcardGroup = false;
  let inRules = false;

  for (const rawLine of body.split(/\r?\n/)) {
    const line = (rawLine.split('#')[0] ?? '').trim();
    const separator = line.indexOf(':');
    if (separator < 0) continue;

    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (field === 'user-agent') {
      // Consecutive user-agent lines share one group; a rule line closes it.
      if (inRules) {
        wildcardGroup = false;
        inRules = false;
      }
      if (value === '*') wildcardGroup = true;
      continue;
    }

    if (field !== 'allow' && field !== 'disallow' && field !== 'crawl-delay')
      continue;
    inRules = true;
    if (!wildcardGroup) continue;

    if (field === 'crawl-delay') {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds > 0)
        crawlDelayMs = Math.round(seconds * 1000);
      continue;
    }

    // An empty Disallow means "nothing is disallowed", so it adds no rule.
    if (!value) continue;
    rules.push({ allow: field === 'allow', path: value });
  }

  return { rules, crawlDelayMs };
}

function toMatcher(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const escaped = body
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${escaped}${anchored ? '$' : ''}`);
}

/** Longest matching rule wins; an allow rule wins a tie; no match means allowed. */
export function isPathAllowed(robots: RobotsRules, path: string): boolean {
  let best: { allow: boolean; length: number } | null = null;

  for (const rule of robots.rules) {
    if (!toMatcher(rule.path).test(path)) continue;
    const length = rule.path.length;
    if (
      !best ||
      length > best.length ||
      (length === best.length && rule.allow)
    ) {
      best = { allow: rule.allow, length };
    }
  }

  return best ? best.allow : true;
}

const TRANSIENT_CODES = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ESERVFAIL',
  'ETIMEOUT',
  'ETIMEDOUT',
]);

/**
 * True for a timeout or a dropped connection, which another try can fix. A
 * blocked host, a wrong content type, or an oversized body fails the same way
 * every time, so those are never retried.
 */
export function isTransientFetchError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return true;
  // Node's fetch reports network failures as these two TypeErrors.
  if (error instanceof TypeError)
    return error.message === 'fetch failed' || error.message === 'terminated';
  return (
    'code' in error &&
    typeof error.code === 'string' &&
    TRANSIENT_CODES.has(error.code)
  );
}

/** Rate limiting and server trouble, which another try can also fix. */
const TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504]);

/** An error status, except the two that mean the page itself is gone. */
function isRefusal(status: number): boolean {
  return status >= 400 && status !== 404 && status !== 410;
}

export type Crawler = {
  fetch(options: SafeFetchOptions): Promise<SafeFetchResult>;
};

/**
 * Wraps a fetch implementation with per-host robots.txt rules and a per-host
 * minimum delay between request starts. Concurrency is untouched: callers still
 * run in parallel, they just take paced turns at the starting line.
 *
 * A page that times out, loses its connection, or answers with a temporary error
 * status is tried again, so one bad response does not discard a crawl of
 * thousands of pages. Retries take a paced turn like any other request. When the
 * last try still answers with an error status, the caller gets that response.
 *
 * After too many failed pages in a row the crawl ends, instead of sending every
 * remaining request to a host that keeps refusing.
 */
export function createCrawler(input: {
  userAgent: string;
  fetchImpl?: FetchImpl;
  minDelayMs?: number;
  /** Count the robots request as the first paced request for this host. */
  paceRobots?: boolean;
  /** One entry per retry; an empty list turns retries off. */
  retryDelaysMs?: number[];
}): Crawler {
  const fetchImpl = input.fetchImpl ?? safeFetch;
  const minDelayMs = input.minDelayMs ?? DEFAULT_MIN_DELAY_MS;
  const retryDelaysMs = input.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const robotsByHost = new Map<string, Promise<RobotsRules>>();
  const lastStartByHost = new Map<string, number>();
  const turns = new Map<string, Promise<void>>();
  const failuresByHost = new Map<string, number>();

  // Queue starts (not whole responses). Use the actual previous start so
  // late timers cannot bunch requests and a newly learned delay applies
  // immediately after the final robots.txt hop.
  const pacedFetch = (options: SafeFetchOptions, delayMs: number) => {
    const beforeRequest = async (hostname: string) => {
      const previous = turns.get(hostname) ?? Promise.resolve();
      const turn = previous.then(async () => {
        assertNotRefusing(hostname);
        const last = lastStartByHost.get(hostname);
        // Wall clocks can jump and timers can wake early. Check elapsed
        // time on a monotonic clock before releasing each request.
        if (last !== undefined) {
          // Node otherwise truncates an oversized timer to a single millisecond.
          if (delayMs > 2_147_483_647)
            throw new Error('Crawl delay exceeds the supported timer range');
          const deadline = last + delayMs;
          for (;;) {
            const remaining = deadline - performance.now();
            if (remaining <= 0) break;
            await new Promise((resolve) =>
              setTimeout(resolve, Math.ceil(remaining)),
            );
          }
        }
        lastStartByHost.set(hostname, performance.now());
      });
      turns.set(hostname, turn);
      await turn;
      assertNotRefusing(hostname);
    };
    if (fetchImpl === safeFetch) return safeFetch(options, beforeRequest);
    // Injected transports model a single request per call.
    return beforeRequest(new URL(options.url).hostname).then(() =>
      fetchImpl(options),
    );
  };

  // RFC 9309: a 4xx means the site publishes no policy and an HTML page at
  // the path (csrc.nist.gov redirects there) parses to no rules, but a server
  // error or a network failure means full disallow until it can be read.
  const loadRobots = async (url: URL): Promise<RobotsRules> => {
    const unreachable = (reason: string) =>
      new Error(`robots.txt unreachable for ${url.hostname}: ${reason}`);
    let response: SafeFetchResult;
    try {
      const options: SafeFetchOptions = {
        url: new URL('/robots.txt', url.origin).toString(),
        allowedHosts: [url.hostname],
        // Any type: what the status code says matters, not the body's type.
        allowedContentTypePrefixes: [''],
        maxRedirects: 3,
        timeoutMs: ROBOTS_TIMEOUT_MS,
        maxBytes: ROBOTS_MAX_BYTES,
        headers: { 'user-agent': input.userAgent },
      };
      response = await (input.paceRobots
        ? pacedFetch(options, minDelayMs)
        : fetchImpl(options));
    } catch (error) {
      throw unreachable(error instanceof Error ? error.message : String(error));
    }
    if (response.status >= 500) throw unreachable(`HTTP ${response.status}`);
    if (response.status !== 200) return NO_RULES;
    return parseRobotsTxt(response.body.toString('utf8'));
  };

  /** Stops every page of a host at once, including pages waiting for a turn. */
  const assertNotRefusing = (hostname: string) => {
    const failures = failuresByHost.get(hostname) ?? 0;
    if (failures >= MAX_FAILURES_IN_A_ROW)
      throw new Error(`${hostname} failed ${failures} pages in a row`);
  };

  return {
    async fetch(options) {
      const url = new URL(options.url);
      let robots = robotsByHost.get(url.hostname);
      if (!robots) {
        robots = loadRobots(url);
        robotsByHost.set(url.hostname, robots);
      }
      const rules = await robots;

      if (!isPathAllowed(rules, `${url.pathname}${url.search}`)) {
        throw new Error(`Blocked by robots.txt: ${options.url}`);
      }

      const delayMs = Math.max(minDelayMs, rules.crawlDelayMs ?? 0);
      for (let attempt = 0; ; attempt += 1) {
        assertNotRefusing(url.hostname);
        let response: SafeFetchResult | undefined;
        let error: unknown;
        try {
          response = await pacedFetch(options, delayMs);
        } catch (caught) {
          assertNotRefusing(url.hostname);
          error = caught;
        }

        const reason = response
          ? `HTTP ${response.status}`
          : error instanceof Error
            ? error.message
            : String(error);
        const retryDelayMs = retryDelaysMs[attempt];
        const temporary = response
          ? TRANSIENT_STATUSES.has(response.status)
          : isTransientFetchError(error);
        if (temporary && retryDelayMs !== undefined) {
          console.warn(
            `[crawl] retry ${attempt + 1}/${retryDelaysMs.length} for ${options.url}: ${reason}`,
          );
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
          continue;
        }

        if (response && !isRefusal(response.status)) {
          // A late answer must not restart a host that was already given up on.
          const failures = failuresByHost.get(url.hostname) ?? 0;
          if (failures < MAX_FAILURES_IN_A_ROW)
            failuresByHost.delete(url.hostname);
          return response;
        }
        console.warn(`[crawl] failed ${options.url}: ${reason}`);
        failuresByHost.set(
          url.hostname,
          (failuresByHost.get(url.hostname) ?? 0) + 1,
        );
        assertNotRefusing(url.hostname);
        if (response) return response;
        throw error;
      }
    },
  };
}
