import localFont from 'next/font/local';

/*
  Geist and Geist Mono, each split into two files by build.py (see README.md).
  The Latin file has every Geist glyph that `content/` and the UI use. The rest
  file has the other glyphs, and `unicode-range` keeps the browser from
  fetching it until a page shows one of them.

  Both files of a font declare the same `font-family`, so CSS sees one font.
  Next.js reads these options at build time, so they must stay literals.
  index.test.ts checks the ranges against the files.
*/

/** The only preloaded file. It sets all text except code, slugs, and keys. */
export const geistSans = localFont({
  src: './geist-latin.woff2',
  weight: '100 900',
  variable: '--font-geist-sans',
  declarations: [
    { prop: 'font-family', value: 'geistSans' },
    {
      prop: 'unicode-range',
      value:
        'U+0-FF, U+131, U+152-153, U+2BB-2BC, U+2C6, U+2DA, U+2DC, U+304, U+308, U+329, U+3BC, U+3C0, U+2000-206F, U+20AC, U+2122, U+2191-2193, U+2211-2212, U+2215, U+221A, U+222B, U+2264-2265, U+FEFF, U+FFFD',
    },
  ],
});

export const geistSansRest = localFont({
  src: './geist-rest.woff2',
  weight: '100 900',
  variable: '--font-geist-sans-rest',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: 'font-family', value: 'geistSans' },
    {
      prop: 'unicode-range',
      value:
        'U+100-113, U+116-12B, U+12E-130, U+132-137, U+139-13E, U+141-148, U+14A-14D, U+150-151, U+154-17E, U+18F, U+192, U+1A0-1A1, U+1AF-1B0, U+1CD-1CE, U+1E4-1E9, U+218-21B, U+237, U+259, U+2B9, U+2C7-2C8, U+2D8-2D9, U+2DB, U+2DD, U+300-303, U+306-307, U+309-30C, U+312, U+31B, U+323, U+326-328, U+335-338, U+39B, U+3A9, U+3BB, U+3C9, U+400-45F, U+462-463, U+46A-46B, U+472-475, U+490-493, U+496-497, U+49A-49B, U+4A2-4A3, U+4AE-4B3, U+4B6-4B7, U+4BA-4BB, U+4C0, U+4CF, U+4D8-4D9, U+4E2-4E3, U+4E8-4E9, U+4EE-4EF, U+E3F, U+1E20-1E21, U+1E80-1E85, U+1E9E, U+1EA0-1EF9, U+2070, U+2074-2079, U+2080-2089, U+20AA, U+20B1, U+20B4, U+20B9, U+20BD, U+2116-2117, U+2153-2155, U+215B-215E, U+2190, U+2194-2199, U+219D, U+21A9-21AA, U+21B0-21B1, U+21B3-21B5, U+21E4-21E5, U+21E7, U+2202, U+2206, U+220F, U+221E, U+2236, U+2248, U+2260, U+2460-2468, U+24EA, U+24FF, U+25B2-25B3, U+25B6-25B7, U+25BC-25BD, U+25C0-25C1, U+25CA-25CC, U+25CF, U+2639-263A, U+2776-277E, U+3003, U+301C, U+A78B-A78C, U+F8FF, U+FB01-FB02',
    },
  ],
});

/**
 * Not preloaded. Above the fold it sets small labels such as the ⌘K hint, and
 * on phones many pages do not use it at all.
 */
export const geistMono = localFont({
  src: './geist-mono-latin.woff2',
  weight: '100 900',
  variable: '--font-geist-mono',
  preload: false,
  adjustFontFallback: false,
  fallback: [
    'ui-monospace',
    'SFMono-Regular',
    'Roboto Mono',
    'Menlo',
    'Monaco',
    'Liberation Mono',
    'DejaVu Sans Mono',
    'Courier New',
    'monospace',
  ],
  declarations: [
    { prop: 'font-family', value: 'geistMono' },
    {
      prop: 'unicode-range',
      value:
        'U+0-FF, U+131, U+152-153, U+2BB-2BC, U+2C6, U+2DA, U+2DC, U+304, U+308, U+329, U+3BC, U+3C0, U+2000-206F, U+20AC, U+2122, U+2191-2193, U+2211-2212, U+2215, U+221A, U+222B, U+2264-2265, U+FEFF, U+FFFD',
    },
  ],
});

export const geistMonoRest = localFont({
  src: './geist-mono-rest.woff2',
  weight: '100 900',
  variable: '--font-geist-mono-rest',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: 'font-family', value: 'geistMono' },
    {
      prop: 'unicode-range',
      value:
        'U+100-113, U+116-12B, U+12E-130, U+134-137, U+139-13E, U+141-148, U+14A-14D, U+150-151, U+154-17E, U+18F, U+192, U+1A0-1A1, U+1AF-1B0, U+1CD-1CE, U+1E4-1E9, U+218-21B, U+237, U+259, U+2B9, U+2C7-2C8, U+2D8-2D9, U+2DB, U+2DD, U+300-303, U+306-307, U+309-30C, U+312, U+31B, U+323, U+326-328, U+335-338, U+39B, U+3A9, U+3BB, U+400-45F, U+462-463, U+46A-46B, U+472-475, U+490-493, U+496-497, U+49A-49B, U+4A2-4A3, U+4AE-4B3, U+4B6-4B7, U+4BA-4BB, U+4C0, U+4CF, U+4D8-4D9, U+4E2-4E3, U+4E8-4E9, U+4EE-4EF, U+E3F, U+1E20-1E21, U+1E80-1E85, U+1E9E, U+1EA0-1EF9, U+2070, U+2074-2079, U+2080-2089, U+20AA, U+20B1, U+20B4, U+20B9, U+20BD, U+2107, U+2116-2117, U+2153-2155, U+215B-215E, U+2190, U+2194-2199, U+219D, U+21A9-21AA, U+21B0-21B1, U+21B3-21B5, U+21E4-21E5, U+21E7, U+2202, U+2206, U+220F, U+221E, U+2236, U+2248, U+2260, U+2326-2327, U+232B, U+23CE, U+240B-240C, U+2423, U+2460-2468, U+24EA, U+24FF-259F, U+25B2-25B3, U+25B6-25B7, U+25BC-25BD, U+25C0-25C1, U+25CA-25CC, U+25CF, U+2776-277E, U+3003, U+301C, U+A78B-A78C, U+F8FF',
    },
  ],
});

/**
 * Classes for <html>. The `rest` classes carry no style of their own: using
 * them is what puts their @font-face rules in the stylesheet.
 */
export const fontClassNames = [
  geistSans,
  geistSansRest,
  geistMono,
  geistMonoRest,
]
  .map((font) => font.variable)
  .join(' ');
