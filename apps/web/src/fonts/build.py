# /// script
# requires-python = ">=3.11"
# dependencies = ["fonttools==4.63.0", "brotli==1.2.0"]
# ///
"""Split Geist and Geist Mono into a Latin file and a file with the rest.

Run from apps/web after `pnpm install`:

    uv run src/fonts/build.py

See README.md in this directory.
"""

from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

HERE = Path(__file__).parent
SOURCE = HERE.parents[1] / "node_modules/geist/dist/fonts"
FONTS = {
    "geist": SOURCE / "geist-sans/Geist-Variable.woff2",
    "geist-mono": SOURCE / "geist-mono/GeistMono-Variable.woff2",
}

# Google Fonts' `latin` range, then the other Geist glyphs that content/ and
# the UI use: Greek mu and pi, right arrow, sum, root, integral, <= and >=.
LATIN = (
    "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,"
    "U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,"
    "U+FEFF,U+FFFD,"
    "U+03BC,U+03C0,U+2192,U+2211,U+221A,U+222B,U+2264-2265"
)


def build(source: Path, target: Path, codepoints: set[int]) -> None:
    options = subset.Options()
    options.flavor = "woff2"
    # The defaults are the features browsers apply on their own (kern, liga,
    # mark, frac, ...). The CSS asks for one more: tabular-nums.
    options.layout_features += ["tnum"]
    # Keep the licence fields: every copy must carry them (OFL condition 2).
    options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
    options.drop_tables += ["meta"]
    font = subset.load_font(str(source), options)
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=codepoints)
    subsetter.subset(font)
    subset.save_font(font, str(target), options)


def css_ranges(codepoints: set[int]) -> str:
    runs: list[list[int]] = []
    for cp in sorted(codepoints):
        if runs and cp == runs[-1][1] + 1:
            runs[-1][1] = cp
        else:
            runs.append([cp, cp])
    return ", ".join(
        f"U+{a:X}" if a == b else f"U+{a:X}-{b:X}" for a, b in runs
    )


def main() -> None:
    latin = set(subset.parse_unicodes(LATIN.replace("U+", "")))
    for name, source in FONTS.items():
        full = set(TTFont(source).getBestCmap())
        parts = {"latin": full & latin, "rest": full - latin}
        written: set[int] = set()
        for part, codepoints in parts.items():
            target = HERE / f"{name}-{part}.woff2"
            build(source, target, codepoints)
            cmap = set(TTFont(target).getBestCmap())
            if cmap != codepoints:
                raise SystemExit(f"{target.name}: unexpected coverage")
            written |= cmap
            print(f"{target.name}: {len(cmap)} characters, "
                  f"{target.stat().st_size} bytes")
        if written != full:
            raise SystemExit(f"{name}: the two files lose characters")
        print(f"unicode-range for {name}-rest:\n  {css_ranges(parts['rest'])}")


if __name__ == "__main__":
    main()
