# Offline capture and sync (Sprint 05, sync area)

Updates `docs/sprint04/OFFLINE_SYNC.md`. What changed in Sprint 05, in one line: **a change is
only ever called saved when the server has really applied it, and nothing unsaved is ever thrown
away without you choosing to.**

## The bug this fixes (owner's audit)
In Sprint 04, `receiptOutcome` in `src/lib/s4/device/sync.ts` answered `duplicate` for **any**
op id it had seen before, including ops it had rejected or held as conflicts. The device queue
treated `duplicate` as "synced" and later pruned it; it also pruned `rejected` ops after 7 days.
So a change that never reached your library could end up described as saved and then disappear.

Fixed in `sync.ts` (server) and `client/queueCore.ts` (device):

| First outcome recorded for the op id | What a repeat of the same op now gets | Device state |
|---|---|---|
| applied | `duplicate`, with the original result | synced ("Saved to the server") |
| rejected | `rejected`, same reason | rejected ("Not saved — the server refused it") |
| conflict, not resolved | `conflict`, with the server's **current** state | conflict ("Not applied — needs your choice") |
| conflict, resolved by keeping the server's version | `resolved` | resolved |
| conflict, resolved by applying yours | `duplicate` (resolution `mine`) | synced |
| (no receipt at all) | `unknown` (status checks only) | pending again — resent and checked afresh |

`duplicate` now only ever means "this was genuinely applied before".

## Principles (unchanged from Sprint 04, now enforced end to end)
- **Server authoritative.** Devices queue small, non-destructive changes; the server decides.
- **Only `OFFLINE_ACTIONS`** (`src/lib/s4/contracts.ts`) can be queued; anything else is refused.
- **No silent last-write-wins.** Conflicts come back to you with the server's current value.
- **Explicit opt-in storage.** Only titles you pick in *Devices → Offline titles* are stored on the
  device (IndexedDB `specular-device`), with minimal fields.

## Server (`src/lib/s4/device/sync.ts`)
Per op, in order, **inside one `BEGIN IMMEDIATE` transaction** (so two devices sending at the same
moment are serialised; the second sees the first's change):
1. **Receipt exists for the op id**
   - same action and same content (stable hash of the arguments) → its recorded outcome (table above);
   - written by Quick Capture's own online attempt (same op id, the action's own hash) → the action
     compares; same change → its recorded outcome (`duplicate`, `conflict` or `rejected`), never a
     second application; different details → `rejected`;
   - otherwise (op id reused for a different change) → `rejected`, nothing applied.
2. **Not an offline action** → `rejected` (receipt recorded).
3. **Conflict check** (below) → `conflict` with the server's state (receipt recorded).
4. **Run the action** through the normal action registry, in a savepoint. If the action itself
   reports `conflict` or `rejected` (e.g. the rating it saw changed, the timer was already stopped)
   the savepoint is rolled back and **that** outcome is recorded — Sprint 04 recorded these as
   `applied`. Otherwise `applied`, with the version before/after (`vb`/`va`).
5. Client errors (validation, 4xx) → `rejected` (everything the action touched is rolled back).
   Server faults → no receipt at all, HTTP 500, the device retries later.

### Exact targets are pinned at capture time
Every op names its exact target when it is captured; the server never picks "whatever is next"
at replay time.

| Op | Must carry | Without it |
|---|---|---|
| `capture.nextEpisode` | `episodeId` | conflict `unpinned` — shown with the server's current next episode as a suggestion; you choose |
| `capture.nextUnit` | `unitId` | conflict `unpinned` (suggests the next chapter) |
| `capture.session` `op: "finish"` | `sessionId` | conflict `unpinned` (suggests the running timer) |

Quick Capture (`captureContext`/`captureTitle`), the offline capture panel and the queue all pin
these already; the rule protects against any older or hand-made op.

