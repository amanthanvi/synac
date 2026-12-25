import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  deriveRateLimitKey,
  enforcePageRateLimit,
  enforceRateLimit,
} from './rateLimit';
import {
  CALL_TIMEOUT_MS,
  createRateLimitQueue,
  MAX_IN_FLIGHT,
  MAX_WAIT_MS,
  MAX_WAITING,
  type RateLimitVerdict,
} from './rateLimitQueue';

const WINDOW_MS = 60_000;
const ALLOWED: RateLimitVerdict = { allowed: true, retryAfterSeconds: 0 };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function writeConflict(): Error {
  return new Error('{"code":"OptimisticConcurrencyControlFailure"}');
}

/** Same arithmetic as the fixed window in convex/rateLimit.ts. */
function createLimiter({
  budget = 60,
  latencyMs = () => 40,
}: { budget?: number; latencyMs?: () => number } = {}) {
  const windowStart = Date.now() - 13_000;
  const buckets = new Map<string, { window: number; used: number }>();
  const running = new Map<string, number>();
  const seen = { calls: 0, peak: 0, peakPerKey: 0 };
  let inFlight = 0;

  const windowAt = (now: number) => Math.floor((now - windowStart) / WINDOW_MS);
  function isSpent(key: string): boolean {
    const bucket = buckets.get(key);
    return bucket?.window === windowAt(Date.now()) && bucket.used >= budget;
  }
  function take(key: string): RateLimitVerdict {
    const now = Date.now();
    const window = windowAt(now);
    if (isSpent(key)) {
      const resetsAt = windowStart + (window + 1) * WINDOW_MS;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((resetsAt - now) / 1000)),
      };
    }
    const bucket = buckets.get(key);
    const used = bucket?.window === window ? bucket.used : 0;
    buckets.set(key, { window, used: used + 1 });
    return ALLOWED;
  }
  const call = (key: string) => async () => {
    seen.calls++;
    seen.peak = Math.max(seen.peak, ++inFlight);
    running.set(key, (running.get(key) ?? 0) + 1);
    seen.peakPerKey = Math.max(seen.peakPerKey, running.get(key) ?? 0);
    try {
      await sleep(latencyMs() / 2);
      const verdict = take(key);
      await sleep(latencyMs() / 2);
      return verdict;
    } finally {
      inFlight--;
      running.set(key, (running.get(key) ?? 1) - 1);
    }
  };
  return { call, isSpent, seen };
}

