# External integrations (imports) — Sprint 04

Screen: **Studio → Imports** (`/studio/imports`). Every import is a dry run first, and applying it never overwrites
your ratings, reviews, statuses, dates or progress.

| Source | Input | Status label | Maps | Reference only (never applied) |
|---|---|---|---|---|
| Steam | `IPlayerService/GetOwnedGames` JSON (upload) or live fetch | `live` when `STEAM_API_KEY` + `STEAM_ID` set, else `unconfigured` (upload works) | game title, Steam app id | playtime, last played |
| PlayStation | CSV you export/write (Title, Platform, Trophies Earned/Total, Hours Played, Last Played, Completed) | `file` (no public Sony API) | title, completed→status | trophies, hours |
| Xbox | CSV (Title, Platform, Achievements Earned/Total, Hours Played, Last Played) | `file` | title | achievements, hours |
| AniList | GraphQL `MediaListCollection` JSON | `file` | anime/manga title, AniList + MAL ids, score→★, status, completion date, notes→review | progress |
| MyAnimeList | official XML export | `file` | title, MAL id, score→★, status, finish date, comments | progress |
| Letterboxd | diary/ratings/reviews/watched CSV (existing parser) | `file` | film, rating, watched date, review | — |
| Goodreads | library CSV export | `file` | book, ISBN, rating, shelf→status, date read, review, author | — |
| The StoryGraph | CSV export | `file` | book, ISBN, rating (to nearest ½★), read status, last read, review, author | format |

Other labels used: `mock`, `fixture`, `cached`, `unavailable` (Steam errors show as unavailable; nothing is changed).

## Rules
- Matching: source id → provider ids (MAL, AniList, ISBN, Steam) → normalised title + year within compatible kinds.
  Name-only or ambiguous matches are never linked automatically.
- Conflicts: listed per field, **yours always kept**; incoming value kept in `import_record.payload`.
- Fills: only empty fields, only when ticked, guarded in SQL.
- Dates are never invented (`0000-00-00`, missing dates → empty). Ratings of 0 mean "unrated". Scales converted to the nearest ½★ (ties round up); the original text (e.g. `8/10`) is preserved.
- Rollback restores the exact prior state or refuses if you've edited since.
- Limits: 25 MB per file, 10,000 rows per batch.

## Not done (honest)
- No Sony/Microsoft APIs (no public, documented library API for personal use) — file import only.
- Source progress (episodes/chapters) is not turned into per-episode marks.
- No live AniList/MAL fetch (exports are used; live sync would need OAuth client registration).
- Catalogue providers and calendar export are owned by other areas.
