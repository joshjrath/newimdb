# Sprint 04 feature inventory

Status key:
- **Built**: working end to end, with tests.
- **Provisional**: works, against a proposed contract or mock.
- **Partial**: works, with a documented gap (see `LIMITATIONS.md`).

All screenshots use fictional data.

| § | Feature | Where | Status |
|---|---|---|---|
| 2 | Server-side spoilers, one rule (`spoiler/guard.ts`), applied to titles, episodes, characters, lore, moments, wiki, search, Arena, Universe, awards, write responses | everywhere | Built |
| 2 | Structured first appearances (segment/episode/unit, certainty, continuity); protagonists not exempt | character editor, `character.first*` | Built |
| 2 | Recently deleted: conflict-aware restore keeping ids, order and timestamps; 14-day retention; in backups | `/studio/recently-deleted` | Built |
| 2 | Assistant: better parsing, follow-ups, saved comparisons, offline deterministic base; external AI only with config + consent | `/assistant` | Built |
| 2 | Planner: working hours/leisure windows, honest durations, confirm before writes, no duplicates | `/queue`, Settings | Built |
| 2 | Job classes (metadata / notify / maintenance), kill switch, respects `DATA_FREEZE` and `BACKGROUND_JOBS` | Studio → Data health | Built |
| 2 | Analytics: recorded / estimated / planned / unknown kept apart (`timeSplit`, `libraryTime`) | Insights, Wrapped | Built |
| 3 | Anime HQ: watching, airing, next up, manga progress | `/anime` | Built |
| 3 | Seasonal browse (year, season, studio, format) | `/anime/season` | Built |
| 3 | Sagas / arcs / story parts, viewing orders, arc ratings | title page, `anime.*` | Built |
| 3 | Episode intelligence: canon/filler/recap/mixed with provenance, a correction workflow, episode reviews and rewatches | title page | Built (manual/labelled data; no provider importer) |
| 3 | Credits, voice actors, OP/ED names only, dub/sub preference | title page | Built |
| 3 | Anime insights | `/anime/insights` | Built |
| 3 | Pagination for thousands of episodes | episode list | Built (2,400 episodes: about 7 ms per page) |
| 4 | Franchise Universe Explorer: graph plus accessible list; companion / alternate timeline / your own relation types | `/franchises/[id]` | Built |
| 4 | Anime↔manga mapping labelled exact / approx / yours / unknown, never invented; "continue in the manga" | title page, `adapt.*` | Built |
| 5 | Characters: aliases, versions (never merged), relations, criteria, leaderboards with Arena | `/characters` | Built |
| 5 | Lore: factions, organisations, locations, spoiler-aware links | `/lore` | Built |
| 6 | Rating Lab: criteria, weights, templates, history; arcs, episodes, characters; 0.5–5 only; overall ratings untouched | `/lab` | Built |
| 6 | Compare 2+ subjects side by side; saved comparisons | `/compare` | Built |
| 7 | Hall of Fame (curated by you) | `/hall` | Built |
| 7 | Specular Awards: categories, nominees, votes, manual winners, finalise, archive; nothing auto-picked; Wrapped link | `/awards` | Built |
| 8 | Moments: seconds to log, characters, collections, ranking; no clips | `/moments`, Quick Capture | Built |
| 9 | Games: playthroughs, quests, bosses, achievements, endings; playtime never estimated from % | `/games`, title page | Built |
| 10 | Reading subtypes: audiobook, webtoon, visual novel, light novel… | `/reading` | Built |
| 11 | Memory Vault: no invented dates (precision kept); only approved memories exported to Ash HQ | `/memories` | Built |
| 12 | Personal wiki: links, backlinks, revision history, spoiler points; theory vs fact | `/wiki` | Built |
| 13 | Collection Room: editions, shelves, wishlist; values only from recorded prices, per currency | `/collection` | Built |
| 14 | Challenges on top of goals; opt-in reminders in notifications | `/challenges` | Built |
| 15 | Custom Home layout; Quick Capture (one-handed, global) | `/`, every page | Built |
| 16 | Search 2.0 (SQLite FTS5) across titles, characters, episodes, arcs, moments, wiki, memories, lore, reviews; spoiler-filtered | `/search`, palette | Built |
| 16 | Metadata Review: approval-only, never auto-merge or delete | `/studio/review` | Built |
| 17 | PWA: manifest, icons, version-aware service worker, update banner, install steps | `/studio/devices` | Built |
| 17 | Offline queue: idempotent, conflict-aware, non-destructive, no silent last-write-wins, storage controls, cleared on sign-out | Quick Capture, `/offline` | Built |
| 17 | Passkeys (re-auth to add or remove; password always kept) | login, `/studio/devices` | Built (Chromium virtual authenticator only) |
| 17 | Web Push, share sheet, calendar export | `/studio/devices` | Built (push needs VAPID keys) |
| 17 | iOS physical testing | — | Not possible here; checklist provided |
| 18 | Imports: Steam, PlayStation, Xbox, AniList, MyAnimeList, Letterboxd, Goodreads, StoryGraph (documented exports/APIs only); dry run, provenance, conflict review, approval, rollback; never overwrite personal data | `/studio/imports` | Built (file imports; Steam live untested) |
| 19 | Ecosystem Bridge: versioned API, scoped tokens, revocation, loop prevention, no Ash data to Specular HQ, app switcher | `/studio/connections`, `/api/bridge/v1` | Provisional (mock counterparts) |
| 20 | Grouped navigation with contextual sub-pages; palette covers every page; honest empty states | shell | Built |
| 21 | Extended synthetic dataset (6,002 titles, 45k episodes, 20k characters…), server timings, audits | `scripts/demo`, `scripts/perf` | Built |
