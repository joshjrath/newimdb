# Sprint 05 — screenshot index (whole product, Sprints 01–05)

Every screenshot and recording uses **fictional demo data** (`scripts/demo/sprint05.seed.ts` on the Sprint 04 demo), served from a scratch copy — never the owner's library. Titles, people, characters, journal entries and the profile are invented; artwork is generated and abstract. Connected apps are mock counterparts on the provisional protocol; external ratings are labelled FIXTURE. The sandbox date is 2027-01-01, so most activity is dated 2026.

**Browser:** Chromium only (Playwright). *Tablet (820×1180) and mobile (390×844) are viewport emulation in Chromium — not Safari and not real devices.* Stills use deviceScaleFactor 2 and `prefers-reduced-motion: reduce`; recordings use normal motion.

Regenerate: start `next start` on a fresh copy of the demo data folder (and a second server on an empty data folder), then `SHOTS_EMPTY_URL=<empty server> node scripts/demo/shots05.mjs <demo server> <outDir>`; add `--record` (with another fresh copy) for the recordings. The run writes `manifest.json` with every capture's route and description, everything not captured, and page errors.

**Totals:** 348 screenshots — desktop 115, tablet 115, mobile 118; 4 recordings; page errors: 0.

Paths are relative to the review ZIP: `screenshots/<viewport>/<name>.png` with viewport `desktop` (1440×900), `tablet` (820×1180) or `mobile` (390×844). Full-page captures hide the fixed Capture button and phone tab bar (viewport-sized captures and overlays show them as you'd see them). Element crops (e.g. `universe_graph`, `connections_*`) show one panel.


## Home, library and titles

| Screenshot | Viewports | Route | What it shows |
|---|---|---|---|
| `home.png` | desktop, tablet, mobile | `/` | Home: continue, tonight, releases, goals (fictional library) |
| `library_all.png` | desktop, tablet, mobile | `/watch/all` | Library: every kind in one place |
| `shelf_movies.png` | desktop, tablet, mobile | `/watch/movies` | Library shelf: movies |
| `shelf_tv.png` | desktop, tablet, mobile | `/watch/tv` | Library shelf: TV |
| `shelf_anime.png` | desktop, tablet, mobile | `/watch/anime` | Library shelf: anime |
| `shelf_games.png` | desktop, tablet, mobile | `/watch/games` | Library shelf: games |
| `shelf_books.png` | desktop, tablet, mobile | `/watch/books` | Library shelf: books |
| `shelf_manga.png` | desktop, tablet, mobile | `/watch/manga` | Library shelf: manga |
| `anime_hq.png` | desktop, tablet, mobile | `/anime` | Anime HQ: watching, airing, arcs and manga progress |
| `anime_season.png` | desktop, tablet, mobile | `/anime/season` | Seasonal anime browse (fictional cached catalogue) |
| `games_hq.png` | desktop, tablet, mobile | `/games` | Games HQ |
| `reading_hq.png` | desktop, tablet, mobile | `/reading` | Reading HQ: books, audiobooks, manga, webtoons |
| `discover.png` | desktop, tablet, mobile | `/recommended` | Discover: recommended for you, from your own ratings |
| `calendar.png` | desktop, tablet, mobile | `/calendar` | Calendar: releases, plans and what you did |
| `search.png` | desktop, tablet, mobile | `/search?q=lantern` | Search everything: titles, characters, lore, moments, wiki, journal |
| `notifications.png` | desktop, tablet, mobile | `/notifications` | Notifications |
| `title_movie.png` | desktop, tablet, mobile | `/watch/movies/19-paper-comet` | Film details: rating, criteria, characters, queue, collection, moments, journal |
| `title_tv.png` | desktop, tablet, mobile | `/watch/tv/22-harbor-nine` | TV show details |
| `title_anime.png` | desktop, tablet, mobile | `/watch/anime/1-starfall-tides` | Anime details: sagas/arcs, episode intelligence, themes, credits, adaptation |
| `title_game.png` | desktop, tablet, mobile | `/watch/games/23-hollowlight` | Game details: playthrough, quests, bosses, endings, achievements (recorded time only) |
| `title_book.png` | desktop, tablet, mobile | `/watch/books/9-the-salt-cartographer` | Book details with page progress |
| `title_manga.png` | desktop, tablet, mobile | `/watch/manga/12-blue-lantern-alley` | Manga details with chapter tracking |
| `anime_episodes.png` | desktop, tablet, mobile | `/watch/anime/1-starfall-tides` | Episode tracking: the anime episode guide (canon/filler/recap with provenance, watched state) |
| `manga_chapters.png` | desktop, tablet, mobile | `/watch/manga/12-blue-lantern-alley` | Chapter tracking on a manga |
| `rating_stars.png` | desktop, tablet, mobile | `/watch/movies/20-the-glass-orchard` | Rating interaction: four and a half stars given to a fictional film (was 4) (half-star steps, keyboard arrows) |

## Universes, characters and lore

| Screenshot | Viewports | Route | What it shows |
|---|---|---|---|
| `franchises.png` | desktop, tablet, mobile | `/franchises` | Franchises & universes |
| `characters.png` | desktop, tablet, mobile | `/characters` | Characters with criteria leaderboards (later characters hidden) |
| `lore.png` | desktop, tablet, mobile | `/lore` | Factions & lore |
| `universe.png` | desktop, tablet, mobile | `/franchises/1` | Universe page: order, map, characters, lore, sagas, moments |
| `universe_graph.png` | desktop, tablet, mobile | `/franchises/1` | Universe Explorer: relationship map (and the same connections as an accessible list) |
| `universe_list.png` | desktop, tablet, mobile | `/franchises/1` | Universe Explorer: connections as a list |
| `universe_you.png` | desktop, tablet, mobile | `/franchises/1` | "You and this universe": your activity, favourites, memories, journal in this universe |
| `character.png` | desktop, tablet, mobile | `/characters/1` | Character profile: aliases, versions, criteria, relations (later ones withheld) |
| `lore_entity.png` | desktop, tablet, mobile | `/lore/1` | Lore entity: faction with linked characters |

## Rankings, Rating Lab, awards and play

| Screenshot | Viewports | Route | What it shows |
|---|---|---|---|
| `lab.png` | desktop, tablet, mobile | `/lab` | Rating Lab: templates and criteria |
| `rankings.png` | desktop, tablet, mobile | `/rankings` | Rankings: your boards |
| `awards.png` | desktop, tablet, mobile | `/awards` | Specular Awards archive |
| `hall.png` | desktop, tablet, mobile | `/hall` | Hall of Fame |
| `arena.png` | desktop, tablet, mobile | `/arena` | Arena: head-to-head, drafts, tournaments, matchups |
| `drafts.png` | desktop, tablet, mobile | `/arena/drafts` | Drafts list |
| `tournaments.png` | desktop, tablet, mobile | `/arena/tournaments` | Tournaments list |
| `matchups.png` | desktop, tablet, mobile | `/arena/matchups` | Matchups list |
| `compare.png` | desktop, tablet, mobile | `/compare` | Compare |
| `lab_title.png` | desktop, tablet, mobile | `/lab?title=1` | Rating Lab for one title: criteria scores, arc/season ratings, opinion history |
| `awards_2026.png` | desktop, tablet, mobile | `/awards/1` | Specular Awards 2026: finalised ceremony |
| `draft_room.png` | desktop, tablet, mobile | `/arena/drafts/2` | Draft room: seats, order and candidates (spoiler-safe), a few picks made |
| `draft_complete.png` | desktop, tablet, mobile | `/arena/drafts/1` | A completed draft: teams by seat, slots, a custom pick |
| `tournament_complete.png` | desktop, tablet, mobile | `/arena/tournaments/1` | A finished tournament with its champion (results never change ratings) |
| `tournament_groups.png` | desktop, tablet, mobile | `/arena/tournaments/2` | A group-stage character tournament in progress |
| `matchup.png` | desktop, tablet, mobile | `/arena/matchups/1` | Matchup: factors with basis (documented, inferred), conclusion |
| `tournament_bracket.png` | desktop, tablet | `/arena/tournaments/3` | Bracket in progress: three quarterfinals decided |
| `tournament_match_sheet.png` | desktop, tablet, mobile | `/arena/tournaments/3` | Match details: note, tiebreak, undo |
| `tournament_after_undo.png` | desktop, tablet, mobile | `/arena/tournaments/3` | After undo: the result (and anything after it) reopened; logged in History |
| `tournament_stage_1.png` | mobile | `/arena/tournaments/5` | Phone: stage view, one round at a time (round tabs) |
| `tournament_stage_2.png` | mobile | `/arena/tournaments/5` | Phone: quarterfinals decided, the semifinal stage opens |
| `tournament_stage_3.png` | mobile | `/arena/tournaments/5` | Phone: the final stage |

## Collections, planner and together

| Screenshot | Viewports | Route | What it shows |
|---|---|---|---|
| `lists.png` | desktop, tablet, mobile | `/lists` | Lists |
| `collection.png` | desktop, tablet, mobile | `/collection` | Collection Room |
| `challenges.png` | desktop, tablet, mobile | `/challenges` | Challenges & goals |
| `together.png` | desktop, tablet, mobile | `/together` | Together: private shared spaces |
| `queue_plan.png` | desktop, tablet, mobile | `/queue` | Planner: a suggested plan for tonight (Ash HQ free-time window, labelled; nothing scheduled until you add it) |
| `together_space.png` | desktop, tablet, mobile | `/together/1` | A shared viewing space with shared progress |

## History and writing

| Screenshot | Viewports | Route | What it shows |
|---|---|---|---|
| `moments.png` | desktop, tablet, mobile | `/moments` | Moments |
| `memories.png` | desktop, tablet, mobile | `/memories` | Memory Vault |
| `wiki.png` | desktop, tablet, mobile | `/wiki` | Personal wiki |
| `wiki_note.png` | desktop, tablet, mobile | `/wiki/starfall-world-guide` | Wiki note with backlinks |
| `journal.png` | desktop, tablet, mobile | `/journal` | Journal: private reflections (one excerpt approved for Ash HQ) |
| `diary.png` | desktop, tablet, mobile | `/diary` | Diary: everything logged, day by day |
| `history_month.png` | desktop, tablet, mobile | `/history?zoom=month&at=2026-12-01` | Time Machine: December 2026 |
| `history_year.png` | desktop, tablet, mobile | `/history?zoom=year&at=2026-01-01` | Time Machine: the year 2026, with taste evolution |
| `history_lifetime.png` | desktop, tablet, mobile | `/history?zoom=lifetime` | Time Machine: lifetime, with monthly taste snapshots |
| `history_compare.png` | desktop, tablet, mobile | `/history/compare?a=2025-01-01_2025-12-31&b=2026-01-01_2026-12-31` | Compare periods: 2025 vs 2026 (honest about thin data) |
| `journal_entry.png` | desktop, tablet, mobile | `/journal/1` | Journal entry with links, attachment and an approved excerpt |
| `journal_editor.png` | desktop, tablet, mobile | `/journal/new?media=1` | Journal editor: Markdown with live preview, linked title, moods (not saved) |
| `journal_share_confirm.png` | desktop, tablet, mobile | `/journal/2` | Share-excerpt confirmation: exactly this text, only to Ash HQ, nothing else from the entry (not approved here) |

## Insights

| Screenshot | Viewports | Route | What it shows |
|---|---|---|---|
| `stats.png` | desktop, tablet, mobile | `/stats` | Stats |
| `insights_ratings.png` | desktop, tablet, mobile | `/insights/ratings` | Rating intelligence: tendencies, audience comparison (external ratings labelled FIXTURE) |
| `dna.png` | desktop, tablet, mobile | `/dna` | Entertainment (Taste) DNA |
| `wrapped.png` | desktop, tablet, mobile | `/wrapped?year=2026` | Wrapped 2026 |
| `anime_insights.png` | desktop, tablet, mobile | `/anime/insights` | Anime insights |

## Assistant

| Screenshot | Viewports | Route | What it shows |
|---|---|---|---|
| `assistant_taste.png` | desktop, tablet, mobile | `/assistant` | Assistant: "How has my taste changed since 2025?" — honestly says there isn't enough dated data before 2026 |
| `assistant_finishing.png` | desktop, tablet, mobile | `/assistant` | Assistant: "What's closest to finishing?" answered from your records |

## Profile and sharing

| Screenshot | Viewports | Route | What it shows |
|---|---|---|---|
| `profile.png` | desktop, tablet, mobile | `/profile` | Profile editor with live preview (unlisted, one active link, one revoked) |
| `profile_preview.png` | desktop, tablet, mobile | `/profile` | Profile editor: the live preview of exactly what visitors see |
| `public_profile.png` | desktop, tablet, mobile | `/p/<unlisted demo link>` | The unlisted public profile, opened WITHOUT any cookies (what a visitor sees) |
| `revoked_link.png` | desktop, tablet, mobile | `/p/<revoked demo link>` | A revoked profile link: a plain 404, nothing about the profile revealed |

## Studio: connections, imports, health, settings, devices

| Screenshot | Viewports | Route | What it shows |
|---|---|---|---|
| `studio.png` | desktop, tablet, mobile | `/studio` | Studio: manage titles |
| `connections.png` | desktop, tablet, mobile | `/studio/connections` | Connected apps: Ash HQ and Specular HQ (mock counterparts, provisional protocol) |
| `health.png` | desktop, tablet, mobile | `/studio/health` | Library health: duplicates, gaps, an orphaned boss rating to re-attach |
| `review.png` | desktop, tablet, mobile | `/studio/review` | Metadata review: nothing changes until approved |
| `backups.png` | desktop, tablet, mobile | `/studio/import` | Import & backup: backup and restore |
| `settings.png` | desktop, tablet, mobile | `/studio/settings` | Settings: spoilers, display, assistant, people |
| `devices.png` | desktop, tablet, mobile | `/studio/devices` | Devices & sync center: receipts waiting for you (a conflict and a rejected change), offline captures |
| `recently_deleted.png` | desktop, tablet, mobile | `/studio/recently-deleted` | Recently deleted |
| `services.png` | desktop, tablet, mobile | `/services` | Services |
| `imports_dry_run.png` | desktop, tablet, mobile | `/studio/imports` | Imports: AniList dry run (fictional fixture) with a conflict awaiting review |
| `spoiler_rules.png` | desktop, tablet, mobile | `/studio/settings` | Spoiler rules settings |
| `connections_permissions.png` | desktop, tablet, mobile | `/studio/connections` | Connected apps → Permissions: every scope named in plain words |
| `connections_history_cancelled.png` | desktop, tablet, mobile | `/studio/connections` | Sync history after revoking the memories scope: the queued event is cancelled (never sent) |
| `connections_copies.png` | desktop, tablet, mobile | `/studio/connections` | Received copies from Ash HQ and what happens to them if you disconnect |
| `connections_disconnect.png` | desktop, tablet, mobile | `/studio/connections` | Disconnect sheet: what stops, what's kept, what's deleted (not confirmed) |
| `offline_capture.png` | desktop, tablet, mobile | `/queue (offline)` | Offline: a capture is kept on this device ("Saved on this device" chip) until it can sync |
| `sync_conflict.png` | desktop, tablet, mobile | `/studio/devices` | Back online: another device saved the same episode first, so this one shows a conflict that needs your choice |
| `sync_resolved.png` | desktop, tablet, mobile | `/studio/devices` | Conflict resolved by keeping the server's version; everything on this device is saved |

## Overlays, states and system pages

| Screenshot | Viewports | Route | What it shows |
|---|---|---|---|
| `offline.png` | desktop, tablet, mobile | `/offline` | The offline page |
| `palette.png` | desktop, tablet, mobile | `/ (command palette)` | Command palette open: places, actions and fictional titles for "lantern" |
| `quick_capture.png` | desktop, tablet, mobile | `/` | Quick Capture open: one-tap next episode, film, chapter, session, note |
| `error_state.png` | desktop, tablet, mobile | `/queue (simulated failure)` | An error state: an action fails (server reply simulated as 503 in the browser) and says nothing was changed |
| `not_found.png` | desktop, tablet, mobile | `/no-such-page-fictional` | Not-found page |
| `login.png` | desktop, tablet, mobile | `/login` | Sign-in with password and passkey option |
| `more_sheet.png` | mobile | `/` | Phone: the More sheet with every place |

## Empty states (second server, EMPTY database)

| Screenshot | Viewports | Route | What it shows |
|---|---|---|---|
| `empty_home.png` | desktop, tablet, mobile | `/` | EMPTY DATABASE: Home before anything is added |
| `empty_journal.png` | desktop, tablet, mobile | `/journal` | EMPTY DATABASE: Journal |
| `empty_history.png` | desktop, tablet, mobile | `/history` | EMPTY DATABASE: Time Machine, nothing invented |
| `empty_tournaments.png` | desktop, tablet, mobile | `/arena/tournaments` | EMPTY DATABASE: Tournaments |
| `empty_drafts.png` | desktop, tablet, mobile | `/arena/drafts` | EMPTY DATABASE: Drafts |
| `empty_profile.png` | desktop, tablet, mobile | `/profile` | EMPTY DATABASE: Profile (private by default) |
| `empty_connections.png` | desktop, tablet, mobile | `/studio/connections` | EMPTY DATABASE: Connected apps, none connected |
| `empty_insights_ratings.png` | desktop, tablet, mobile | `/insights/ratings` | EMPTY DATABASE: Rating intelligence, not enough data |

## Recordings (WebM, not committed)

| File | Viewport | Length | What it shows |
|---|---|---|---|
| `recordings/tournament-mobile.webm` | mobile (390×844 Chromium emulation) | ~16 s | Phone (390×844, Chromium emulation): a fictional tournament decided stage by stage, then a result undone (fictional demo data) |
| `recordings/search.webm` | desktop (1440×900) | ~14 s | Desktop: open the command palette, type, open a fictional result (fictional demo data) |
| `recordings/rating.webm` | desktop (1440×900) | ~14 s | Desktop: rate a fictional film with stars, then score a criterion in Rating Lab (fictional demo data) |
| `recordings/sync-recovery.webm` | mobile (390×844 Chromium emulation) | ~8 s | Phone (Chromium emulation): capture offline, come back online to a conflict (another device saved first), resolve it (fictional demo data) |
| `recordings/draft-to-tournament-desktop.webm` | desktop (Chromium) | ~20 s | Desktop, recorded by the e2e Workflow D test: a fictional character draft, a tournament generated from it, winners chosen and a result undone (fictional test data) |

## Not captured, and why

- Nothing the script attempted failed (the run's `manifest.json` lists none).
- **The `error.tsx` page itself** ("This page couldn't load"): it only appears when a page really throws on the server or client, and the demo has no honest way to trigger that without breaking the app. `error_state` instead shows an action failing (the server reply is simulated as a 503 inside the browser; nothing on the server changed), and `not_found` shows the 404 page.
- **Safari / real iPhone or iPad**: not available in this environment (no WebKit). Tablet and mobile are Chromium viewport emulation (touch and mobile flags on for mobile). A manual device checklist is in the UX worker's iOS layout report.
- **Catalogue providers, live connected apps, push notifications, passkey ceremonies**: not configured in the sandbox; the screens show their honest "not configured / mock counterpart" states.
- **Assistant, "How has my taste changed since 2025?"**: captured as answered; the honest answer is that there isn't enough dated data before 2026 (the fictional library starts in 2026). `assistant_finishing` shows a question it can answer from records.

## Notes on how the captures were made

- The run adds a few clearly labelled fictional records to its own scratch copy: three picks in the *Comfort films draft* (draft room), one bracket per viewport (*Comfort picks cup — desktop/tablet/phone (fictional demo)*), and for the offline/conflict and cancelled-event flows one show (*Tidewater Relay — … (fictional demo)*) and one memory per viewport. These flows run in a second pass, after every viewport's other captures, so no page shows another viewport's test records.
- Transient success toasts and the "update complete" card are hidden in stills with a style rule (never removed from the DOM); `error_state` and `offline_capture` keep their toast on purpose. Recordings show toasts as they happen.
- `offline_capture`, `sync_conflict` and `sync_resolved` (all viewports) and `dna` (all viewports) were re-taken on a fresh scratch copy after the fixes below; everything else is from one run on one fresh copy.

## UI issues found and fixed during this review

- `/history?zoom=lifetime` returned a server error (500) when a stored taste snapshot lacked `topTitles` (the demo seed writes an older snapshot shape). The list now shows "—" for such a snapshot.
- Command palette: a title search cancelled while its response was still arriving resolved as `{}`, and the palette crashed to "This page couldn't load" (seen intermittently in the search recording). The API helper now rethrows the abort; the palette also tolerates a missing list and only says "No titles match" once the search for that term has returned. Its footer now says "Ctrl K" off Mac (it always said ⌘K).
- Deciding bracket matches on a phone stacked identical "Result saved." toasts over the next match; a repeated toast now replaces the earlier identical one.
- Devices → "On the server" kept listing a conflict as "Waiting for you" after it was settled on this device (until reload); it now refreshes when the device queue changes.
- Taste DNA was 439–458 px wide on a 390 px phone: screen-reader-only labels in its tables escaped their scroll box. Fixed (tables scroll inside their card).
- Connected apps → Sync history labelled a cancelled, never-delivered event "→ sent"; the direction now reads "→ outgoing" / "← incoming".

## Seen but not changed

- On phones, the floating sync chip ("1 not yet on the server") sits above the tab bar and can cover a line of page text while it is shown; it is a deliberate floating status pill, so it was left as is.
- The full-page desktop captures show the left rail only at viewport height: it is a sticky rail, which a full-page screenshot can't repeat down the page (in the browser it stays in view).

