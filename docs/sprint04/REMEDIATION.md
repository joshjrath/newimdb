# Sprint 04 remediation (milestone A)

Fixes to Sprint 03 behaviour. Fictional data in all tests; no migrations (schema 30–33 as given).

## 1. Spoilers, server-side
See [SPOILER_ARCHITECTURE.md](SPOILER_ARCHITECTURE.md). Tests: `tests/s4-remed-spoilers.test.ts`.

## 2. Recently deleted (`/studio/recently-deleted`)
- Lists `undo_entry` rows: what was deleted, when, how many rows, and until when it can be
  restored. Linked from the Studio header.
- **Retention: 14 days** (`UNDO_DAYS`). New entries store `entity`, `entity_id`, `expires_at`.
  Older entries are *derived* for display (from the snapshot and `created_at + 14 days`) and are
  never rewritten.
- **Check** (`recovery.preview`) runs the restore in a transaction that always rolls back.
  **Restore** (`recovery.restore`) puts rows back with their original ids, order and timestamps;
  if something now occupies an id or unique key it refuses and says what, never overwriting.
- Actions: `recovery.list {offset?, includeRestored?}`, `recovery.preview {token}`,
  `recovery.restore {token}`. Tests: `tests/s4-remed-recovery.test.ts`.

## 3. Assistant
- Follow-ups continue the previous turn ("what about anime?", "and last year?", "the second one").
- Flexible phrasing ("I'm bored", "compare A and B", "A vs B").
- Title references match aliases, original titles, a missing "the" and small typos; what was heard
  is reported.
- New answers: moments, memories (date precision as recorded), awards (only winners you chose),
  Hall of Fame, wiki, saved comparisons; all spoiler-guarded.
- Saved comparisons: `savedCompare.save/list/remove` (app_setting `assistant.comparisons`, ≤ 30).
  The `assistant.*` action set is unchanged.
- LLM routing: the page says when an external router is enabled and that answers are computed
  locally. Tests: `tests/s4-remed-assistant.test.ts`.

## 4. Planner
- Free time in `planner.availability` (app_setting): working days/hours, leisure window per
  weekday, optional daily limit; "Your free time" on the Queue page; undoable. Actions
  `planner.availability`, `planner.setAvailability`, `planner.restoreAvailability`.
- Plans use only free leisure time (confirmed plans use time up; today only what's ahead), with
  start times; a title already planned that day isn't suggested again.
- Durations stay labelled (verified / your estimate / assumed / unknown).
- Approval is the only write: refuses past days, never duplicates, reports clashes with working
  hours or other timed plans for you to confirm ("Add anyway" = `force`, "Add without a time",
  "Skip"). Tests: `tests/s4-remed-planner.test.ts`.

## 5. Notifications and jobs
- Job classes: `metadata`, `notify` (opt-in, inbox-only), `maintenance` (edits records).
- `BACKGROUND_JOBS=off` stops everything; `DATA_FREEZE` (default on) stops maintenance, and the
  notification job unless you allow it during the freeze (`notify.duringFreeze`, default off).
  Allowing it never enables maintenance. Each job's switch still applies.
- `listJobs()` returns `blockedBy` reasons, shown in Studio's jobs table and notification
  settings. Tests: `tests/s4-remed-notify.test.ts`.

## 6. Analytics consistency
- `timeSplit()` (`src/lib/analytics/facts.ts`) defines **recorded**, **estimated**, **planned**
  (future, not-done calendar minutes; untimed plans counted apart) and **unknown** (records with no
  knowable length). Never summed; `doneMin` = recorded + estimated, labelled, for ranking.
- `summarize()` takes totals from it; Home, Insights, DNA, Wrapped and the Assistant agree.
  `libraryTime(range)` is the DB entry point. Test: `tests/s4-remed-analytics.test.ts`.
