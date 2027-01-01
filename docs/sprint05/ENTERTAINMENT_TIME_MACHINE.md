# Entertainment Time Machine

Routes: `/history` (timeline and period profile), `/history/compare` (two periods side by side). Owner only.
Code: `src/lib/s5/history/` (timeline.ts, profile.ts, snapshot.ts, hooks.ts, record.ts), actions in `src/lib/intel/actions/s5-history.ts` (`history.*`), UI in `src/app/history/` and `src/components/s5/history/`, styles in `src/app/area5-history.css`.

## The one rule: recorded dates only

The Time Machine never invents history. Every entry comes from a date that is stored in an existing record and links back to that record. If a date was never stored, the event is not shown. An empty period means *nothing was recorded*, not *nothing happened*, and the page says that.

### Sources, oldest data first

| Entry | Comes from | Label |
| --- | --- | --- |
| Watched a film / episodes / chapters / play sessions | The activity ledger (`src/lib/analytics/ledger.ts`, the same one Insights and Wrapped use), grouped per title per day | recorded |
| Finished a title | ledger `finish` entries (review `watched_on`) | recorded |
| Started a title | first recorded activity for that title | derived: "first recorded, may have started earlier" |
| Completed a season or cour | the date of its last watched episode | derived: "dated by its last episode" |
| Started a playthrough / read | `run.started_on` | recorded |
| Episode rewatches, episode reviews | `episode_rewatch`, `episode_review` | recorded |
| Rating, status, favourite, rank, character changes | `history_event` (new in Sprint 05, prospective) | recorded / correction / retrospective / import / sync |
| Rating Lab changes | `rating_history` (kept since Sprint 04) | recorded |
| Awards finalised, Hall of Fame, arena picks, tournaments, drafts | their own tables / history events | recorded |
| Memories | `memory.on_day` with its precision (day / month / year / approximate) | recorded, or retrospective if written more than a day later |
| Moments | `moment.created_at` | recorded; titles hidden when the Spoiler Shield would hide them |
| Journal entries, achievements, milestones, completed goals | their own dated columns | recorded |

### Accuracy labels

- **Recorded**: stored at the time it happened.
- **Derived**: worked out from recorded data (for example, a season's completion date is its last episode's date). The label says how.
- **Correction**: a change you entered later to fix an earlier record. Shown on the day it applies to, with "later correction".
- **Retrospective**: something you added afterwards about the past (for example, "I first watched this in 2010"). Shown with the date you entered it. `history.retrospective` always stores `source = retrospective`; there's no way to store a retrospective note as if it had been recorded at the time.
- **Rating as of now**: a title's current rating. Before Sprint 05 ratings weren't versioned, so a 2022 watch shows today's rating labelled *as of now*, never back-dated as "what you thought in 2022". When a rating was actually recorded in a period (a rewatch rating, Rating Lab history or a Sprint 05 change), the page shows "rated X★ then".
- **Not recorded before <date>**: the coverage panel states when dated records begin and from when changes are tracked (the first `history_event`). Periods before that are *unknown*.

## Zoom and navigation

Day, week (Monday start), month, year, custom range and lifetime. Earlier / Today / Later step by the zoom unit. Group chips: everything, watching, reading, gaming, milestones, opinions, memories, awards & rankings. The activity histogram links each bar to its day, month or year. Results are paginated (60 per page); only the page being shown is built.

## Historical profile

For any period (`periodProfile`): titles and activity, defining titles (most activity, then rating), breakdown by format, franchises, genres (using the Taste DNA library model, not a second scoring system), anime by format (TV, film, OVA… from `media_detail.subtype` / catalog), ratings recorded in the period vs today's ratings of those titles (kept apart), milestones, memories, and "not recorded before".

