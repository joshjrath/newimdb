# Analytics definitions (Sprint 03)

Every number in Home, Insights, Goals, Wrapped and the Assistant comes from one place:
`src/lib/analytics/` (ledger → facts). Each page used to compute its own totals, with
different defaults and date handling. This document is the single definition.

## 1. The activity ledger (`ledger.ts`)

Each personal record becomes **exactly one** entry:

| Entry   | Source record                                   | Counts as                  | Time                     |
|---------|-------------------------------------------------|----------------------------|--------------------------|
| film    | `review.watched_on` (first watch of a film)      | 1 film                     | estimated: film runtime  |
| rewatch | `watch_log` row                                  | 1 rewatch                  | films: runtime (estimated); shows/books/games: **length unknown** (counted, not timed) |
| episode | `episode_assessment` with state `watched`        | 1 episode (TV or anime)    | estimated: episode runtime |
| unit    | `reading_mark` with state `read`                 | 1 chapter / issue / volume | none                     |
| session | `activity_session` (finished; personal)          | 1 session (+ pages logged) | **recorded** minutes     |
| finish  | `run` with a finished/abandoned outcome          | game/book finished, or abandoned | none               |

A film marked completed or rated but with **no watch date** counts in lifetime totals as an
**undated** entry. It is never placed in a period and never given a guessed date.

### No double counting
- **Shared (Together) marks are not entries.** They belong to the space. If a shared mark was also
  applied to your own progress, it appears once, as your episode, flagged `shared`.
- Shared-only sessions (`also_personal = 0`) and timers still running are not personal time.
- **Recorded beats estimated.** If you logged a *watch* session for a title on a day, that recorded
  time replaces the runtime estimate for the same title and day.
- First watch and rewatches are separate entries (a film watched twice counts as 1 film + 1 rewatch,
  and its runtime twice).

### Estimated vs recorded time
- *Estimated* = screen runtime: the title's runtime, or a typical length if unknown
  (film 110 min, TV episode 40, anime episode 24). A runtime of 0 counts as unknown.
- *Recorded* = minutes you timed or entered.
- Games, books, manga and comics are **never** estimated.
- The two are shown separately ("Screen hours (estimated)", "Hours logged") and never added
  together in the interface.

## 2. Dates and time zones (`time.ts`)
- **Typed calendar dates** (a film's watch date, a rewatch date, a run's finish date) are local
  days already. They are used as typed and never shifted by a time zone.
- **Timestamps** (when an episode or chapter was marked, when a session started) are placed on the
  local day of the configured time zone (Settings → Time zone, defaulting to the server's zone).
  Conversion is exact, including across DST changes and half- or quarter-hour zones. This is
  verified against `Intl` in tests.
- Values that aren't real calendar dates (e.g. `2026-02-30`) are **undated** and reported in
  `invalidDates` so they can be corrected.

## 3. Periods vs lifetime (`facts.ts`)
- A **period** (30 days, 90 days, this year, last year, a month) includes entries whose local day
  falls inside the range. Both ends are inclusive.
- **Lifetime** includes everything, undated entries too. Insights states how many records have no
  date when a period is shown.
- Counts keep their own units: films, episodes, chapters, issues, volumes, pages, games finished,
  books finished. They are never summed across units.

## 4. Corrections
Diary corrections write the new value to the record and keep the original in `activity_edit`.
The ledger therefore always uses the corrected value and marks the entry `corrected`. Reverting a
correction moves the entry back, in every statistic at once.

## 5. Derived numbers
- **Active days**: distinct local days with at least one dated entry.
- **Streaks**: consecutive active local days. The current streak counts from today, or from
  yesterday if nothing has been logged today.
- **Goals**: recorded activity only.
  - "Titles finished" counts a title when its finishing record falls in the period: a film's watch
    date, a finished run, or the last dated episode/chapter of a completed title.
  - It never uses an edit timestamp as a completion date.
  - Month goals end on the month's real last day.

## 6. Performance
The ledger is memoised per database connection. The cache key is SQLite's change counters
(`total_changes()` and `data_version`), so any write, from this connection or another, rebuilds
it. The cache is derived and always rebuildable.

On the 6,000-title synthetic library:

| Step | Time |
|---|---|
| Rebuild the ledger | ~110 ms |
| Reuse it | ~0 ms |

Numbers are in `docs/sprint03/PERFORMANCE.md`.
