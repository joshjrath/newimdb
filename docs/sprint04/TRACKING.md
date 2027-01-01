# Sprint 04: tracking (games, reading, Collection Room, challenges, Home, Quick Capture)

Spec sections: §9 games, §10 reading and other formats, §13 Collection Room, §14 Challenges, §15 custom Home and Quick Capture, §20 Home/Discover visuals.
This work uses migrations 30–33 only. It adds no new tables and no new top-level kind.

## Code map

| Concern | Repo (server) | Actions | UI |
|---|---|---|---|
| Games | `src/lib/s4/track/games.ts`, `templates.ts` | `game.*` in `src/lib/intel/actions/s4-track.ts` | `/games`, `components/s4/track/GameTracker.tsx` |
| Reading and formats | `src/lib/s4/track/reading.ts` | `reading.subtype`, `reading.summary` | `/reading`, `ReadingDetail.tsx` |
| Collection Room | `src/lib/s4/track/collection.ts` | `collection.list/own/ownUpdate/ownRestore/ownRemove/acquire/totals` | `/collection`, `CollectionRoom.tsx`, `OwnershipPanel.tsx` |
| Challenges | `src/lib/s4/track/challenges.ts` | `challenge.list/create/update/restore/state/remind` | `/challenges`, `ChallengesBoard.tsx`, Home "Goals & challenges" |
| Home layout | `src/lib/s4/track/homeLayout.ts` | `home.layout/layoutSet/layoutReset` in `s4-home.ts` | `src/app/page.tsx`, `components/s4/home/HomeCustomizer.tsx` |
| Quick Capture | `src/lib/s4/track/capture.ts` | `capture.*` in `s4-home.ts` | `components/s4/capture/QuickCapture.tsx`, `sendCapture.ts` |
| Discover visuals | (none; the same results are reused) | (none) | `components/s4/home/PickShelf.tsx` on `/recommended` |

`TrackTitlePanels` shows the game tracker for games and reading details for reading kinds and visual novels. On every title it also shows "In your collection".

## Games (§9)

- **Facts are kept separate and are never derived from each other:**
  - completion % that you set on a playthrough (`run.percent`)
  - recorded time (sessions only)
  - main story status
  - optional-content %
  - achievements: counted from ticked achievement items if there are any, otherwise from the counts on the playthrough
  - DLC done/total

  Playtime is **never** estimated from a percentage. A test checks that a game at 80% with no sessions shows 0 recorded minutes.
- **Game items** (`game_item`): quests, missions, chapters, bosses, achievements, DLC, endings, routes, mods, collectibles and other. Each item has a done flag, optional/spoiler flags, a sort order and a note.
  - Edits use `updatedAt` for stale-write detection. A stale edit returns a conflict and does not overwrite anything.
  - Delete is exact-undoable.
- **Boss ranking** uses `subject_rating` with subject `game_item`. Each rating is also appended to `rating_history`. The ranking uses only your own ratings.
- **Spoilers:** an item marked spoiler that is not done has its title and note removed *on the server* when the spoiler shield is on. It is shown as "Hidden" until you tick it or press *Reveal*. Boss rankings follow the same rule.
- **Playthroughs** (`run` + `run_detail`): platform, edition, difficulty, mode, multiplayer/shared session, ending, route, replay flag, main-story status, optional %, achievements done/total.
- **Tracking templates** are stored in `media_detail.track_template`. The keys are `rpg`, `open-world`, `linear`, `roguelike`, `live-service`, `sports`, `puzzle`, `visual-novel` and `general`. A template only decides which item kinds are shown first. No data is hidden or removed. A game with subtype `visual_novel` defaults to the `visual-novel` template.
- **Platform ownership and editions** use the Collection Room: one copy per platform or edition.

## Reading and other formats (§10): subtype mapping

A title keeps its stored `media.type`. The format is an optional `media_detail.subtype`. Setting it never changes the kind, and every change is audited.

| Kind (`media.type`) | Subtypes |
|---|---|
| book | novel, nonfiction, audiobook, light_novel, poetry, short_stories |
| manga | manga, manhwa, manhua, webtoon, light_novel |
| comic | comic, graphic_novel, webcomic, webtoon |
| game | game, visual_novel |
| tv | series, western_animation, documentary_series, podcast, live_event |
| movie | film, documentary, concert, theatre, live_event |
| anime | anime |

- **Listening formats** (audiobook, podcast) report *listening minutes* from recorded sessions, not pages.
- **Units:**
  - Volumes, chapters and issues come from the existing segment/unit tables. "Units read" uses the finest tracked kind, so a title tracked in both volumes and chapters is not counted twice.
  - Pages come from recorded sessions only.
- **Also shown:** rereads (from rewatch), credits (the `credit` table, excluding character roles), and adaptation progress from `adaptation_map` in both directions, with its precision label (exact/approx/…).
- **Editions, collected editions, reading order and sessions** reuse the existing edition, list and session systems. There is no parallel store.