- **This time in past years**: a week either side of today in each of the last three years.
- **How your taste moved** (`tasteEvolution`): titles, active days and top genres per year; rising and falling genres (last 12 months vs the 12 before, needs five titles in each); emerging franchises; busiest and quietest months; habit changes; rating generosity over time (uses recorded ratings if there are enough, otherwise says it's based on current ratings).
- **Compare periods** (`comparePeriods`, `/history/compare`): both columns built with the same rules; genre shifts, format shifts, shared titles, and notes when either period is thin.
- **Franchise timeline** (`franchiseTimeline`): first recorded day, busiest month, activity by year, first high rating in the franchise. Used by franchise intelligence.

## Recording history from now on

`recordHistory()` (`src/lib/s5/history/record.ts`) appends to `history_event`. It never throws (a history failure never blocks the real save) and skips identical before/after values. Hooks (`src/lib/s5/history/hooks.ts`) were added to existing write paths with minimal, additive edits:

| Write path | Records |
| --- | --- |
| `updateMedia` and bulk status / feature / unfeature (`src/lib/repo/media.ts`) | rating_changed, status_changed, started, completed, favourite_added/removed, review_edited |
| Adding a title from the UI (`POST /api/media`) | the initial rating/status, noted "added to library" (imports that create titles directly do not record) |
| Rewatches (`src/lib/repo/rewatches.ts`) | rewatch_logged at the rewatch date; rating changes "after a rewatch" |
| Runs (`src/lib/repo/eco/runs.ts`) | status when a run starts or its status changes |
| Automatic status from episode activity (`src/lib/repo/autoStatus.ts`) | status_changed / completed, noted "automatic" |
| Characters (`src/lib/repo/eco/ratings.ts`, `src/lib/s4/depth/characters.ts`) | character_rated, favourite_added/removed |
| Top lists and boards (`src/lib/repo/rankings.ts`, `src/lib/repo/boards.ts`) | rank_changed within the top 25 |
| Award ceremonies (`src/lib/s4/depth/awards.ts`) | award_finalized |
| Drafts and tournaments (play area) | draft_completed, tournament_completed (linked to `/arena/drafts/<id>`, `/arena/tournaments/<id>`; shown without a link if since deleted) |

Nothing is backfilled. History before Sprint 05 comes only from the dated records listed above.

## Monthly taste snapshots

`taste_snapshot` stores, once per month, what was true then: top titles, favourite characters, top ranks, strongest genres, counts.

- Prospective only: the only month that can be written is the current one (`INSERT OR IGNORE`, one per month). Past months are never filled in.
- Taken when the Time Machine is opened, unless `BACKGROUND_JOBS=off` **or** the data freeze is on (`DATA_FREEZE`, on by default). No timer or job.
- "Take this month's snapshot" (`history.snapshotNow`) is an explicit user action, so it works during the freeze; it still only writes the current month.

## Spoilers

Moments are checked with the same `visibleMask` rule as the Moments page (`positionsRevealed` underneath); a hidden moment shows as "Saved a moment (hidden: beyond your progress)" with no title or link. Characters in franchise insights use `characterVisibility`. Nothing hidden is sent to the browser.

## Performance

Measured on a copy of the 6,002-title rehearsal library (migrated to v35 on open; the original file was never opened), production build, `next start`, full page response time with curl, five requests each (the first includes building the activity ledger once):

| Page | Requests (seconds) |
| --- | --- |
| `/history` (month) | 0.89 (first), 0.40, 0.25, 0.21, 0.19 |
| `/history?zoom=week` | 0.23, 0.26, 0.19, 0.21, 0.22 |
| `/history?zoom=year` | 0.16, 0.12, 0.13, 0.15, 0.15 |
| `/history?zoom=lifetime` | 0.38, 0.30, 0.27, 0.25, 0.26 |
| `/history/compare` | 0.11, 0.10, 0.09, 0.09, 0.08 |
| `/insights/ratings` | 0.20, 0.13, 0.12, 0.14, 0.12 |

How: each source is queried with date bounds (±1 day for time zones); entries are built cheaply, then titles, posters and moment spoiler checks are resolved only for the page shown; the library and the forecast model are memoised per connection, keyed by SQLite's change counters (any write invalidates them), like the activity ledger.

## Links for the UX area

- Navigation: `/history` (Time Machine), `/history/compare`, `/insights/ratings`. The pages use `Shell active="stats"`.
- Journal entries link to `/journal?entry=<id>` (assumed route for the journal area).
