#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["fonttools>=4.50", "brotli>=1.1"]
# ///
"""Build the Overpass files the apps ship, with the middle dot fixed.

Overpass 4.000 lists `periodcentered` (U+00B7, the " · " separator used all
over the UI) as a mark glyph in GDEF. Text shapers give marks no advance, so
the dot is drawn on top of the space that follows it and "typical · usually"
reads "typical ·usually". CoreText (iOS) and HarfBuzz (Android, browsers) both
do this, and no font feature turns it off. Google Fonts serves the same table,
so `next/font/google` had the same problem.

This script reclasses the glyph as a base glyph and drops it from the
mark-to-base positioning lookup, then writes:

  apps/mobile/assets/fonts/Overpass-<weight>.ttf      full fonts, loaded by lib/fonts.ts
  apps/web/src/app/fonts/overpass-<weight>.woff2      Latin subset, loaded by app/layout.tsx

Source: the upstream TTFs in @expo-google-fonts/overpass (SIL OFL 1.1, no
reserved font name). Run from the repo root after `pnpm install`:

  uv run scripts/patch-overpass-fonts.py
"""

from __future__ import annotations

import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

REPO = Path(__file__).resolve().parent.parent
MOBILE_OUT = REPO / "apps/mobile/assets/fonts"
WEB_OUT = REPO / "apps/web/src/app/fonts"

WEIGHTS = {
    500: "500Medium",
    600: "600SemiBold",
    700: "700Bold",
    800: "800ExtraBold",
    900: "900Black",
}

# Chat replies on mobile: iOS doesn't slant an upright font. Web browsers do.
MOBILE_ONLY = ("500Medium_Italic", "800ExtraBold_Italic")

GLYPH = "periodcentered"
GDEF_BASE = 1
GDEF_MARK = 3

# The unicode-range Google Fonts uses for its "latin" subset.
LATIN = (
    "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,"
    "U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD"
)


def source_dir() -> Path:
    """The @expo-google-fonts/overpass package, wherever pnpm linked it."""
    direct = REPO / "apps/mobile/node_modules/@expo-google-fonts/overpass"
    if direct.exists():
        return direct.resolve()
    hits = sorted((REPO / "node_modules/.pnpm").glob("@expo-google-fonts+overpass@*/node_modules/@expo-google-fonts/overpass"))
    if not hits:
        sys.exit("patch-overpass-fonts: @expo-google-fonts/overpass not found, run `pnpm install` first")
    return hits[-1]


def patch(font: TTFont) -> None:
    """Make the middle dot an ordinary spacing glyph."""
    classes = font["GDEF"].table.GlyphClassDef.classDefs
    if classes.get(GLYPH) != GDEF_MARK:
        sys.exit(f"patch-overpass-fonts: {GLYPH} is not a GDEF mark in this Overpass, nothing to patch")
    classes[GLYPH] = GDEF_BASE

    # Leave no mark attachment behind, so the dot never shifts onto a base glyph.
    for lookup in font["GPOS"].table.LookupList.Lookup:
        for sub in lookup.SubTable:
            sub = getattr(sub, "ExtSubTable", sub)
            coverage = getattr(sub, "MarkCoverage", None)
            if coverage is None or GLYPH not in coverage.glyphs:
                continue
            index = coverage.glyphs.index(GLYPH)
            del coverage.glyphs[index]
            del sub.MarkArray.MarkRecord[index]
            sub.MarkArray.MarkCount = len(sub.MarkArray.MarkRecord)


def latin_subset(font: TTFont) -> TTFont:
    options = subset.Options()
    options.layout_features = ["*"]
    options.name_IDs = ["*"]
    options.notdef_outline = True
    options.flavor = "woff2"
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=subset.parse_unicodes(LATIN))
    subsetter.subset(font)
    font.flavor = "woff2"
    return font


def main() -> None:
    src = source_dir()
    MOBILE_OUT.mkdir(parents=True, exist_ok=True)
    WEB_OUT.mkdir(parents=True, exist_ok=True)
    for weight, name in WEIGHTS.items():
        path = src / name / f"Overpass_{name}.ttf"

        font = TTFont(path)
        patch(font)
        mobile = MOBILE_OUT / f"Overpass-{name}.ttf"
        font.save(mobile)

        web_font = TTFont(mobile)
        web = WEB_OUT / f"overpass-{weight}.woff2"
        latin_subset(web_font).save(web)

        print(f"{name}: {mobile.relative_to(REPO)} ({mobile.stat().st_size // 1024} KB), "
              f"{web.relative_to(REPO)} ({web.stat().st_size // 1024} KB)")

    for name in MOBILE_ONLY:
        font = TTFont(src / name / f"Overpass_{name}.ttf")
        patch(font)
        mobile = MOBILE_OUT / f"Overpass-{name}.ttf"
        font.save(mobile)
        print(f"{name}: {mobile.relative_to(REPO)} ({mobile.stat().st_size // 1024} KB)")

    licence = src / "LICENSE_FONT"
    for out in (MOBILE_OUT, WEB_OUT):
        (out / "OFL.txt").write_bytes(licence.read_bytes())


if __name__ == "__main__":
    main()
