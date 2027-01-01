# Sprint 03 · Visual area

Home command centre, interactive Insights, Wrapped, the week planner's time slots, and the
§1 polish items. Everything here reads your own records through the shared ledger
(`src/lib/analytics`), so Home, Insights and Wrapped always show the same numbers.
Nothing in this area writes to your history.

## Home (`src/app/page.tsx`, `src/lib/repo/home.ts`)

- A compact header replaces the old full-bleed hero. It holds a greeting and date, one line
  about what's next, **Ask** (`AskBox`), **This week**, and the year-so-far strip. Estimated
  screen hours and recorded hours are separate figures.
- One **Continue** rail mixes shows, games and reading, with the most recent first. Show cards
  still log the next episode, with Undo.
- The main column has these panels:
  - **Tonight**: today's calendar plans, then suggestions from `plan("tonight")`, then the top of
    your queue.
  - **Releases**
  - **For you**: from `recommend("for-you")`, falling back to your last saved recommendations
    run. If neither exists, it says why.
  - **Recently**, with "On this day".
- The side column has these panels:
  - **Briefing**: from `getBriefing()`. Until notifications are switched on, it explains how.
  - **Last 14 days**: a pulse chart from the ledger.
  - **Progress**: this period's goals.
  - **Together**: your spaces, with what's in progress and the date of the last shared mark.
- Engines that aren't ready (planner, recommendations, briefing) show a short, true empty state.
  Their results are never padded out, and cards whose origin is `sample` are dropped.
- `homeCommand(db)` is new and read-only, covered by `tests/home.test.ts`.

## Insights (`src/app/stats/page.tsx`, `src/components/stats/Explorer.tsx`, `viz/*`)

- `explore(db)` (`src/lib/analytics/explore.ts`) provides per-day and per-month series by kind,
  rating distribution, genres, completion, criteria, shared spaces, milestones and weekdays.
- **Rhythm** has three charts:
  - A year heatmap. It starts on the latest year with at least 7 active days, has year buttons,
    and lets you press Enter on a day to open the diary for it.
  - Month by month, with a switch between *Records*, *Screen time (estimated)* and *Time logged
    (recorded)*. Recorded and estimated are never stacked or added together.
  - Weekdays.
- **Taste**: ratings stacked by kind, genres with averages, completion by status, criteria averages.
- **Company**: shared marks per space, and recent milestones (spoiler milestones left out).
- **Accessibility**: every chart has a roving-tabindex keyboard model (arrows, Home/End, Enter
  follows the link), tooltips on hover and focus, a legend for two or more series, a **Table**
  toggle, and forced-colours support.
- **Colours**: each kind has a fixed chart colour, validated with the dataviz palette checker
  against the dark surface #141417. The order movie → tv → anime → game → book → manga → comic
  passes every check. The app's pastel kind colours failed that check, which is why charts use
  their own set. Magnitude uses a sequential blue ramp.

## Wrapped (`/wrapped`, `src/lib/intel/wrapped`)

- **Periods**: a year, a month, or all time (`?year=`, `?year=&month=`, `?lifetime=1`). In
  January the default is last year, if last year has records.
- **Sections**: counts, time, favourites (only titles you rated, with the rating as evidence),
  where the time went, rhythm (busiest month or day, longest streak), cinema, genres and taste
  change, characters, Together, new franchises, milestones, finishes, first and last record.
- **Time**: recorded and estimated are two separate cards plus a per-format table. Titles with
  no runtime are counted and reported as untimed; no time is made up for them.
- **Taste change** needs at least 5 titles on each side. Otherwise it says there isn't enough to
  compare.
- **Links**: every title links to its page, and every chapter links back to the diary or the
  records.
- **Motion**: sections animate in with an IntersectionObserver reveal. With reduced motion, in
  print, or when a section is already on screen, it doesn't animate.
- **Save as image**: a 1080×1350 PNG drawn locally on a canvas, so nothing is uploaded.
  - On by default: counts, time, top titles, genres, rhythm, cinema.
  - Off by default: ratings, space names, characters, franchises.
  - Notes and reviews are never included.
- `tests/wrapped.test.ts` covers boundaries (leap February, time zones), undated records counting
  only towards all time, recorded vs estimated, empty states, top titles, streaks, cinema,
  shared marks not being personal, taste thresholds, and period parsing.

## Calendar (`src/components/eco/calendar/*`, `src/lib/repo/eco/plans.ts`)

- The **week view** is a time grid in 15-minute steps. Plans are drawn by time, and overlapping
  plans are laid out side by side in lanes. There's an "Any time" row, a releases strip (only
  when the week has day-exact releases), and a read-only **You did** row of history.
- **Ways to move a plan**:
  - Drag with a mouse.
  - Long-press (350 ms), then drag, on touch.
  - Keyboard: arrows move by 15 minutes or a day, Shift moves by an hour, Enter opens the plan.
    The save is debounced.
  - Buttons in the plan editor.
  - Clicking an empty slot starts a new plan at that time.
- **Saving**: every move goes through `visual.plan.schedule`, which calls `schedulePlan`. It runs
  in a transaction and touches only `plan_event`; moving a plan keeps its id.
  - Scheduling the same title twice on a day, overlapping or untimed, is refused with
    `needs_confirmation` until you confirm.
  - Overlaps with other plans are allowed but reported.
  - A plan on a past day says it is still only a plan and your history is unchanged.
  - Every save has Undo.
- **Release certainty**: releases are marked *confirmed* (exact day), *range* (month, quarter or
  year) or *uncertain* (no date, TBA, delayed or cancelled). Each has its own style and label,
  and there's a legend.
- **Approved plans**: plans created by an applied assistant proposal carry an "Approved
  suggestion" badge (`approvedPlanIds`).
- **Suggestions** in the week view come from `plan("week")`; sample cards are filtered out. Until
  the planner has enough to go on, the panel shows an empty state.
- **Readability**: month cells clamp titles to two lines; the timeline has wider columns,
  wrapping labels, a keyboard-scrollable region, and year labels.
- `tests/calendar-slots.test.ts` covers slot maths, lanes, conflicts, duplicates, nudging,
  visible hours, `schedulePlan` (create, duplicate refusal, force, overlaps, move keeps id,
  reviews untouched), strict action arguments, and approved-plan detection.

## Polish

- **Tablet title pages (641–899 px)**: the poster sits beside the title block instead of above a
  full-width stack.
- **Terminology**: kind-neutral wording in shared places:
  - Library sort: "Latest activity" / "Earliest activity".
  - "Shared with" replaces "Watched with" in the people picker, bulk bar and library filter.
  - "People you share with"; "Your year"; "Decades you return to"; "When you watch, play and read".
  - The Insights headline reads "Screen time · films & shows".
  - Movie-only fields ("Watched on", "Where you watched it", theater) keep movie words, because
    they only appear for films.
- **Phone**:
  - The year strip scrolls sideways instead of wrapping into a tall block.
  - Continue cards take 86% of the width.
  - Recent activity shows five items.
  - The week view becomes one day at a time, with day tabs.

## Not done / known gaps

- The planner, recommendations and notifications engines belong to other areas. Until they
  return `ok`, Home and the week view show their empty states.
- When some kinds are missing from a stacked bar, two colours that aren't neighbours in the
  palette can end up side by side. The 2 px gaps, legend, tooltip and table keep them readable.
