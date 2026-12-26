# Fonts

Geist and Geist Mono, split so that a page view downloads only the glyphs it
needs. The full files are about 70 KB each.

| File                     | Characters | Loaded                                            |
| ------------------------ | ---------- | ------------------------------------------------- |
| `geist-latin.woff2`      | 232        | On every page, preloaded                          |
| `geist-mono-latin.woff2` | 232        | On pages that show code, slugs, keys, or locators |
| `geist-rest.woff2`       | 496        | When a page shows one of its characters           |
| `geist-mono-rest.woff2`  | 657        | When a page shows one of its characters           |

The Latin files cover the Google Fonts `latin` range plus the other Geist
glyphs that `content/` and the UI use (`→ μ π ∑ √ ∫ ≤ ≥`). Together, the two
files of a font hold every character of the original. Both keep the weight axis
(100 to 900), the features browsers apply by default, and `tnum` for
`font-variant-numeric: tabular-nums`. Stylistic sets and other opt-in features
are dropped. To use one, add its tag to `layout_features` in `build.py`.

## Rebuild

The files come from the `geist` package (1.7.2: Geist 1.800, Geist Mono 1.700),
which is a dev dependency for this purpose only. `build.py` pins fontTools
4.63.0 and brotli 1.2.0. The same input gives the same bytes.

1. Run `pnpm install`.
2. In `apps/web`, run `uv run src/fonts/build.py`.
3. Copy the ranges it prints into `index.ts`.
4. Run `pnpm --filter @synac/web test`.

The site build does not run this script and does not download fonts.

## License

SIL Open Font License 1.1, in `LICENSE.txt`. It allows modified versions under
the same license, and Geist reserves no font names.
