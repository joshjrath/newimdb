# Entertainment ecosystem: data model and layers (Sprint 02)

The capability registry (`src/lib/media/kinds.ts`) says what each kind can do. Every screen asks it
instead of testing `type === "movie"`. Storage follows the same idea: each kind keeps progress in the
unit that is true for it, and nothing is converted into another kind's unit.

## Layers

| Layer | Where | Notes |
|---|---|---|
| Schema & migrations | `src/lib/db.ts` (v26 rebuild, v27 additive) | fail-closed: verified snapshot first |
| Repositories | `src/lib/repo/eco/*.ts` | one file per area; pure functions over a `Database` |
| Actions | `src/lib/eco/actions.ts` | zod-validated name → function map; one owner-only route `POST /api/eco` |
| Catalogue providers | `src/lib/providers/catalog/*` | adapters with cache, rate limit, retry, timeout, attribution, states |
| Backup | `src/lib/repo/backup.ts`, `src/lib/repo/ecoBackup.ts` | JSON v3 with stable references |
| UI | `src/components/eco/**`, department pages | client calls `eco(action, args)` then refreshes |

Every mutating action that can destroy or overwrite returns the *before* state, and the matching
`*.restore` action puts it back exactly (same uid, same timestamps). The UI offers Undo with it.

## Model by area

**Works and editions.** `media` stays the work (the thing you rate). `media_detail` holds per-kind
facts (series, publication status, totals, multiplayer). `edition` is a concrete format (hardcover,
ebook, audiobook, a platform release, a collected volume) with its own pages or minutes.
`media_access` records how you have it: owned, subscription, library, borrowed, shared, free —
ownership and subscription access are different rows, never one flag.

**Runs and sessions.** `run` is one playthrough/read-through (rereads and replays are new runs, numbered).
It carries the position (page, minutes, percent), an optional edition, the outcome (in progress, paused,
finished main story, 100%, abandoned) and `completion_level`. `activity_session` is a dated stretch of
time (timer or hand-logged) linked to a run. **Playtime is the sum of recorded sessions; completion % is
set by you** — they are never derived from each other. A running timer is a session with no end; only one per title.

**Milestones.** Game chapters, bosses, DLC and achievements, optionally spoiler-marked.

**Reading units.** `reading_unit` holds volumes, chapters, issues and collected editions with a
continuity label ("2019 relaunch" is a separate run of issue numbers), a numeric `sort_key`, and an
`order_certain` flag for uncertain reading order (e.g. chapter 12.5). `reading_mark` stores read /
skipped state, a half-star rating and favourite per unit; `collected_issue` lists the issues inside a
collected edition. Progress is counted per unit kind — chapters and issues are never added together.

**Ratings.** The overall rating stays `review.rating` on the 0.5–5 scale, unchanged. Optional
`rating_criterion` (built-ins per kind plus your own, with weights) and `criterion_score` give a
*criteria average* that is shown beside the overall rating and never overrides it. `character` and
`character_role` (per title, with first appearance for spoiler safety) have their own favourite and
rating. `board_entry` powers ranking boards for characters, seasons, episodes, arcs, chapters/issues,
franchises and runs.

**Franchises and relations.** `media_relation` links titles (sequel, prequel, adaptation, spin-off,
remake, same universe…). Provider relations can be hidden (kept, not deleted); your own relations win
and can be deleted. `franchise` / `franchise_member` group titles across kinds with your own order.
**A book and its film are related works, never duplicates:** merges across format families are refused.

**Queue and planning.** `queue_item` (lanes: up next, high, normal, someday; optional shared space).
`plan_event` is *your intention* (a date, optional time and length). `release_event` is *official* and
has a precision (day, month, quarter, year, unknown) and a status (scheduled, delayed, released, TBA,
cancelled); a moved date keeps the previous date. What you *actually did* comes from the diary.
These three are kept separate everywhere, including the calendar and ICS export.

**Together.** `space` / `space_member` / `space_item` are private shared spaces (people, not accounts).
`shared_episode`, `shared_unit` and `shared_rating` record shared progress *separately* from your
personal marks. Old watched-with history is only imported per title, when you preview and confirm it,
and it keeps the original timestamps.

**Services.** `service` (cost in its own currency, billing period, renewal date, trial/active/paused/
cancelled, access kind) and `availability` (where a title can be watched/played/read, with the date it
was verified). Monthly cost is summed per currency, never across currencies. The app never buys,
cancels, renews or contacts a service.

**Diary.** A read-only union over every dated record (film watches, rewatches, episodes, sessions, units,
finishes, milestones), so nothing is stored twice and nothing is double counted. `activity_edit` records
date corrections: the original timestamp is kept and any correction can be reverted.

**Preferences.** `saved_filter`, `goal` (measured from recorded activity only), `app_setting`
(spoiler shield, blurred synopses, week start, region, reduced motion).

**Jobs and cache.** `job_run` (status, retries, last error per job run) and `provider_cache`.

## Insights rules

- Each kind reports in its own unit (films, episodes, hours played, pages, chapters, issues).
- Time is split into **recorded** (sessions, timers) and **estimated** (runtime × count), labelled.
- Units that aren't comparable are never added into one total.
