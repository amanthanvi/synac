import { unstable_cache } from 'next/cache';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  readBackendHealth,
  readBrowsePage,
  readEntrySearch,
  readSenseSearch,
} from './convex';

vi.mock('next/cache', () => ({
  unstable_cache: vi.fn((run: () => unknown) => run),
}));
vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    query = async () => null;
  },
}));

const HOUR = 3_600;
const DAY = 86_400;

function expiry() {
  return vi.mocked(unstable_cache).mock.lastCall?.[2]?.revalidate;
}

afterEach(() => {
  vi.mocked(unstable_cache).mockClear();
});

describe('cache expiry', () => {
  test('a browse page lasts a day, unless its key holds free text', async () => {
    await readBrowsePage('TERM', 'a', 1, 50, 'title', '', null);
    expect(expiry()).toBe(DAY);
    await readBrowsePage('TERM', 'a', 1, 50, 'title', '', 'made-up');
    expect(expiry()).toBe(HOUR);
    await readBrowsePage('TERM', 'a', 1, 50, 'title', 'typed', null);
    expect(expiry()).toBe(HOUR);
  });

  test('searches and the health check last an hour', async () => {
    await readBackendHealth();
    expect(expiry()).toBe(HOUR);
    await readEntrySearch('typed', null, null, 1, 20);
    expect(expiry()).toBe(HOUR);
    await readSenseSearch('typed', null, 1, 20);
    expect(expiry()).toBe(HOUR);
  });
});
