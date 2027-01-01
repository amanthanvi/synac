import { describe, expect, it } from 'vitest';

import { zipOf } from '../adapters/__fixtures__/nistSite.js';
import { unzipSingleFile } from './zip.js';

describe('unzipSingleFile', () => {
  it('returns the unpacked file', () => {
    expect(unzipSingleFile(zipOf('hello hello'), 100).toString()).toBe(
      'hello hello',
    );
  });

  it('applies the same size limit to uncompressed entries', () => {
    const stored = zipOf('hello', 0);
    expect(unzipSingleFile(stored, 5).toString()).toBe('hello');
    expect(() => unzipSingleFile(stored, 4)).toThrow();
  });

  it('rejects a page, a damaged file and an oversized file', () => {
    expect(() => unzipSingleFile(Buffer.from('<html>'), 100)).toThrow(
      'Not a ZIP archive',
    );
    const badHeader = zipOf('hello');
    badHeader[0] = 0;
    expect(() => unzipSingleFile(badHeader, 100)).toThrow('ZIP local header');
    const truncated = zipOf('hello');
    const directory = truncated.readUInt32LE(truncated.length - 6);
    truncated.writeUInt32LE(truncated.length, directory + 20);
    expect(() => unzipSingleFile(truncated, 100)).toThrow(
      'Truncated ZIP entry',
    );
    const damaged = zipOf('hello hello');
    damaged.writeUInt32LE(1, damaged.length - 22 - 47 + 16);
    expect(() => unzipSingleFile(damaged, 100)).toThrow('checksum mismatch');
    expect(() => unzipSingleFile(zipOf('a'.repeat(101)), 100)).toThrow();
  });
});
