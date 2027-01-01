# Sprint 05 performance report

All numbers were measured in this sandbox on a production build, using a copy of the
6,002-title synthetic library (20,000 characters, 2,400-episode anime, 5,000 moments). The copy
was migrated from v33 to v35 on open. The library has no Sprint 05 records (tournaments, journal
and so on), so those list views measure the empty case. The Sprint 05 fictional demo covers the
populated case functionally, not for speed.

Server and browser timings are reported separately, as asked:
- **Server:** the function called in-process, median of several warm runs plus the cold first
  call. Raw numbers: `verification/perf-server.json`; script: `scripts/perf/library.perf.ts`.
- **Browser:** Chromium headless on localhost, median of 3 warm loads. Server time to first byte
  and DOMContentLoaded are reported separately. Raw numbers: `verification/perf-browser.json`;
  script: `scripts/perf/browser-timing.mjs`.

This is not a real phone, a real network or Railway hardware.

## Server (ms, median of warm runs; cold first call in brackets)

| View | Median | Notes |
|---|---|---|
| Open and migrate v33 → v35, including the verified snapshot | 2,455 (once) | Done once per update. The pre-migration copy is verified first. |
| Home | 119 (134) | Unchanged from Sprint 04 (122). |
| Time Machine: month / year | 19 / 17 | |
| Time Machine: lifetime | 154 (187) | Paged; titles are resolved only for the page shown. |
| Time Machine: this time in past years | 182 (198) | |
| Time Machine: taste evolution | 54 (91) | Reuses the DNA code. |
| Rating intelligence: dashboard | 34 (59) | |
| Rating intelligence: audience comparison | 23 | |
| Franchise insights: largest franchise | 29 (78) | |
| Tournaments, drafts, matchups, journal (lists) | ≤ 0.1 | Empty in this library. |
| Library health: full report (9 checks) | 419 | A Studio page, not a daily one. |
| Connected apps: status | 5 | |
| Home: memories and milestones | 1.4 | |
| Search 2.0: "amber" | 35 (359 cold) | The cold call builds the full-text index once. |
| Lore (paged, the Sprint 04 fix kept) | 4 | |
| Characters: first page | 180 | Unchanged; spoiler visibility for 37,815 roles. |
| Backup JSON export / inventory fingerprint | 1,650 / 1,652 | Unchanged from Sprint 04; manual actions. |
| Assistant questions | 18–42 | |

## Browser (ms; desktop 1440 × 900, phone-size 390 × 844 emulation)

| Route | Desktop TTFB / DOMContentLoaded | Phone TTFB / DOMContentLoaded | HTML |
|---|---|---|---|
| `/` Home | 385 / 485 | 360 / 423 | 47 KB |
| `/history` | 183 / 218 | 168 / 208 | 166 KB |
| `/history?zoom=lifetime` | 304 / 350 | 216 / 275 | 255 KB |
| `/history/compare` | 106 / 158 | 76 / 118 | 153 KB |
| `/insights/ratings` | 138 / 177 | 120 / 183 | 236 KB |
| `/journal` | 23 / 57 | 24 / 51 | 134 KB |
| `/arena/tournaments` | 246 / 298 | 213 / 245 | 135 KB |
| `/arena/drafts` | 35 / 78 | 16 / 61 | 139 KB |
| `/studio/connections` | 27 / 76 | 20 / 51 | 151 KB |
| `/studio/health` | 480 / 529 | 461 / 529 | 180 KB |
| `/profile` | 94 / 160 | 96 / 178 | 192 KB |
| `/lore` (paged) | 57 / 156 | 36 / 121 | 312 KB |
| `/characters` | 246 / 314 | 215 / 279 | 231 KB |
| `/search?q=amber` | 49 / 98 | 45 / 91 | 162 KB |

Every route measured returned 200. Other routes (library, anime, franchises, stats, lab and
rankings) are in the JSON.

## Observations
- The Sprint 04 improvements are retained: lore paging (57 ms, 312 KB) and the character page slice.
- **Pre-existing heavy pages,** not changed this sprint:
  - `/watch/all` sends 1.2 MB of HTML;
  - `/franchises` sends 1.4 MB;
  - `/stats` sends 1.1 MB.

  Their load times are still under 0.5 s on localhost, but on a phone network they would be
  slower. A candidate for a later optimisation pass (paging the franchise index, lighter library
  cards).
- `/arena/tournaments` showed about 0.25 s to first byte in the browser run. Requested on its own
  (curl, warm), the same page answers in about 16 ms, and its list functions take under 1 ms. The
  browser figure most likely includes link prefetches from the previously visited page, which
  compete on the single server process. Browser TTFB numbers for individual routes should be read
  with that noise in mind.
- Library health at about 0.45 s is the slowest new page. Its 9 checks scan the whole library on
  each visit; they could be cached if it matters.
- No performance change weakened permissions, omitted personal records or showed stale data as
  current.
