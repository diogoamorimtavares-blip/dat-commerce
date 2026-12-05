# Tuttibear self-hosted webfonts (WS6 perf fix)

**Status: REAL binaries fetched, not scaffolded.** These are the exact
WOFF2 files Google Fonts itself serves for the tuttibear brand faces —
downloaded directly from `fonts.gstatic.com` (see provenance below) and
committed here so the storefront no longer depends on the
`fonts.googleapis.com` / `fonts.gstatic.com` third-party origins (which the
edge CSP in `src/lib/security/csp.ts` does not — and should not — allow,
so the old `<link>` to the Google CSS was silently CSP-blocked and the
webfonts never rendered).

## Files (10 total)

| File | Family | Weight | Subset |
|---|---|---|---|
| `inter-latin.woff2` | Inter (variable) | 400–800 | latin |
| `inter-latin-ext.woff2` | Inter (variable) | 400–800 | latin-ext |
| `ibm-plex-mono-400-latin.woff2` | IBM Plex Mono | 400 | latin |
| `ibm-plex-mono-400-latin-ext.woff2` | IBM Plex Mono | 400 | latin-ext |
| `ibm-plex-mono-500-latin.woff2` | IBM Plex Mono | 500 | latin |
| `ibm-plex-mono-500-latin-ext.woff2` | IBM Plex Mono | 500 | latin-ext |
| `ibm-plex-mono-600-latin.woff2` | IBM Plex Mono | 600 | latin |
| `ibm-plex-mono-600-latin-ext.woff2` | IBM Plex Mono | 600 | latin-ext |
| `ibm-plex-mono-700-latin.woff2` | IBM Plex Mono | 700 | latin |
| `ibm-plex-mono-700-latin-ext.woff2` | IBM Plex Mono | 700 | latin-ext |

Referenced by the `@font-face` block inlined in
`src/layouts/TuttibearBaseLayout.astro` (formerly
`src/sites/tuttibear/TuttibearBaseLayout.astro` — verify against the current
tree; the code is the source of truth per `CLAUDE.md`).

### Why only `latin` + `latin-ext` (not cyrillic/greek/vietnamese)

The tuttibear locale matrix (`src/lib/sites/tuttibear/markets.ts`) only ships
`en, pt, es, fr, de, it, nl, pl`. All eight are Latin-script languages;
Polish is the one that needs the **latin-ext** subset specifically (Ł, ż,
ń, ć, ś, ź, ą, ę live in Unicode Latin Extended-A, outside the plain
`latin`/Latin-1 subset the other locales fit in). None of the eight need
Cyrillic, Greek, or Vietnamese glyphs, so those subsets were dropped —
keeping the shipped byte count to what the site actually renders, per the
task scope ("only the weights actually referenced").

### Why only one file covers all 5 Inter weights

Google serves Inter as a **variable font** — a single binary whose `wght`
axis spans the full 100–900 range. Requesting weights 400/500/600/700/800
from the `css2` API returns FIVE `@font-face` blocks that all point at the
literal same URL per subset (verified byte-for-byte identical downloads).
So there are only 2 real Inter files (latin + latin-ext), and the
`@font-face` CSS declares a single **weight range** (`font-weight: 400
800;`) per subset — the browser interpolates the exact static instance
requested by `font-weight: 500` etc. This is standard CSS Fonts Level 4
variable-font matching, supported by all evergreen browsers (the same
technique bundlers like `next/font` and `fontsource` use).

IBM Plex Mono ships as discrete static instances, so its 4 weights × 2
subsets are 8 distinct files.

## Provenance (exact fetch, 2026-07-24)

```
curl -s -A "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36" \
  "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=IBM+Plex+Mono:wght@400;500;600;700&display=swap"
```

— i.e. the exact same request the old `TB_FONT_CSS_HREF` constant in the
layout used to make client-side. The response's `latin`/`latin-ext`
`@font-face` blocks were parsed for their `url(https://fonts.gstatic.com/…)`
targets, deduplicated (Inter collapses to 2 unique URLs, see above), and
each unique URL was downloaded with `curl` into this directory. `file
inter-latin.woff2` confirms `Web Open Font Format (Version 2), TrueType`
for every file — these are the real Google-served binaries, not placeholders.

## If you ever need to regenerate / update these

1. Re-run the `curl` command above (bump the version query if Google ships
   a new `v21` etc. — check the `url()` path, e.g. `.../inter/v20/...`).
2. Parse the response for `@font-face` blocks whose leading `/* subset */`
   comment is `latin` or `latin-ext`.
3. Download each **unique** `url(...)` target once (watch for Inter's
   variable-font dedup above — don't waste bytes re-downloading the same
   binary 5 times under 5 filenames).
4. Drop the files in here with the naming convention above and update the
   `@font-face` `src` paths + `unicode-range` values in
   `TuttibearBaseLayout.astro` if the ranges changed upstream.
5. Run `npm run build:tuttibear` and confirm the homepage/PDP render with
   Inter/IBM Plex Mono (not the system-font fallback) and that
   `font-src`/CSP in `src/lib/security/csp.ts` still only needs `'self'`
   (no `fonts.gstatic.com` allowance — these are same-origin static assets).
