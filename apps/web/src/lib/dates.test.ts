import { describe, expect, test, vi } from 'vitest';

import { formatDate } from './dates';

describe('formatDate', () => {
  test('matches a formatter built for the call', () => {
    for (let day = 0; day < 800; day += 1) {
      // 25-hour steps cross midnight at a different hour each time.
      const date = new Date(Date.UTC(2024, 0, 1) + day * 25 * 3_600_000);
      expect(formatDate(date)).toBe(
        new Intl.DateTimeFormat('en-US', {
          year: 'numeric',
          month: 'short',
          day: '2-digit',
        }).format(date),
      );
    }
  });

  test('builds no formatter per call', () => {
    const build = vi.spyOn(Intl, 'DateTimeFormat');
    formatDate(new Date(0));
    formatDate(new Date(1));
    expect(build).not.toHaveBeenCalled();
    build.mockRestore();
  });

  test('rejects an invalid date', () => {
    expect(() => formatDate(new Date(Number.NaN))).toThrow(RangeError);
  });
});