/** Resolves with the outcome and the time it took, and never rejects. */
async function timed(promise: Promise<RateLimitVerdict>) {
  const startedAt = Date.now();
  try {
    const verdict = await promise;
    return { verdict, error: null, ms: Date.now() - startedAt };
  } catch (error) {
    return { verdict: null, error, ms: Date.now() - startedAt };
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createRateLimitQueue', () => {
  test('callers do not wait for each other while there is room', async () => {
    const limiter = createLimiter();
    const queue = createRateLimitQueue();
    const calls = Array.from({ length: MAX_IN_FLIGHT }, (_, i) =>
      timed(queue.consume(`caller-${i}`, limiter.call(`caller-${i}`))),
    );
    await vi.runAllTimersAsync();
    const results = await Promise.all(calls);
    expect(results.every((result) => result.ms === 40)).toBe(true);
  });

  test('a crowd is spread out and everyone is served', async () => {
    const limiter = createLimiter();
    const queue = createRateLimitQueue();
    const calls = Array.from({ length: 400 }, (_, i) =>
      timed(queue.consume(`caller-${i}`, limiter.call(`caller-${i}`))),
    );
    await vi.runAllTimersAsync();
    const results = await Promise.all(calls);
    expect(results.every((result) => result.verdict?.allowed)).toBe(true);
    expect(limiter.seen.peak).toBe(MAX_IN_FLIGHT);
  });

  test('a crowd behind a dead limiter fails in bounded time', async () => {
    const queue = createRateLimitQueue();
    const hung = () => new Promise<RateLimitVerdict>(() => {});
    const calls = Array.from({ length: 1_000 }, (_, i) =>
      timed(queue.consume(`caller-${i}`, hung)),
    );
    await vi.runAllTimersAsync();
    const results = await Promise.all(calls);
    expect(results.every((result) => result.error)).toBe(true);
    const slowest = Math.max(...results.map((result) => result.ms));
    expect(slowest).toBeLessThanOrEqual(MAX_WAIT_MS + CALL_TIMEOUT_MS);
    expect(queue.size()).toBe(0);

    const limiter = createLimiter();
    const next = timed(queue.consume('later', limiter.call('later')));
    await vi.runAllTimersAsync();
    expect(await next).toMatchObject({ verdict: ALLOWED, ms: 40 });
  });

  test('one caller is served in order, one call at a time', async () => {
    const limiter = createLimiter();
    const queue = createRateLimitQueue();
    const order: number[] = [];
    for (let i = 0; i < 10; i++) {
      void queue
        .consume('caller', limiter.call('caller'))
        .then(() => order.push(i));
    }
    await vi.runAllTimersAsync();
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(limiter.seen.peakPerKey).toBe(1);
  });

  test('a burst gets the exact budget and one refusal answers the rest', async () => {
    const limiter = createLimiter();
    const queue = createRateLimitQueue();
    const burst = Array.from({ length: 200 }, () =>
      timed(queue.consume('caller', limiter.call('caller'))),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    const results = await Promise.all(burst);
    const refused = results.filter((result) => !result.verdict?.allowed);
    expect(refused).toHaveLength(140);
    expect(limiter.seen.calls).toBe(61);
    const seconds = refused.map((result) => result.verdict?.retryAfterSeconds);
    expect(new Set(seconds)).toEqual(new Set([45]));
  });

  test('a hung call fails after the timeout and holds up nobody else', async () => {
    const limiter = createLimiter();
    const queue = createRateLimitQueue();
    let signal: AbortSignal | undefined;
    const hung = timed(
      queue.consume('hung', (given) => {
        signal = given;
        return new Promise(() => {});
      }),
    );
    await vi.advanceTimersByTimeAsync(500);
    const behind = timed(queue.consume('hung', limiter.call('hung')));
    const other = timed(queue.consume('other', limiter.call('other')));
    await vi.runAllTimersAsync();

    expect(await other).toMatchObject({ verdict: ALLOWED, ms: 40 });
    expect((await hung).error).toBeInstanceOf(Error);
    expect((await hung).ms).toBe(CALL_TIMEOUT_MS);
    expect(signal?.aborted).toBe(true);
    expect((await behind).error).toBe((await hung).error);
    expect((await behind).ms).toBe(CALL_TIMEOUT_MS - 500);

    const recovered = timed(queue.consume('hung', limiter.call('hung')));
    await vi.runAllTimersAsync();
    expect(await recovered).toMatchObject({ verdict: ALLOWED, ms: 40 });
  });

  test('a silent limiter costs any request one timeout at most', async () => {
    const queue = createRateLimitQueue();
    const requests: ReturnType<typeof timed>[] = [];
    for (let i = 0; i < 100; i++) {
      requests.push(
        timed(queue.consume('caller', () => new Promise(() => {}))),
      );
      await vi.advanceTimersByTimeAsync(130);
    }
    await vi.runAllTimersAsync();
    const results = await Promise.all(requests);
    expect(results.every((result) => result.error !== null)).toBe(true);
    const slowest = Math.max(...results.map((result) => result.ms));
    expect(slowest).toBe(CALL_TIMEOUT_MS);
  });

  test('a write conflict is asked again, a bounded number of times', async () => {
    const queue = createRateLimitQueue();
    const recovers = vi
      .fn<() => Promise<RateLimitVerdict>>()
      .mockRejectedValueOnce(writeConflict())
      .mockRejectedValueOnce(writeConflict())
      .mockResolvedValue(ALLOWED);
    const persists = vi.fn(() => Promise.reject(writeConflict()));
    const first = timed(queue.consume('a', recovers));
    const second = timed(queue.consume('b', persists));
    await vi.runAllTimersAsync();
    expect((await first).verdict).toEqual(ALLOWED);
    expect(recovers).toHaveBeenCalledTimes(3);
    expect((await second).error).toBeInstanceOf(Error);
    expect(persists).toHaveBeenCalledTimes(3);
  });

  test('conflict retries share the timeout of the call', async () => {
    const queue = createRateLimitQueue();
    const slowConflict = vi.fn(async () => {
      await sleep(CALL_TIMEOUT_MS * 0.7);
      throw writeConflict();
    });
    const result = timed(queue.consume('caller', slowConflict));
    await vi.runAllTimersAsync();
    expect((await result).ms).toBe(CALL_TIMEOUT_MS);
    expect(slowConflict).toHaveBeenCalledTimes(2);
  });

  test('any other failure may have charged the caller, so it is final', async () => {
    const limiter = createLimiter();
    const queue = createRateLimitQueue();
    const reset = vi.fn(() => Promise.reject(new TypeError('fetch failed')));
    const failed = timed(queue.consume('caller', reset));
    const next = timed(queue.consume('caller', limiter.call('caller')));
    await vi.runAllTimersAsync();
    expect((await failed).error).toBeInstanceOf(TypeError);
    expect(reset).toHaveBeenCalledTimes(1);
    expect((await next).verdict).toEqual(ALLOWED);
  });

  test('a refused caller is refused without a call until the window resets', async () => {
    let latency = 40;
    const limiter = createLimiter({ latencyMs: () => latency });
    const queue = createRateLimitQueue();
    let allowed = 0;
    let refusedLocally = 0;
    let refusedWrongly = 0;
    for (let i = 0; i < 700; i++) {
      latency = 20 + 2 * ((i * 37) % 140);
      const callsBefore = limiter.seen.calls;
      const pending = timed(queue.consume('caller', limiter.call('caller')));
      if (limiter.seen.calls === callsBefore) {
        refusedLocally++;
        // The limiter itself must still be refusing at this moment.
        if (!limiter.isSpent('caller')) refusedWrongly++;
        expect(await pending).toMatchObject({
          verdict: { allowed: false },
          ms: 0,
        });
      } else {
        await vi.advanceTimersByTimeAsync(latency);
        if ((await pending).verdict?.allowed) allowed++;
      }
      await vi.advanceTimersByTimeAsync(197);
    }
    expect(refusedWrongly).toBe(0);
    expect(refusedLocally).toBeGreaterThan(300);
    // Three windows were used up, so every one of them gave its full budget.
    expect(allowed).toBeGreaterThanOrEqual(180);
  });

  test('Retry-After counts down and never sends a caller back early', async () => {
    const limiter = createLimiter({ budget: 1 });
    const queue = createRateLimitQueue();
    const ask = async () => {
      const result = timed(queue.consume('caller', limiter.call('caller')));
      await vi.advanceTimersByTimeAsync(40);
      return (await result).verdict;
    };
    await ask();
    const first = await ask();
    await vi.advanceTimersByTimeAsync(20_000);
    const later = await ask();
    expect(first?.allowed).toBe(false);
    expect(later?.allowed).toBe(false);
    const dropped =
      (first?.retryAfterSeconds ?? 0) - (later?.retryAfterSeconds ?? 0);
    expect(dropped).toBe(20);
    await vi.advanceTimersByTimeAsync((later?.retryAfterSeconds ?? 0) * 1000);
    expect((await ask())?.allowed).toBe(true);
  });

  test('a flood cannot build an endless line', async () => {
    const limiter = createLimiter();
    const queue = createRateLimitQueue();
    const flood = Array.from({ length: 5_000 }, () =>
      timed(queue.consume('caller', limiter.call('caller'))),
    );
    await vi.advanceTimersByTimeAsync(0);
    const turnedAway = (await Promise.all(flood.slice(MAX_WAITING + 1))).every(
      (result) => result.ms === 0 && result.verdict?.allowed === false,
    );
    expect(turnedAway).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    const results = await Promise.all(flood);
    const allowed = results.filter((result) => result.verdict?.allowed);
    expect(allowed).toHaveLength(60);
    expect(limiter.seen.calls).toBe(61);
  });

  test('a long line behind a slow limiter ends in a refusal, not an error', async () => {
    const limiter = createLimiter({ latencyMs: () => 1_000 });
    const queue = createRateLimitQueue();
    const requests = Array.from({ length: 50 }, () =>
      timed(queue.consume('caller', limiter.call('caller'))),
    );
    await vi.runAllTimersAsync();
    const results = await Promise.all(requests);
    expect(results.every((result) => result.error === null)).toBe(true);
    const allowed = results.filter((result) => result.verdict?.allowed);
    expect(allowed).toHaveLength(11);
    const slowest = Math.max(...results.map((result) => result.ms));
    expect(slowest).toBeLessThanOrEqual(MAX_WAIT_MS + CALL_TIMEOUT_MS);
  });

  test('a long line behind a failing limiter ends in an error', async () => {
    const queue = createRateLimitQueue();
    const requests = Array.from({ length: 50 }, () =>
      timed(
        queue.consume('caller', async () => {
          await sleep(1_000);
          throw new Error('500');
        }),
      ),
    );
    await vi.runAllTimersAsync();
    const results = await Promise.all(requests);
    expect(results.every((result) => result.error !== null)).toBe(true);
  });

  test('keeps nothing for idle callers', async () => {
    const limiter = createLimiter({ budget: 1 });
    const queue = createRateLimitQueue();
    let held = 0;
    const failing = [
      () => Promise.reject(new Error('500')),
      () => Promise.reject(writeConflict()),
      () => new Promise<RateLimitVerdict>(() => {}),
    ];
    for (let i = 0; i < 3_000; i++) {
      const key = `caller-${i}`;
      // One caller in three goes over budget and one in seven meets a failure.
      const call = failing[i % 21] ?? limiter.call(key);
      void timed(queue.consume(key, call));
      if (i % 3 === 0) void timed(queue.consume(key, limiter.call(key)));
      held = Math.max(held, queue.size());
      if (i % 100 === 0) await vi.advanceTimersByTimeAsync(100);
    }
    expect(held).toBeGreaterThan(1_000);
    await vi.advanceTimersByTimeAsync(
      WINDOW_MS + MAX_WAIT_MS + 2 * CALL_TIMEOUT_MS,
    );
    expect(queue.size()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

/** Through consumeRateLimit and the real Convex client, with fetch stubbed. */
describe('a limiter call that hangs', () => {
  const hung = new Headers({ 'x-forwarded-for': '10.0.0.1' });
  const hungKey = deriveRateLimitKey(hung);

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'http://127.0.0.1:3210');
    vi.stubEnv('SYNAC_CONVEX_SERVICE_KEY', 'test');
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        if (!String(init.body).includes(hungKey)) {
          return Promise.resolve(
            Response.json({ status: 'success', value: ALLOWED }),
          );
        }
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        });
      }),
    );
  });

  afterEach(async () => {
    await vi.runAllTimersAsync();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  test('does not hold up another caller', async () => {
    const failed = enforceRateLimit(hung).catch(() => 'failed');
    const other = new Headers({ 'x-forwarded-for': '10.0.0.2' });
    const first = await Promise.race([failed, enforceRateLimit(other)]);
    expect(first).toEqual(ALLOWED);
  });

  test('counts as a failed limiter after the timeout', async () => {
    const api = enforceRateLimit(hung).catch((error: Error) => error.message);
    const page = enforcePageRateLimit(hung);
    await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS);
    expect(await api).toContain('did not answer');
    expect(await page).toEqual(ALLOWED);
  });
});
