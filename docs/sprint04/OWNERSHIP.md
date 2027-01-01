# Sprint 04 — contracts, ownership and rules for area work

Schema is FIXED at migrations 30–33 (`src/lib/db.ts`, tag `sprint04-schema`). Areas do NOT add or edit
migrations. If a column is truly missing, write it in your handback under "schema requests" and work
without it (or store it in an existing JSON/text column only if that column is yours).

## Shared files (integrator only — do not edit)
`src/lib/db.ts`, `src/lib/repo/ecoBackup.ts`, `src/lib/backup/**`, `scripts/inventory.ts`, `scripts/full-backup.ts`,
`scripts/verify-backup.ts`, `src/lib/nav.ts`, `src/app/layout.tsx`, `src/lib/intel/actions/index.ts`,
`src/components/s4/TitleExtensions.tsx`, `src/lib/s4/contracts.ts` (ask in handback for additions),
`package.json`/lockfile (list needed packages in handback; prefer none).
Backup/inventory/restore coverage of every new table is done centrally by the integrator.

## Areas, routes and files
| Area | Owns (create/modify) | Routes | Actions file (prefix) | CSS |
|---|---|---|---|---|
| remed | `src/lib/spoiler/**`, `src/lib/intel/{assistant,planner,notify}/**`, `src/lib/analytics/**`, `src/lib/repo/eco/exactDelete.ts`, `src/lib/jobs*`, existing title-page character/milestone components (`src/components/eco/**` character & milestone panels), existing assistant/planner/notification UI | `/studio/recently-deleted` | `s4-recovery.ts` (`recovery.*`, plus existing assistant./planner./notify.) | `area-recovery.css` |
| anime | `src/lib/s4/anime/**`, `src/components/s4/anime/**` (incl. `AnimeTitlePanel`), `src/app/anime/**`, `src/app/universe/**`, `src/app/franchises/**` | `/anime`, `/anime/season`, `/universe/[id]`, `/franchises/**` | `s4-anime.ts` (`anime.*`, `universe.*`, `adapt.*`) | `area-anime.css` |
| depth | `src/lib/s4/depth/**`, `src/components/s4/depth/**` (incl. `DepthTitlePanels`), `src/app/characters/**`, `src/app/lore/**`, `src/app/lab/**`, `src/app/compare/**`, `src/app/hall/**`, `src/app/awards/**`, `src/app/arena/**` (extend only) | `/characters/**`, `/lore/**`, `/lab`, `/compare`, `/hall`, `/awards/**` | `s4-depth.ts` (`character.*`, `lore.*`, `lab.*`, `compare.*`, `hall.*`, `awards.*`) | `area-depth.css` |
| track | `src/lib/s4/track/**`, `src/components/s4/track/**` (incl. `TrackTitlePanels`), `src/components/s4/home/**`, `src/components/s4/capture/**`, `src/app/games/**`, `src/app/reading/**`, `src/app/collection/**`, `src/app/challenges/**`, `src/app/page.tsx` (Home), `src/app/discover/**`, `src/app/recommended/**` (visual only) | `/games`, `/reading`, `/collection`, `/challenges` | `s4-track.ts` + `s4-home.ts` (`game.*`, `reading.*`, `collection.*`, `challenge.*`, `home.*`, `capture.*`) | `area-track.css`, `area-home.css` |
| memory | `src/lib/s4/memory/**`, `src/lib/s4/search/**`, `src/components/s4/memory/**` (incl. `MemoryTitlePanels`), `src/app/moments/**`, `src/app/memories/**`, `src/app/wiki/**`, `src/app/search/**`, `src/app/studio/review/**` | `/moments`, `/memories`, `/wiki/**`, `/search`, `/studio/review` | `s4-memory.ts` (`moment.*`, `memory.*`, `wiki.*`, `search.*`, `review.*`) | `area-memory.css` |
| device | `public/**` (manifest, icons, `sw.js`), `src/lib/s4/device/**`, `src/components/s4/device/**`, `src/app/api/sync/**`, `src/app/api/passkey/**`, `src/app/api/push/**`, `src/app/manifest.*`, `src/app/studio/devices/**`, `src/app/system.css` + `globals.css` (mobile fixes only), `e2e/webkit*` | `/studio/devices`, `/offline` | `s4-device.ts` (`device.*`, `passkey.*`, `push.*`) | `area-device.css` |
| bridge | `src/lib/s4/bridge/**`, `src/lib/s4/imports/**`, `src/components/s4/bridge/**`, `src/app/api/bridge/**`, `src/app/studio/connections/**`, `src/app/studio/imports/**`, `docs/sprint04/{ECOSYSTEM_BRIDGE_SPEC,INTEGRATION_ARCHITECTURE,API_CONTRACTS,PERMISSION_MATRIX}.md`, `tests/fixtures/bridge/**`, `tests/fixtures/imports/**` | `/studio/connections`, `/studio/imports` | `s4-bridge.ts` (`bridge.*`, `import.*`) | `area-bridge.css` |

Tests: each area adds `tests/s4-<area>*.test.ts` and may add `e2e/s4-<area>.test.mjs`. Docs: `docs/sprint04/<AREA>.md`.
Touching a file outside your area (e.g. a one-line link in `Shell.tsx`) → avoid; put it under "integration requests" in the handback.

## Cross-area contracts
- Spoilers: anything that could reveal a later point calls `isRevealed` / `revealMany` (`src/lib/spoiler/guard.ts`, owned by remed; signature stable) SERVER-SIDE and omits withheld fields. Never send hidden data to the client and mask it with CSS. Protagonists are not automatically safe.
- Subjects: use `SubjectRef`/`SubjectCard` from `src/lib/s4/contracts.ts`. Polymorphic tables use `(subject, subject_id)`.
- Actions: `def()` from `src/lib/eco/actionKit` (zod `.strict()`), registered in your actions file; all writes via `POST /api/eco` (owner-only, same-origin). Destructive actions return an undo token (`exactDelete`).
- Personal values never overwritten by provider/import data (`source` column). Metadata never auto-merged or deleted.
- Honest states: label fixture / mock / unconfigured / estimated. Never invent dates, winners, mappings or playtime.
- DATA_FREEZE / BACKGROUND_JOBS respected by any background work.
