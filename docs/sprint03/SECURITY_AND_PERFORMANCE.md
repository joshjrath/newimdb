# Sprint 03 security and performance report

## Security
- **Dependencies.** `npm audit` reports **0 vulnerabilities**.
  - The Next.js/PostCSS advisory is fixed with an npm `overrides` entry pinning PostCSS ≥ 8.5.35
    inside Next.
  - There is no forced major upgrade.
  - Revert point: tag `pre-postcss-override`.
- **Actions.** Every new action goes through the existing owner-only, same-origin `POST /api/eco`
  route, with a zod schema per action: strict ids, bounded strings, enums.
  - No generated SQL anywhere. All queries are prepared statements.
- **Assistant.**
  - Read-only by default.
  - Changes are limited to three proposal kinds: add to queue, create a plan, add to a list.
  - Every proposal needs a preview and your confirmation. Applying is idempotent (applying twice
    does nothing extra), it is refused if anything changed since the preview, and it can be undone.
  - Delete, rate, progress, purchase, renew and cancel are refused, whether asked as a question or
    sent as an action.
  - A test asserts that no registered action name contains cancel, renew, purchase, buy or
    subscribe.
- **Optional external model.**
  - **Off** unless the server has `ASSISTANT_LLM_PROVIDER` and `ASSISTANT_LLM_API_KEY` **and** you
    turn on consent in Settings.
  - It only receives your question text and the list of question kinds, never library data.
  - Its one-word reply is validated against that fixed list. It cannot write SQL, call tools or
    write answers.
  - The key stays in server environment variables. It is never stored in the database or backups.
- **Notifications.** Opt-in, in-app only (no email, SMS or push). The job writes nothing while
  `DATA_FREEZE` is on, while `BACKGROUND_JOBS=off`, during quiet hours, or while notifications are
  off.
- **Background network activity.** The anime-catalogue refresh that a page visit can start now
  respects `BACKGROUND_JOBS=off`. This closes a gap found during integration.
- **Destructive automation.** It remains disabled. `DATA_FREEZE` still defaults to on.
- **Export archive.** It contains no credentials, tokens, private databases or personal records.
  Screenshots use fictional data, and config examples contain placeholders only.

## Performance (synthetic library)
`scripts/demo/largeLibrary.seed.ts` generates a deterministic fictional library in a **new** file.
It refuses to open an existing database. The library contains:
- 6,000 titles: 2,500 films, 700 TV, 700 anime, 800 games, 700 books, 350 manga, 250 comics;
- 41,718 episodes, 21,026 of them watched;
- 47,817 chapters and issues;
- 4,407 sessions, 1,500 rewatches and 3,000 arena comparisons.

`scripts/perf/library.perf.ts` times the real functions against a copy (`npx vitest run -c
vitest.perf.config.ts`). Machine: 4 vCPU.

| Area | Cold (ms) | Median (ms) |
|---|---:|---:|
| Analytics ledger, rebuilt after a write | 126 | 107 |
| Analytics ledger, cached | 0.2 | 0 |
| Insights: 90-day summary | 20 | 4.5 |
| Insights: lifetime stats | 49 | 42 |
| Insights: heatmap and streaks | 79 | 71 |
| Insights: per-format | 19 | 13 |
| Home | 110 | 94 |
| Library: first page / filter / search | 8 / 1.6 / 3.6 | 7 / 0.8 / 3.2 |
| Diary: one year | 16 | 14 |
| Recommendations: For you | 88 | 66 |
| DNA profile | 27 | 29 |
| Arena leaderboard | 36 | 23 |
| Planner: tonight | 5.5 | 2.7 |
| Wrapped: one year | 97 | 75 |
| Assistant (3 typical questions) | 11–21 | 11–16 |
| Spoiler shield: progress for all 6,000 titles | 80 | 49 |
| JSON backup export | 304 | 294 |
| Inventory fingerprint (backups only) | 865 | 819 |

Raw numbers: `verification/performance.json`.

What made the difference:
- **Memoised analytics ledger.** It is cached per database connection and keyed on SQLite's own
  change counters (`total_changes()`, `data_version`), so any write rebuilds it. It is a derived
  cache, always rebuildable.
- **Faster time-zone conversion.** The zone offset is cached per UTC hour, and UTC needs no
  conversion at all. A test checks it against `Intl` over DST changes and half- and quarter-hour
  zones.
- **Before these two changes,** Insights took 110–180 ms and Home 305 ms.
- **Existing indexes** cover the new hot paths:
  - arena matches by subject and scope;
  - feedback by subject key;
  - notifications by dedup key;
  - undo entries by creation time.
- **Pagination** is unchanged for the library.
