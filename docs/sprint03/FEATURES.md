# Sprint 03 feature inventory

Status key: ✅ built and tested · ◐ built with a noted limitation (see `REPORT.md` → Limitations).

## §1 Remediation
- ✅ **Pre-migration backups are verified exactly:** identical schema, a content digest for every
  table, and a foreign-key check. Retention only prunes after the new copy is verified. A failed
  migration leaves records unchanged.
- ✅ **Exact Undo for every deletion** (server-side snapshot, conflict-aware, idempotent). It covers:
  - services and their access links;
  - franchises and members;
  - spaces and space items;
  - lists and list items;
  - boards, releases, criteria, characters, runs, units and rewatches.

  Restored items return to their original positions.
- ✅ **One analytics foundation:**
  - period vs lifetime kept separate;
  - rewatches counted in runtime;
  - no double counting of shared marks or sessions;
  - corrected dates respected;
  - invalid dates reported as undated;
  - a configurable time zone;
  - estimated time always labelled;
  - used by Home, Insights, Goals, Wrapped and the Assistant.
- ✅ **Next/PostCSS advisory** fixed without a major upgrade; `npm audit` is clean.
- ✅ **Character spoiler detection** uses contiguous progress, is conservative when order is
  uncertain, and treats the protagonist as harmless.
- ✅ **Layout fixes:**
  - tablet title-page layout;
  - calendar readability (two-line month cells);
  - timeline labels no longer truncated.
- ✅ **Terminology review:** "Shared with" and "Latest activity" replace movie-only wording, and
  "Played together" is used for games.
- ✅ **Honest unavailable, unconfigured, cached and sample states** are kept.

## §2 Assistant
- ✅ **Where it lives:**
  - the `/assistant` page;
  - "Ask the Assistant" in the Ctrl+K palette;
  - contextual Ask boxes on Home, title pages, Queue and Together.
- ✅ **19 question kinds,** including:
  - tonight; with a partner; closest to finishing; abandoned games;
  - finish within a time budget; trip; favourites by year; top characters;
  - genres genuinely enjoyed; franchises to revisit; before a release;
  - subscription value; taste change; monthly priorities;
  - decide between titles; never rated; stats; title lookup.
- ✅ **What an answer contains:**
  - a direct answer;
  - title cards with artwork;
  - evidence and stats;
  - "From your records" kept apart from "Interpretation";
  - links and follow-ups.
- ✅ **Safe by design:**
  - read-only;
  - proposals with exact preview, confirmation, idempotency and undo;
  - forbidden actions refused;
  - works with no API key;
  - optional external model off by default, used only for routing.

## §3 Entertainment DNA — ✅
- **Covers** formats, genres, themes, franchises, creators, periods, characters, rating
  distribution, criteria, rewatches, solo vs shared, and habits.
- **Shows** evolution by year.
- **Keeps distinct** enjoyment, frequency, completion and confidence, each with its evidence.
- **Corrections** never alter history.

## §4 Recommendations — ✅
- **Ten modes,** each with reasons.
- **Feedback** (interested, not interested, already experienced, less like this, save, dismiss)
  changes results and can be undone.
- **Adaptations** are related, never duplicates.
- **Library picks** work offline, and catalogue items are labelled.

## §5 Planner — ◐
- **Eleven modes.**
- **Durations** are labelled verified, your estimate, assumed or unknown. Game and book lengths are
  never invented.
- **Approve** creates calendar plans: idempotent, no duplicates, undoable.
- ◐ **Limitation:** it doesn't yet avoid days already full of plans.

## §6 Ranking Arena — ✅
- **Subjects:** all kinds plus characters, seasons, episodes, arcs, chapters and franchises.
- **Controls:** left, right, tie, skip, undo, redo and compare again, with filters and scopes.
- **Model:** Bradley–Terry with a 95% range and informative pair selection.
- **Leaderboards** show tiers, movement and history.
- **Apply to a board:** preview, confirm, undo. It never touches star ratings.

## §7 Wrapped — ✅
- **Periods:** year, month and lifetime.
- **Time:** recorded and estimated kept separate.
- **Favourites:** rated titles only, each linking back to its record.
- **Taste change:** shown only when there are enough records on both sides.
- **Motion:** honours reduced-motion settings.
- **Image export:** private by default (no notes, opt-in fields).

## §8 Services — ✅
- **Spend** shown per currency; combined only with rates you configure.
- **Renewals,** owned vs subscription, and queued titles available on each service.
- **Usage** counts only valid recorded relationships.
- **Cost per recorded hour** appears only when that relationship exists.
- **Wording:** "missing records ≠ unused". Suggestions only.

## §9 Together — ✅
- **Covers:** what's next, continue together, shared calendar, favourites, recent activity, mutual
  interest (explicit signals only), collaborative rankings, retrospectives and availability slots.
- **Never** infers the other person's taste.
- **Shared progress** stays separate.

## §10 Proactive — ◐
- **Settings:** opt-in inbox and bell; categories, daily or weekly frequency, snooze, dismiss with
  undo, quiet hours and your time zone.
- **Reliability:** de-duplication, job health and clear sources.
- **Safety:** respects `DATA_FREEZE` and `BACKGROUND_JOBS`. No external channels.
- ◐ **Limitation:** while the freeze is on (the default), new notifications only arrive when you
  press "Check now".

## §11 Spoiler Shield — ✅
- **Applied across** character lists, the Assistant, Arena entities and recommendations.
- **Uses** contiguous progress; adaptations are handled independently.

## §12 Premium visual — ✅
- **Home command centre** with a compact header.
- **Interactive Insights charts:**
  - a heatmap;
  - monthly records, estimated time and recorded time;
  - distributions and completion;
  - criteria, genres and shared activity;
  - each with keyboard, tooltip and table alternatives.
- **Mobile and tablet** layouts checked at 390, 820 and 1024 px.

## §13 Calendar — ✅
- **Week time grid** with 15-minute slots. Move plans by drag, long-press, keyboard or the plan
  editor.
- **Overlapping plans** sit side by side.
- **Release dates** are marked confirmed, range or uncertain.
- **Approved suggestions** get a badge.
- **Layers:** releases, plans and history stay separate.
- **Safety:** a duplicate plan needs confirmation, and history is never edited.

## §14 Performance — ✅
- **Synthetic library:** 6,000 titles, with every area measured.
- **Memoised ledger.**
- **Time-zone conversion** made fast and exact.
- See `SECURITY_AND_PERFORMANCE.md`.
