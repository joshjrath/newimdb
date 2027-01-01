# Integration architecture — external imports and the Ecosystem Bridge (Sprint 04)

> The Ecosystem Bridge protocol is **PROVISIONAL** (v0.1). External imports are file/API based and final for this sprint.

## Modules
| Path | Role |
|---|---|
| `src/lib/s4/imports/types.ts` | Normalised `ImportItem`, preview/rollback shapes, source status labels |
| `src/lib/s4/imports/parsers.ts` | Steam, PlayStation, Xbox, AniList, MyAnimeList, Letterboxd (reuses `domain/letterboxd`), Goodreads, StoryGraph |
| `src/lib/s4/imports/engine.ts` | Preview (dry run) → decisions → apply → rollback; duplicate detection; conflict/fill rules |
| `src/lib/s4/imports/status.ts` | Honest per-source status; optional live Steam fetch |
| `src/lib/s4/bridge/protocol.ts` | Version, app ids, resource catalogue, permission matrix, strict schemas, `eosId` |
| `src/lib/s4/bridge/tokens.ts` | Token generation/hashing, HMAC signing, AES-GCM for outbound tokens |
| `src/lib/s4/bridge/urls.ts` | SSRF guard (HTTPS, public addresses only) |
| `src/lib/s4/bridge/connections.ts` | Connections, scopes, rotation, pause, disconnect (keep/remove copies), watchlist selection |
| `src/lib/s4/bridge/auth.ts` | Bearer auth (DB read every request), scope checks, signature + nonce, rate limiting |
| `src/lib/s4/bridge/feeds.ts` | Read-only feeds with keyset cursors and minimal fields |
| `src/lib/s4/bridge/inbound.ts` | Event intake → `bridge_record` copies; idempotency, loops, conflicts; pull logging |
| `src/lib/s4/bridge/outbox.ts` | Optional signed webhooks, retries/backoff; `memoryShareChanged` hook |
| `src/lib/s4/bridge/suggestions.ts` | Read-only suggestions from copies (leisure windows, vacations, research) |
| `src/lib/s4/bridge/status.ts` | Status dashboard, sync history, imported copies |
| `src/lib/s4/bridge/mock.ts` | Synthetic counterparts (MOCK) + "Run synthetic test" |
| `src/lib/s4/bridge/http.ts` + `src/app/api/bridge/v1/*` | Server-to-server endpoints |
| `src/app/api/bridge/owner/route.ts` | Owner-only async operations (live Steam, sync now, synthetic test) |
| `src/lib/intel/actions/s4-bridge.ts` | Owner actions (`import.*`, `bridge.*`) via `POST /api/eco` |
| `src/app/studio/imports`, `src/app/studio/connections` | Screens; `src/components/s4/bridge/*` client components and `AppSwitcher` |

## Data (migration 33, additive)
`import_batch` (+ `import_record.batch_id`, `fields`), `bridge_connection`, `bridge_scope`, `bridge_event`, `bridge_cursor`,
`bridge_record`, `bridge_nonce`. Imported copies live **only** in `bridge_record`; personal tables are untouched by the Bridge.

## Import flow
1. **Preview** (`import.preview`): parse → match each item (source external id → provider ids MAL/AniList/ISBN/Steam →
   normalised title + year, kind-compatible) → classify `create | link | skip` with reasons. Writes only an `import_batch`
   row (`status = 'preview'`) containing the full preview. Library untouched.
2. **Review**: paged (≤200 rows per page) with filters. Differences show *yours vs export — yours kept*. Title-only matches
   and ambiguous names default to *skip* and wait for a decision. Fills are opt-in per field per row.
3. **Apply** (`import.apply`, one transaction): create new titles (with converted rating/status/date/review only for *new*
   titles), link matches (external ids recorded), fill ticked empty fields with `UPDATE … WHERE col IS NULL OR col = ''`,
   and upsert `import_record` with the full incoming payload and conflicts. Rollback data (created ids, review rows before/after,
   inserted external ids, prior import records, created-row stamps) is stored in the batch.
4. **Rollback** (`import.rollback`): refuses if any affected record changed since apply; otherwise restores the exact prior rows
   and deletes created titles (cascade). Idempotent.
5. **Incremental re-import**: same source + external id + content hash → *unchanged* (skipped).

Reference-only values (never applied): platform playtime, achievements, source progress, source rating text.

## Bridge flow
```
Ash HQ / Specular HQ ──GET /feeds/<r> (bearer)──────────► feeds.ts ──► minimal, scoped, paged JSON
                    ──POST /events (bearer + HMAC)────► inbound.ts ──► bridge_record (copies) ──► suggestions.ts (read-only UI)
Entertainment OS ──(owner presses "send")──► outbox.ts ──► POST <base>/bridge/v1/events (signed, SSRF-checked)
```
No background jobs: nothing runs unless a counterpart calls in or the owner acts, so `DATA_FREEZE`/`BACKGROUND_JOBS` are unaffected.

## Integration points for other areas
- Memory area: call `memoryShareChanged(db, uid, shared)` when `memory.share_ash` changes (tombstones for un-approval).
- Planner/Life: `leisureWindows()` / `vacations()` can be shown as suggestions (never auto-create plans).
- Shell: mount `<AppSwitcher />` (server component) in the top bar; add nav/palette entries for `/studio/imports` and `/studio/connections`.
- Middleware: `/api/bridge/v1/` must bypass the owner-cookie redirect (server-to-server bearer auth) — see handback.
- Backup: include `import_batch`, `import_record.batch_id/fields`, `bridge_*` (except `bridge_nonce`), and treat
  `inbound_token_hash` / `outbound_token_enc` as secrets (see BRIDGE_SECURITY_REVIEW.md).
