# Sprint 05 architecture

Sprint 05 extends the Sprint 04 architecture (`docs/sprint04/ARCHITECTURE.md`); it does not
replace it. This is one Next.js 15 App Router application with one SQLite database (better-sqlite3,
WAL, foreign keys on) and an `uploads/` folder in `DATA_DIR`. No new services and no new runtime
dependencies were added.

## Layers (unchanged)
- **Pages** (`src/app/**/page.tsx`) are server components. They call repository and domain
  functions directly and guard access with `requireOwnerPage`.
- **Writes** go through one action registry: `POST /api/eco {action, args}`. Actions are declared
  with `def(zodSchema, handler)` and merged in `src/lib/intel/actions/index.ts`. Sprint 05 areas
  each have their own file: `s5-sync`, `s5-bridge`, `s5-history`, `s5-play`, `s5-journal`,
  `s5-data` and `s5-ux`.
- **Route guards** (`src/lib/guard.ts`):
  - `ownerApi` for every owner route;
  - `publicApi` for throttled sign-in;
  - bridge bearer plus HMAC for `/api/bridge/v1`.
- **Middleware** only bounces visitors without a session cookie; it is not the security boundary.
  Its only public pages are sign-in, shared lists and the profile shapes `/u` and `/p/<43-char
  token>`, matched exactly.

## Sprint 05 modules

| Area | Server code | UI | Notes |
|---|---|---|---|
| Offline sync | `src/lib/s4/device/sync.ts`, `client/queueCore.ts` (pure, testable), `client/queue.ts` (IndexedDB) | `SyncPanel`, `SyncReceiptsPanel`, `DeviceSignOut` | Check, apply and receipt run in one IMMEDIATE transaction; the action runs in a savepoint. |
| Time Machine | `src/lib/s5/history/` (`record.ts`, `timeline.ts`, `profile.ts`, `snapshot.ts`, `hooks.ts`) | `src/components/s5/history/` | `recordHistory()` is append-only and never throws into the caller's write. `withoutHistory()` stops a restore from writing events. |
| Rating intelligence | `src/lib/s5/intel/` (`ratings.ts`, `audience.ts`, `predict.ts`, `franchise.ts`, `nostalgia.ts`) | `/insights/ratings` | Forecasts are attached to the existing recommender (`Rec.forecast`); there is no second scoring system. |
| Play | `src/lib/s5/play/` (`bracket.ts` is pure maths; `drafts.ts`, `tournaments.ts`, `matchups.ts`, `entities.ts`) | `src/components/s5/play/` | Entrants are resolved through the shared subject resolver, so spoiler checks apply everywhere. |
| Journal and profile | `src/lib/s5/journal/`, `src/lib/s5/profile/` | `src/components/s5/journal/`, `src/components/s5/profile/` | Its own Markdown-subset parser, rendered with `createElement` (no HTML injection). `publicProfileProjection()` copies permitted fields one by one. |
| Bridge | `src/lib/s4/bridge/` (outbox, inbound, http, connections), `src/lib/s5/bridge/` (`permissions.ts`, `feeds.ts`, `net.ts`, `ack.ts`, `leisure.ts`, `research.ts`, `hooks.ts`, `changes.ts`) | `/studio/connections` | `authorizedBridgeRecords()` is the only sanctioned way to read imported data. |
| Data safety | `src/lib/repo/ecoBackup.ts`, `src/lib/backup/` (`inventory.ts`, `archive.ts`, `jsonRefs.ts`), `src/lib/s4/imports/engine.ts`, `src/lib/s5/health/checks.ts` | `/studio/health`, `/studio/review` | Inventory format v3, with a SHA-256 for every referenced upload. |
| UX | `src/lib/nav.ts`, `src/lib/s5/ux/` (`home.ts`, `universe.ts`, `nextUp.ts`), `src/lib/spoiler/` (`prefs.ts`, `boundaries.ts`, `titleStatus.ts`), `src/lib/s4/search/` | `ShellClient`, `CommandPalette`, `src/components/s5/ux/` | A single spoiler rule: `positionRevealed` and `positionsRevealed` in `src/lib/spoiler/guard.ts`. |

## Cross-area integration points
- **`recordHistory(input)`** (`src/lib/s5/history/record.ts`). Called from the rating, status,
  favourite, rank, board, award, rewatch, journal, draft and tournament write paths.
- **`noteBridgeChange(resource, id, op)`** (`src/lib/s5/bridge/changes.ts`). Called on journal
  excerpt approval and withdrawal, queue and list changes, and memory approval. Feeds read the
  change log by sequence number, so edits to old records are sent.
- **`activeLeisureWindows(now)` and `leisureHint(now)`** (`src/lib/s5/bridge/leisure.ts`). Used by
  the planner, the Assistant and Home's "From your other apps". Only authorised, non-stale windows
  are returned.
- **`authorizedBridgeRecords(kind)`**. Used by search (interests, entertainment goals, research
  priorities) and the Assistant.
- **`franchiseInsights(id)`** (`src/lib/s5/intel/franchise.ts`). Used by the Universe Explorer's
  "You and this universe".
- **The tournament prefill** `/arena/tournaments?new=1&entrants=media:1,character:2`. Used by the
  Assistant's tournament proposal. Entrants are spoiler-checked on the server and nothing is created
  until you confirm.

## Schema
Schema v35. Migration 34 is a verified rebuild of `bridge_event`, to add its new statuses.
Migration 35 is additive only (22 new tables and 13 new columns). See `MIGRATION_REPORT.md` and
`DATA_PRESERVATION_REPORT.md`. Every new personal table is in full and logical backups, the
inventory and fingerprints; `tests/sprint04Records.test.ts` fails if a new table isn't covered.

## Things that stay deliberately simple
- No background delivery for the bridge: it is sent when you press Send or when a sync runs.
  No iOS background sync.
- Rate limits and bridge nonces are kept per process, so a restart resets them. This is documented.
- No external AI: the Assistant is deterministic.
