import { unstable_cache } from 'next/cache';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { readBrowsePage, readEntrySearch, readSenseSearch } from './convex';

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
  test('a browse page lasts a day, unless a visitor typed a filter', async () => {
    await readBrowsePage('TERM', 'a', 1, 50, 'title', '', 'malware');
    expect(expiry()).toBe(DAY);
    await readBrowsePage('TERM', 'a', 1, 50, 'title', 'typed', null);
    expect(expiry()).toBe(HOUR);
  });

  test('searches last an hour', async () => {
    await readEntrySearch('typed', null, null, 1, 20);
    expect(expiry()).toBe(HOUR);
    await readSenseSearch('typed', null, 1, 20);
    expect(expiry()).toBe(HOUR);
  });
});