## Collection Room (§13)

- **Storage:** an owned copy is a `media_access` row with `access = 'owned'`, plus `condition`, `price_cents`, `currency`, `acquired_on`, `wishlist`, `collector` and `shelf`.
- **Copies:** a title can have any number of copies, each with its own edition, platform, condition, shelf and price. The review and rating stay on the title: one review however many copies you own.
- **Totals** come **only from prices you entered**. They are summed per currency with no conversion and no valuation. The UI says how many copies have a price.
- **Wishlist → "Got it"** turns a wishlist entry into an owned copy. It does **not** invent a purchase date. The date is stored only if you enter one.
- **Views:** shelves, poster wall, grid and list. They are selected by URL (`?view=`), along with scope (owned / wishlist / subscriptions & loans / everything), shelf, platform, search and pagination.
- **Undo:** removing a copy returns an exact undo token. Edits return a before/after pair for undo.

## Challenges (§14)

- **Storage:** challenges extend the `goal` table through the new columns `kind`, `title`, `ref`, `starts_on`, `ends_on`, `completed_at`, `archived_at` and `note`.
  - Challenge rows use `period = 'year'` and `period_key = 'c:<uuid>'`, so they never collide with the UNIQUE(metric, period, period_key) constraint on period goals.
  - `listGoals` now returns only `kind = 'metric'` rows, so existing goals behave exactly as before. A test checks this.
- **Kinds:**
  - `range`: any goal metric between two dates.
  - `kind_count`: finish N titles of one kind, with an optional window.
  - `collection`: work through a list (`ref = list:<id>[:all]`). With `:all`, the target follows the list as it grows.
  - `franchise`: work through a franchise (`ref = franchise:<uid>[:all]`).
- **Progress** comes from recorded finishes in the analytics ledger and from completed status. The UI shows the basis and the titles that counted.
- **Status:** active, completed, archived, or ended (the window has passed).
  - Nothing is completed or archived automatically. "Reached" is only a visual hint.
  - Challenges are never deleted from history, and a retrospective note can be written once a challenge is no longer active.
- **Reminders are opt-in per challenge** and stored in app_setting `challenges.remind`. `challengeReminders(db, days)` returns candidates in the last week of a window. **It sends nothing by itself** (see integration requests).

## Home (§15, §20)

- **Layout** is stored in app_setting `home.layout` as JSON `{order, hidden}`.
  - Sections: capture, continue, tonight, releases, foryou, recent, briefing, pulse, goals and together.
  - The complete order is saved. Sections added in a later version are inserted at their default position. Hiding every section is refused.
- **Customise** opens a sheet with Move up / Move down buttons (44 px, no dragging needed), show/hide checkboxes, and Reset.
- **Cinematic hero:** when the featured title has a backdrop, it bleeds behind the greeting with a gradient fade. The command centre (ask box, year strip) stays on top. Reduced motion turns the entrance animation off.
- **Goals & challenges:** the section shows period goals and active challenges.

## Quick Capture (§15)

- **Entry points:** a sheet, a floating button (`QuickCapture`), and a one-tap strip (`CaptureStrip`) in the Home "Quick capture" section.
- **Actions:**
  - `capture.nextEpisode`, `capture.logMovie`, `capture.nextUnit`
  - `capture.session` (start / finish / log minutes)
  - `capture.rate`, `capture.watchlist`, `capture.moment`, `capture.note`
- **Idempotency:** every capture carries `{opId, deviceId, at}` and goes through `sync_receipt`.
  - Replaying the same op returns `duplicate` and applies nothing.
  - Reusing an opId with different arguments returns `rejected`.
  - A rating that changed elsewhere since you opened the sheet returns `conflict` with the server value.
- **Logging a film takes 3 taps:** Capture → pick the film → Log. Date and rating are optional.
  - A film you already logged gets a **rewatch**. The first watch is never overwritten.
- **Offline:** if the network is unreachable and the device area's queue is installed (`globalThis.__specularQueue`), the op is queued with the same opId. Otherwise the error is shown and nothing is claimed as saved.

## Discover (§20)

`/recommended` shows an artwork "Spotlight" shelf: the first items of the *same* result list, in the same order and with the same first reason. Sample items are never shown there. Recommendation logic is unchanged.

## Limitations

- **Orphaned boss rating:** deleting a game item leaves its `subject_rating` row in place (there is no foreign key). Undo reattaches it. Nothing lists a rating whose item is gone.
- **Reminders** are computed but not delivered until they are plugged into notifications.
- **Currencies** are never converted, so totals in several currencies are listed side by side.
- **Reading-order and collected-edition editing** use the existing list and edition screens. There is no dedicated editor in this area.
- **Floating capture button:** it appears only where `QuickCapture` is mounted. Home has the inline button. Mounting it globally in `Shell` is an integration request.
