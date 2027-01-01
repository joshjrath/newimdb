# Sprint 04 architecture

Sprint 04 extends the existing app. Nothing was replaced. There is one Next.js 15 process, one
SQLite file, one owner session, and no new services. Each new area is a folder of server modules
with its own pages and actions, joined through a few shared contracts.

## Areas and where they live

| Area | Server modules | Pages | Actions (`POST /api/eco`) |
|---|---|---|---|
| Remediation | `src/lib/spoiler/{guard,shield,titlePanels}.ts`, `src/lib/repo/eco/recovery.ts`, Assistant parser, planner availability, job classes | `/studio/recently-deleted` | `spoiler.*`, `recovery.*`, `savedCompare.*`, `planner.*Availability` |
| Anime & franchise | `src/lib/s4/anime/*` | `/anime`, `/anime/season`, `/anime/insights`, `/franchises/[id]` (Universe Explorer) | `anime.*`, `adapt.*`, `universe.*` |
| Depth | `src/lib/s4/depth/*` | `/characters`, `/lore`, `/lab`, `/compare`, `/hall`, `/awards` | `character.*`, `lore.*`, `lab.*`, `compare.*`, `hall.*`, `awards.*` |
| Memory | `src/lib/s4/memory/*`, `src/lib/s4/search/*` | `/moments`, `/memories`, `/wiki`, `/search`, `/studio/review` | `moment.*`, `memory.*`, `wiki.*`, `search.*`, `review.*` |
| Tracking | `src/lib/s4/track/*` | `/games`, `/reading`, `/collection`, `/challenges`, Home, Quick Capture | `game.*`, `reading.*`, `collection.*`, `challenge.*`, `home.*`, `capture.*` |
| Device | `src/lib/s4/device/*`, `public/sw.js`, `src/app/manifest.ts` | `/studio/devices`, `/offline` | `POST /api/sync`, passkey and push routes |
| Bridge & imports | `src/lib/s4/bridge/*`, `src/lib/s4/imports/*` | `/studio/imports`, `/studio/connections` | `import.*`, `bridge.*`, `/api/bridge/v1/*` |

Every action is declared with `def(zodSchema, handler)` (`src/lib/eco/actionKit.ts`), strict
schemas, owner-only and same-origin, merged in `src/lib/intel/actions/index.ts`.

## Shared contracts (`src/lib/s4/contracts.ts`)
- `Provenance`, `Certainty`, `MapPrecision`: where a fact came from and how sure it is. The UI
  shows these; nothing is upgraded from "approximate" to "exact" automatically.
- `PositionRef`: a point in a story (title, segment, episode, unit, continuity). The spoiler
  guard decides from it alone.
- `SubjectKind` / `SubjectCard`: anything that can be rated, ranked, linked, searched or
  nominated (title, character, story part, episode, moment, lore, game item, memory, wiki…).
- `SyncOp` / `SyncOutcome` / `OFFLINE_ACTIONS`: the only actions a device may queue.
- `BRIDGE_APPS`, `BRIDGE_EXPORT_SCOPES`, `BRIDGE_IMPORT_SCOPES`: the bridge's least-privilege
  vocabulary.

## One spoiler rule
`src/lib/spoiler/guard.ts` decides if a `PositionRef` is revealed. It uses the contiguous watched
frontier from `shield.ts`, is conservative when progress is missing, uncertain or out of order,
keeps continuities separate, and doesn't treat an airing title marked completed as revealing
future episodes. Pages filter **on the server**, so hidden names, ratings and links never reach
the browser. Hidden items become counts or opaque placeholders. See `SPOILER_ARCHITECTURE.md`.

## The shell
`src/components/Shell.tsx` mounts, for every signed-in page:
- the department rail with contextual sub-pages (`SUBPAGES` in `src/lib/nav.ts`, shown only
  inside their department, so the rail doesn't grow a link per feature);
- Studio tools;
- the command palette, which covers every page and hands full-text queries to `/search`;
- the global Quick Capture, the app switcher and the device runtime (service worker, update
  banner, offline queue).

Public share pages don't use the shell, so they never get a service worker.

## Offline path
1. Quick Capture sends `capture.*` with a random op id.
2. If the network is down, the same op (same id) goes into the device's IndexedDB queue.
3. `POST /api/sync` applies queued ops in order, each in one transaction with its receipt:
   - a replay returns `duplicate`;
   - an op whose target changed elsewhere returns `conflict` with the server's state;
   - destructive actions are refused.
4. The user chooses how to resolve a conflict; nothing is silently overwritten. See
   `OFFLINE_SYNC.md`.

## Ecosystem Bridge
Specular Entertainment OS, Ash HQ and Specular HQ stay separate apps with separate databases and
sign-ins. They talk through versioned HTTP:
- `/api/bridge/v1/hello`, `feeds/[resource]`, `events`, `disconnect`;
- per-connection bearer tokens (stored hashed), scopes per direction, revocation, nonces and
  replay windows, and lineage for loop prevention.

Ash data is never offered to the Specular HQ connection. The spec is **provisional** (no shared
spec was available) and counterparts are mocked. See `ECOSYSTEM_BRIDGE_SPEC.md`,
`INTEGRATION_ARCHITECTURE.md`, `API_CONTRACTS.md` and `PERMISSION_MATRIX.md`.

## Data safety
- Migrations 30–33: see `DATA_MODEL.md`.
- Backups and fingerprints cover every new personal record type (`tests/sprint04Records.test.ts`
  enforces that every table is covered or explicitly volatile).
- Deletes in the new areas go through the undo/recently-deleted path (`undo_entry` with entity and
  expiry).
- Background jobs are classified (metadata / notify / maintenance) and respect `DATA_FREEZE` and
  `BACKGROUND_JOBS=off`.
