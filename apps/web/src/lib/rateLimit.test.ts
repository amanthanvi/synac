import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { consumeRateLimit } from './convex';
import {
  deriveRateLimitKey,
  enforcePageRateLimit,
  enforceRateLimit,
  RATE_LIMIT_KEY_PATTERN,
} from './rateLimit';

vi.mock('./convex', () => ({ consumeRateLimit: vi.fn() }));

afterEach(() => {
  delete process.env.SYNAC_TRUSTED_PROXY_HOPS;
});

function headers(init: Record<string, string>): Headers {
  return new Headers(init);
}

describe('deriveRateLimitKey', () => {
  test('takes the rightmost forwarded address by default', () => {
    const key = deriveRateLimitKey(
      headers({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 3.3.3.3' }),
    );
    expect(key).toMatch(RATE_LIMIT_KEY_PATTERN);
    expect(key).toBe(
      deriveRateLimitKey(headers({ 'x-forwarded-for': '9.9.9.9, 3.3.3.3' })),
    );
  });

  test('honours extra trusted proxy hops', () => {
    process.env.SYNAC_TRUSTED_PROXY_HOPS = '2';
    const key = deriveRateLimitKey(
      headers({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 3.3.3.3' }),
    );
    expect(key).toBe(
      deriveRateLimitKey(headers({ 'x-forwarded-for': '2.2.2.2, 0.0.0.0' })),
    );
  });

  test('falls back to a user-agent bucket', () => {
    const key = deriveRateLimitKey(headers({ 'user-agent': 'curl/8' }));
    expect(key.startsWith('ua:')).toBe(true);
    expect(key).toMatch(RATE_LIMIT_KEY_PATTERN);
  });

  test('always produces a key Convex accepts', () => {
    expect(deriveRateLimitKey(headers({}))).toMatch(RATE_LIMIT_KEY_PATTERN);
    expect(deriveRateLimitKey(headers({ 'x-forwarded-for': ' , , ' }))).toMatch(
      RATE_LIMIT_KEY_PATTERN,
    );
  });
});

describe('enforcePageRateLimit', () => {
  const limiter = vi.mocked(consumeRateLimit);
  const caller = (address: string) => headers({ 'x-forwarded-for': address });

  async function allowedOf(count: number, address: string): Promise<number> {
    let allowed = 0;
    for (let index = 0; index < count; index += 1)
      if ((await enforcePageRateLimit(caller(address))).allowed) allowed += 1;
    return allowed;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    // Later than every window an earlier test opened.
    vi.advanceTimersByTime(3_600_000);
    limiter.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('passes on what the limiter answers', async () => {
    const refusal = { allowed: false, retryAfterSeconds: 7 };
    limiter.mockResolvedValue(refusal);
    expect(await enforcePageRateLimit(caller('1.1.1.1'))).toEqual(refusal);
  });

  test('still limits each caller while the limiter is unreachable', async () => {
    limiter.mockRejectedValue(new Error('fetch failed'));
    expect(await allowedOf(100, '1.1.1.1')).toBe(60);
    expect(await allowedOf(1, '2.2.2.2')).toBe(1);
    vi.advanceTimersByTime(45_000);
    expect(await enforcePageRateLimit(caller('1.1.1.1'))).toEqual({
      allowed: false,
      retryAfterSeconds: 15,
    });
    vi.advanceTimersByTime(15_000);
    expect(await allowedOf(1, '1.1.1.1')).toBe(1);
  });

  test('a limiter that is back decides again', async () => {
    limiter.mockRejectedValue(new Error('fetch failed'));
    await allowedOf(100, '1.1.1.1');
    limiter.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    expect(await allowedOf(1, '1.1.1.1')).toBe(1);
  });

  test('the API still reports an unreachable limiter as an error', async () => {
    limiter.mockRejectedValue(new Error('fetch failed'));
    await expect(enforceRateLimit(caller('1.1.1.1'))).rejects.toThrow(
      'fetch failed',
    );
  });
});
