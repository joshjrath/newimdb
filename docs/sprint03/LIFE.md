# Sprint 03 — Life area: Planner, Services, Together, Notifications

Everything here reads your records and suggests. The only writes are ones you make yourself
(approving a plan, saving an estimate/rate/slot/preference, reading or dismissing a notification),
plus the opt-in notifications job. No new migrations: it uses the migration-29 tables
`duration_estimate`, `currency_rate`, `notification` and `together_slot`, and `app_setting` keys `notify.*`.

## §5 Planner (`src/lib/intel/planner`)

`plan(mode, opts, db)` → `LifePlan` (a `PlanSuggestion` plus per-step `on`, `startTime`, `kind`,
`spaceId`, and `range`/`basis`). Modes: tonight, short-break, long-session, weekend, week, month,
vacation (from/to), backlog, catch-up (release), franchise (saved order), together (space).

- **Candidates**: your queue (lane order), titles in progress, and for backlog your plan-to and on-hold
  lists. Together uses the space's lists and shared queue with **shared** progress only.
- **Durations** (`duration.ts`), always labelled:
  `verified` (runtime on record: film, or one episode), `user` (your `duration_estimate`),
  `assumed` (typical screen length: film 110, TV ep 40, anime ep 24), `unknown`.
  Games, books, manga and comics never get an assumed length. Without your estimate they appear as an
  open session ("no length on record") that uses no budget and gets only the time left over.
- **Composition**: timed pieces first (up to N episodes per title per day, finishing a show when the last
  1–2 episodes fit), then open sessions; within a day, episodes come before the film ("1 episode, then the film").
  Multi-day modes continue where the previous day stopped. Franchise and catch-up keep strict order and stop
  at a title with no known length. Catch-up paces what's left before a day-precision release; a month/year
  date is never turned into a day (steps stay unscheduled).
- **Spoilers**: steps name episodes by season/number only; episode titles never appear.
- **Approval** (`approve.ts`): `approvePlan` calls `createPlan` (plans repo, unchanged) once per step.
  Idempotent: a plan with the same title, day, target and space is skipped ("already on your calendar"),
  also within one request. `unapprovePlan` removes only plans it created that you haven't changed since,
  via `deleteManyUndoable`, so the undo is itself undoable.
- UI: `PlannerPanel` + `PlanResult` on /queue (replaces the old "tonight" panel; Travel and Backlog stay),
  with `<AskBox context={{kind:"queue"}} />`. "Add my estimate" on open sessions saves a `duration_estimate` (Undo restores it exactly).

## §8 Services intelligence (`src/lib/intel/services`)

`servicesInsight(db)` → `LifeServicesInsight`:
- Monthly and annual spend **per currency** (active and trial only). `combined` only when there are several
  currencies **and** every one has a rate (`currency_rate`, all rates share one base). Never a partial sum; a
  service with no currency can never be combined.
- Renewals (30 days) and renewal dates that have passed; subscription/owned/shared/free counts; titles owned.
- **Usage = recorded time only**: finished `activity_session` rows with a duration, for titles linked to
  **exactly one** service via `media_access`, inside the access `since`/`until` dates, last 90 days. Titles
  linked to several services are counted as "not attributed". Cost per recorded hour only when both a recurring
  cost and attributed time exist. The wording everywhere: "Missing records ≠ unused".
- Queued or in-progress titles on each service: from your access records, or provider availability (with its check date).
- Suggestions are text only. There is no cancel, renew, buy or subscribe action anywhere (a test checks the action registry).
- UI: `ServicesIntel` under the existing board on /services, with the exchange-rate editor (save/remove, both undoable).

## §9 Together intelligence (`src/lib/intel/together`)

`togetherInsight(spaceId, db)` → `TogetherInsight` (or `{state:"unavailable"}`): next session (a together
plan), continue together, shared calendar (space plans + releases, 30 days), recent shared activity,
mutual interest, collaborative rankings (`shared_rating`: the "together" rating and per-member ratings you
entered), shared favourites, retrospectives of finished titles, availability slots (`together_slot`).
- Never infers anyone's preferences from co-watching: mutual interest needs explicit signals only
  (ratings you entered for 2+ members all ≥ 4, or a planned title also on your own queue), each labelled.
- Shared progress stays separate; nothing here syncs it to personal records. Your own rating is shown
  beside the together rating, never merged.
- UI: `TogetherIntel` under `SpaceDetail` on /together/[id], with `<AskBox context={{kind:"together", spaceId}} />`.

## §10 Notifications and briefing (`src/lib/intel/notify`)

- Opt-in: `notify.enabled` is false by default; `unreadCount` is 0 and the bell is hidden while off.
- Preferences (`prefs.ts`, client-safe constants in `categories.ts`): categories (plan, release, renewal,
  together, stalled, briefing), briefing daily/weekly (first day of your week), quiet hours (over midnight
  supported; same start and end = none), renewal window. Time zone from `timeZoneOf(db)`.
- `generateNotifications({trigger})` inserts with `INSERT OR IGNORE` on the UNIQUE `dedup_key`
  (e.g. `renewal:<id>:<date>`, `plan:<id>:<day>`, `release:<id>:<date>`, `stalled:<id>:<last activity>`,
  `briefing:<freq>:<day>`). Dismissed notifications are kept, so they never come back.
  Every notification carries `sources`. Release notices never show episode titles.
- Background job `notifications` (in `JOBS`, non-destructive; registered from `registerSteps` in
  `src/lib/episodes/sync.ts` via `registerNotificationJob`): writes nothing when `DATA_FREEZE` is on
  (the default), when `BACKGROUND_JOBS=off`, in quiet hours, or while notifications are off. Health and
  retry come from `job_run` (Data health → Run now). "Check now" in the inbox is a manual action and works
  under the freeze (only if you've opted in).
- `getBriefing(db)` is read-only (today's plans, releases in 2 days for titles you follow, renewals, your
  usual time together, stalled titles, and a tonight idea only if nothing is planned today). Returns null when
  there's nothing to say.
- Inbox /notifications: read/unread, snooze (1 day/1 week), dismiss/restore, mark all read, all with exact Undo.
  No email, SMS or push.
- `NotificationBell` (server, props-free) in the top bar; `NotificationSettings` (server → client form) in Settings.

## Actions (`src/lib/intel/actions/life.ts`)

planner.plan / approve / unapprove / estimate / estimateRestore; services.insight / rate / rateRestore /
rateRemove; together.insight / slotAdd / slotRemove; notify.prefs / list / update / restore / readAll / check / briefing.
All strict zod schemas.

## Tests

`tests/planner.test.ts`, `tests/services.test.ts`, `tests/together.test.ts`, `tests/notify.test.ts`:
durations and budget, no invented game/book lengths, approve idempotent and undo, currencies never summed
without a rate, cost per hour only with a valid relation and access dates, shared vs personal isolation (and
the ledger), no inferred preferences, slots, notification dedup, freeze and BACKGROUND_JOBS, quiet hours in
a time zone, snooze/undo. `e2e/life.test.mjs` is written but not run (needs a production build).

## Known gaps

- Briefing delivery uses the 15-minute job tick; with the data freeze on (default) only "Check now" adds notifications.
- The planner doesn't yet avoid days already full on your calendar, and single-day modes plan for today only (vacation takes dates).
- Per-member ratings can be entered from the Together insights form; editing them reuses the existing `space.rating` action.
- Usage attribution ignores film/episode watches (no recorded duration) by design.
