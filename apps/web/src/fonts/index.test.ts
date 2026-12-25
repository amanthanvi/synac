import { readFileSync } from 'node:fs';
import path from 'node:path';
import { brotliDecompressSync } from 'node:zlib';

import { describe, expect, test, vi } from 'vitest';

type FontOptions = {
  src: string;
  preload?: boolean;
  declarations: { prop: string; value: string }[];
};

/** next/font only runs inside a Next.js build, so stand in for it. */
vi.mock('next/font/local', () => ({
  default: (options: FontOptions) => ({ variable: options.src, options }),
}));

const fonts = await import('./index');

function optionsOf(font: unknown): FontOptions {
  return (font as { options: FontOptions }).options;
}

function declaration(font: unknown, prop: string): string {
  const found = optionsOf(font).declarations.find((d) => d.prop === prop);
  if (!found) throw new Error(`missing ${prop}`);
  return found.value;
}

function declaredCharacters(font: unknown): Set<number> {
  const characters = new Set<number>();
  for (const part of declaration(font, 'unicode-range').split(',')) {
    const [from = '', to = from] = part.trim().replace('U+', '').split('-');
    for (let c = parseInt(from, 16); c <= parseInt(to, 16); c++) {
      characters.add(c);
    }
  }
  return characters;
}

const CMAP_TAG = 0;
const GLYF_TAG = 10;
const LOCA_TAG = 11;
const CUSTOM_TAG = 63;

/** Reads the characters a WOFF2 file maps, from its format 12 or 4 cmap. */
function fileCharacters(font: unknown): Set<number> {
  const file = readFileSync(path.join(__dirname, optionsOf(font).src));
  let at = 48;
  const base128 = () => {
    let value = 0;
    let byte: number;
    do {
      byte = file.readUInt8(at++);
      value = value * 128 + (byte & 127);
    } while (byte & 128);
    return value;
  };

  let offset = 0;
  let cmapOffset = -1;
  const tableCount = file.readUInt16BE(12);
  for (let i = 0; i < tableCount; i++) {
    const flags = file.readUInt8(at++);
    const tag = flags & 63;
    const version = flags >> 6;
    if (tag === CUSTOM_TAG) at += 4;
    let length = base128();
    const isGlyphTable = tag === GLYF_TAG || tag === LOCA_TAG;
    if (isGlyphTable ? version === 0 : version !== 0) length = base128();
    if (tag === CMAP_TAG) cmapOffset = offset;
    offset += length;
  }

  const cmap = brotliDecompressSync(
    file.subarray(at, at + file.readUInt32BE(20)),
  ).subarray(cmapOffset);
  const characters = new Set<number>();
  for (let i = 0; i < cmap.readUInt16BE(2); i++) {
    const table = cmap.subarray(cmap.readUInt32BE(4 + i * 8 + 4));
    const format = table.readUInt16BE(0);
    if (format === 12) {
      for (let g = 0; g < table.readUInt32BE(12); g++) {
        const end = table.readUInt32BE(16 + g * 12 + 4);
        for (let c = table.readUInt32BE(16 + g * 12); c <= end; c++) {
          characters.add(c);
        }
      }
    } else if (format === 4) {
      const segments = table.readUInt16BE(6) / 2;
      for (let s = 0; s < segments; s++) {
        const end = table.readUInt16BE(14 + s * 2);
        const start = table.readUInt16BE(16 + segments * 2 + s * 2);
        for (let c = start; c <= end && c !== 0xffff; c++) characters.add(c);
      }
    } else {
      throw new Error(`unexpected cmap format ${format}`);
    }
  }
  return characters;
}

const sorted = (characters: Set<number>) =>
  [...characters].sort((a, b) => a - b);

describe.each([
  {
    name: 'Geist',
    latin: fonts.geistSans,
    rest: fonts.geistSansRest,
    total: 728,
  },
  {
    name: 'Geist Mono',
    latin: fonts.geistMono,
    rest: fonts.geistMonoRest,
    total: 889,
  },
])('$name', ({ latin, rest, total }) => {
  test('the two files hold every character of the original font', () => {
    const both = new Set([...fileCharacters(latin), ...fileCharacters(rest)]);
    expect(both.size).toBe(total);
  });

  test('the Latin range covers its file', () => {
    const declared = declaredCharacters(latin);
    expect(
      sorted(fileCharacters(latin)).filter((c) => !declared.has(c)),
    ).toEqual([]);
  });

  // A character outside the file would fetch it for nothing. The ⌘ in the
  // header is one: Geist has no such glyph.
  test('the rest range is exactly its file', () => {
    expect(sorted(declaredCharacters(rest))).toEqual(
      sorted(fileCharacters(rest)),
    );
  });

  test('the ranges do not overlap', () => {
    const declared = declaredCharacters(latin);
    expect(
      sorted(declaredCharacters(rest)).filter((c) => declared.has(c)),
    ).toEqual([]);
  });

  test('both files share one font family', () => {
    expect(declaration(rest, 'font-family')).toBe(
      declaration(latin, 'font-family'),
    );
  });
});

test('only the Latin Geist file is preloaded', () => {
  const preloaded = Object.values(fonts)
    .filter((font) => typeof font !== 'string')
    .filter((font) => optionsOf(font).preload !== false)
    .map((font) => optionsOf(font).src);
  expect(preloaded).toEqual(['./geist-latin.woff2']);
});