### Replacements need a version
`capture.rate` replaces a value, so it must say what the device last saw:
- `baseVersion` (offline panel; the title's version token from `/api/sync/library`), checked
  against the server, following this device's own applied ops so several captures in a row don't
  conflict with each other; or
- `baseRating` (Quick Capture), compared by the action itself.
- Neither → conflict `unversioned`. Nothing is applied; you choose.

### Conflict kinds and what you can do
| Kind | Cause | Choices |
|---|---|---|
| `version` | the title changed since the device saw it | keep server · apply mine |
| `unversioned` | a rating sent with no version | keep server · apply mine |
| `unpinned` | no exact episode/chapter/timer | keep server · apply to the suggested one |
| `taken` | that exact episode/chapter was already marked (another device got there first), or the timer was already stopped | keep server (nothing to apply) |
| `missing` | the title/episode/chapter no longer exists | keep server (nothing to apply) |

The server object sent with a conflict: `{ mediaId, title, type, rating, status, updatedAt,
version, kind, canApplyMine, suggestion }`.

### Resolution (`resolveOp`, `POST /api/sync/resolve`) — atomic, recorded, repeat-safe
Schema v35 columns `sync_receipt.resolved_at`, `resolution`, `media_id` record it.
- **Keep the server's version** (`choice: "server"`): marks the receipt resolved; nothing applied.
- **Apply mine as a new deliberate change** (`choice: "mine"`): the device sends the op exactly as
  queued (checked against the receipt's hash) and the version it looked at (`seenVersion`). In
  one IMMEDIATE transaction the server re-reads the current version; if it changed again, the op
  **stays a conflict** and the new state is returned. Otherwise the action runs in a savepoint and
  the receipt is marked resolved (`mine`) with the result, in the same transaction. If the action
  fails part-way, everything rolls back and it stays a conflict.
- **Acknowledge** (`choice: "acknowledge"`, for a rejected op): kept as a receipt, marked dismissed.
- Repeating a completed resolution (reply lost, double tap, second device) returns the recorded
  outcome and **never creates another viewing/reading/gaming record**.

### Receipts are personal records now
- Never pruned (`pruneReceipts` is a no-op kept for compatibility): a device, or a restore, may
  resend an op at any time; without its receipt an applied op would be applied twice.
- **Must be backed up and restored** — see "Backup/restore" below.
- `listReceipts` / `receiptSummary` feed the server panel on `/studio/devices` ("On the server":
  every received change with its real outcome; "Waiting for you": unresolved conflicts and
  rejected offline replays, each with *Settle here: keep what the server has* or *Dismiss*).
  Applying a device's version needs that device (only it holds the queued change).

### Endpoints and actions
| Route / action | Purpose |
|---|---|
| `POST /api/sync` `{ ops }` | replay ops (unchanged contract; outcomes now truthful) |
| `POST /api/sync/status` `{ opIds }` | recorded outcome per op id; applies nothing (devices refresh conflicts/rejections with it) |
| `POST /api/sync/resolve` `{ opId, choice, op?, seenVersion?, target? }` | settle a conflict / acknowledge a rejection |
| `sync.receipts` `{ filter?: "open"\|"all", limit? }` | receipts with real outcomes + summary |
| `sync.status` `{ opIds }` | same as `/api/sync/status` |
| `sync.resolve` `{ opId, choice: "server"\|"acknowledge" }` | settle from any signed-in browser |

All are owner-only (`ownerApi`), same-origin, `no-store`.

## Device (`src/lib/s4/device/client/queueCore.ts`, wired in `queue.ts`)
The queue's rules live in `queueCore.ts` with storage and network injected (IndexedDB + fetch in
the app; in-memory fakes in tests).

| State | Shown as | Leaves the device… |
|---|---|---|
| pending | **Saved on this device (not yet on the server)** | only when confirmed by the server, or when you discard it (with confirmation) |
| failed | Saved on this device (not yet on the server) — will retry (backoff 5 s → 30 min) | same |
| conflict | Not applied — needs your choice | same |
| rejected | Not saved — the server refused it | same (Dismiss… asks first) |
| synced | **Saved to the server** | pruned after 7 days |
| resolved | Resolved — the server's version was kept / Dismissed | pruned after 7 days |

- **Never silently expired or discarded:** pending, failed, conflict and rejected ops stay until
  the server confirms them or you discard them; `discard()` refuses unless `confirmed: true`.
- **Retry** (failed), **resolve** (conflict; needs a connection), **Export unsaved changes**
  (a JSON file `specular-unsynced-changes-<time>.json` with every unresolved op exactly as queued),
  then **Discard…** with an inline confirmation that offers *Export first*.
- Each flush also asks `/api/sync/status` about conflicts/rejections held here, so something
  settled on the server page (or by another tab) is reflected.
- A cut-off response body counts as no answer (retry), never as success.
- Status chip: "Offline · N saved on this device", "N not yet on the server" (conflicts and
  rejections count: they are unsaved work), "Session ended · sign in to send N changes".

### When sync happens (and what doesn't)
Sync runs when Specular is **open**: on page load, when the connection returns (`online` event),
when the app comes back to the foreground (`visibilitychange`), every 60 s while something waits,
and on *Sync now*. There is **no background sync**: iOS does not run web apps in the background and
Specular does not use the Background Sync API anywhere. On iPhone/iPad, changes are sent the next
time you open or return to Specular while online.

### Session expiry and sign-out
- **Session expired (401):** every op is kept exactly as it is; the chip says *Session ended · sign
  in to send N changes* and links to sign-in (returning to Devices); after signing in the queue is
  sent automatically. (Offline library copies are removed when the server reports you're signed
  out — a privacy rule from Sprint 04 — unsent changes are not.)
- **Sign out** (`src/components/s4/device/DeviceSignOut.tsx`): if anything is not yet on the server,
  a sheet says how many changes are saved only on this device and offers *Export to a file* and
  *Go to Sync status*; only *Sign out and remove them* continues. Then: the server session is
  ended, and this device's queue, offline library, artwork and Specular service-worker caches are
  cleared (`clearDeviceData({ discardQueue: true })`). The random device id is kept (not personal).
  With nothing unsynced, sign-out clears the same data without asking.
- Account switch: Specular has a single owner; signing in again after sign-out starts with an empty
  queue on that device.

## Backup/restore (for the data area)
`sync_receipt` must move from `VOLATILE_TABLES` (`src/lib/backup/inventory.ts`) to the backed-up
personal tables (`src/lib/repo/ecoBackup.ts` `ECO_TABLES`, fingerprints and restore), all columns:
`op_id` (PK), `device_id`, `action`, `args_hash`, `status`, `result`, `received_at`,
`resolved_at`, `resolution`, `media_id` (`media_id` references a media id: remap it like other
media references on restore; keep the row if the title is gone). Why: after a restore, a device
resending an op it already sent must get `duplicate` instead of applying it a second time.
`tests/s5-sync.test.ts` simulates a restore with receipts and checks exactly that. Restoring a
backup **older** than an op gives `unknown` → the device resends it and it is checked afresh
(conflict rules apply), never applied blindly over newer data.

## Concurrency
- Two devices mark the same episode: the first applies; the second is `conflict / taken`; keep-server
  resolves it; exactly one assessment row, the first device's date and rating kept.
- Two devices rate from the same version: the first applies; the second is `conflict / version`;
  "apply mine" works only against the version you looked at.
- Check + apply + receipt are one IMMEDIATE transaction; resolution is too.

## Tests (executed)
- `tests/s5-sync.test.ts` (21): repeated ops return real outcomes (interrupted request → duplicate
  with one record; rejected stays rejected; conflict stays conflict with current state; op-id reuse;
  Quick Capture online conflict/rejection then offline replay); action-reported conflicts recorded
  truthfully; pinned targets; unversioned ratings; two devices / same episode; two ratings; own
  chained ops; resolution keep-server / apply-mine with stale and fresh versions / repeat-safe /
  wrong op / unpinned target / atomic rollback on failure / transient fault; acknowledge; unknown op
  ids; receipts never pruned; restore-with-receipts replay; server listing.
- `tests/s5-sync-queue.test.ts` (12): the device queue against the real server functions with faked
  storage/network: offline, interrupted request, browser restart (same store, new queue), expired
  session, HTTP 500 backoff, rejected kept and only discarded with confirmation, pruning only
  confirmed history, two-device conflicts, stale "apply mine" and a lost reply to it, conflict
  settled on the server page, missing receipt → resend, sign-out export.
- `tests/s4-device-sync.test.ts`, `tests/s4-integration.test.ts`: Sprint 04 tests, unchanged, pass.
- `e2e/s5-sync.test.mjs` (Chromium, production build, port 3210): A1 offline capture → sync
  interrupted after the server applied it → retry → one record, honest UI states; A2 two browser
  contexts mark the same episode → conflict survives reloads → keep-server → one record, original
  watched time kept; A3 cookies cleared with a queued op → queue kept, re-login, synced; A4 sign-out
  with an unsynced change → warning, JSON export, then queue/library cleared and no private cache
  entries.
- `e2e/s4-device.test.mjs`, `e2e/s4-workflows.test.mjs`: updated for the intended changes (a
  repeated rejected op is `rejected`; chip wording) and pass.
