# Offline Quick Capture and sync (Sprint 04, device area)

## Principles
- **Server authoritative.** The device only queues small, non-destructive changes; the server decides.
- **Explicit opt-in storage.** Only titles you tick in *Devices → Offline titles* are stored on the
  device (IndexedDB `specular-device`): title, type, year, poster (as a ≤300 KB blob), your rating,
  status, progress counts, the exact next episode/chapter id and a version token. Reviews, notes,
  pages and the rest of the library are never stored offline.
- **Nothing destructive offline.** Only `OFFLINE_ACTIONS` (`src/lib/s4/contracts.ts`) can be queued:
  `capture.nextEpisode`, `capture.logMovie`, `capture.nextUnit`, `capture.session`, `capture.rate`,
  `capture.watchlist`, `capture.moment`, `capture.note`. The server refuses anything else even if a
  client sends it.
- **No silent last-write-wins.** Conflicts are returned to the device and shown to you.

## Flow
1. Capture (offline page `/offline`, or *Devices → Offline quick capture*) → op added to the IndexedDB
   queue with a random `opId`, the `deviceId`, and for value-changing ops the `baseVersion` the
   device last saw. State `pending`.
2. When online (page load, `online` event, tab becomes visible, every 60 s while something waits, or
   “Sync now”), the queue is sent to `POST /api/sync` in batches of ≤25 (one flush at a time, across
   tabs via Web Locks where available).
3. Server (`src/lib/s4/device/sync.ts`), per op, in order:
   - receipt exists for `opId` → same content: reply `duplicate` with the original outcome, change
     nothing; different content: `rejected` (opId reuse);
   - action not in `OFFLINE_ACTIONS` → `rejected` (receipt recorded);
   - conflict check (below) → `conflict` with the server's current state (receipt recorded);
   - otherwise run the action through the normal eco action registry **in one transaction with the
     receipt** → `applied`;
   - client errors (validation, unknown action, 4xx) → `rejected` (receipt recorded, rolled back);
   - server faults → no receipt, HTTP 500, the device retries later (exponential backoff
     5 s → 30 min).
4. Device marks ops `synced` / `conflict` / `rejected`; failures stay `failed` and retry.

### Conflict rules
| Op | Conflict when |
|---|---|
| `capture.nextEpisode {mediaId, episodeId}` | that exact episode is already watched/skipped on the server (another device got there first) or no longer belongs to the title |
| `capture.nextUnit {mediaId, unitId}` | that exact chapter/issue/volume is already read/skipped |
| `capture.rate` (and other value changes with `baseVersion`) | the title's version token changed since the device read it — except changes made by this same device's earlier applied ops (chained through receipts), so several captures on one title queued in a row don't trip over each other |
| append-only (`logMovie`, `session`, `note`, `moment`, `watchlist`) | never (they add, they don't overwrite) |

Version token (`recordVersion`): hash of media.version, your review's rating/updated_at, latest
episode-mark and reading-mark timestamps and counts, and the watch-log count.

### Resolving a conflict (Sync status panel)
- **Keep the server's version** — your queued change is set aside (kept in device history).
- **Apply mine as a new change** — re-sent as a new op with a fresh `opId` based on the server's
  current version. You chose it, so it's a deliberate change, not a silent overwrite.
- **Discard** (pending/failed/rejected only, asks first).

## Edge cases
| Case | Behaviour |
|---|---|
| Session expired / signed out | `/api/sync` returns 401 → queue kept, chip says “Sign in to sync N changes”. Offline library copies are removed when the server reports you're signed out (privacy); unsent captures are kept. |
| Interrupted sync (reply lost) | Resend is safe: receipts make it idempotent. |
| Multiple devices | Each device has its own `deviceId` and queue; the server detects conflicts between them. |
| App update while ops wait | Queue lives in IndexedDB, independent of the service-worker version. The op format is versioned by the contract; unknown actions are rejected, not lost silently. |
| Sign out | Integration: `SignOutButton` should call `clearDeviceData()` (offline titles, artwork, caches). Unsent captures are kept unless you discard them. |
| Storage | *Offline titles* shows this device's usage and the browser's estimate; “Remove all from this device”. |
| Receipts | Kept 90 days (`pruneReceipts`), no argument payloads — only ids, action, status, small result. `sync_receipt` is a volatile table in inventory (it guards replays; it isn't personal history). |

## Contract for `capture.*` (implemented by the track area in `src/lib/intel/actions/s4-home.ts`)

As integrated. The queue strips `opId`/`deviceId`/`at` from the arguments before running the action;
idempotency is the sync layer's receipt (one per op id). An op id first recorded by Quick Capture's
online attempt (which carries the same id) is recognised on replay and returned as `duplicate`.

| Action | Arguments |
|---|---|
| `capture.nextEpisode` | `{ mediaId, episodeId? }` — offline ops should name `episodeId` (the exact episode the device saw as next) |
| `capture.nextUnit` | `{ mediaId, unitId? }` — offline ops should name `unitId` |
| `capture.logMovie` | `{ mediaId, watchedOn?, rating?, theater? }` — first watch fills the review; later ones add a rewatch |
| `capture.session` | `{ mediaId, op: "start" \| "finish" \| "log", sessionId?, durationMin?, listen?, note? }` |
| `capture.rate` | `{ mediaId, rating, baseRating? }` |
| `capture.watchlist` | `{ mediaId }` |
| `capture.moment` | `{ mediaId, title, episodeId?, unitId?, description?, timestampSec?, favorite? }` |
| `capture.note` | `{ mediaId?, text, title? }` |

## Tests
- `tests/s4-device-sync.test.ts` — idempotent replay, lost-reply resend, opId reuse, destructive
  action refusal, unknown action, transient fault → no receipt, rollback with receipt, conflicts
  (already-marked episode keeps its original date/rating; stale rating; own chained ops; other
  device), offline library minimal fields, strict batch schema.
- `e2e/s4-device.test.mjs` — real browser: keep a title offline, go offline, capture, come back,
  sync; a conflicting capture shows “Needs you” and “Keep the server's version” leaves the server
  value untouched; `/api/sync` is owner-only, same-origin, no-store.
