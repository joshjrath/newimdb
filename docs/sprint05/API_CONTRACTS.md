# API contracts (Sprint 05 additions, provisional v0.1)

Base: `/api/bridge/v1`. All requests: `Authorization: Bearer <connection token>`, `X-Bridge-Protocol: 0.1`, HTTPS.
Writes are signed (`X-Bridge-Timestamp`, `X-Bridge-Nonce`, `X-Bridge-Signature: sha256=HMAC(sha256hex(token), "<ts>.<nonce>.<body>")`).
Sprint 04 contracts (`docs/sprint04/API_CONTRACTS.md`) remain valid.

## GET /hello
Adds `protocol.features: string[]` (see spec §1).

## GET /feeds/{resource}
Query: `mode=snapshot|changes` (optional; omitted = Sprint 04 paging), `since=<checkpoint>|acked` (changes),
`cursor=<page cursor>`, `limit=1..200` (default 100). Other `mode` values → 400.
```json
{ "protocol": "0.1", "resource": "watchlist", "mode": "changes",
  "items": [ { "id": "eos:watchlist:queue:<titleUid>", "type": "watchlist_item", "updated_at": "…Z", "version": "<16 hex>",
               "data": { "list": "Up next", "position": 0, "title": { … } }, "provenance": { … }, "lineage": ["entertainment_os"] } ],
  "tombstones": [ { "id": "eos:watchlist:queue:<titleUid>", "deleted_at": "…Z" } ],
  "next_cursor": null, "end_of_feed": true, "checkpoint": "cp1.<seq>.<ms>.<mac>", "snapshot": false,
  "generated_at": "…Z", "notice": "…" }
```
Errors: 400 (tampered/foreign cursor or checkpoint, bad mode), 403 scope not granted, 409 `no_checkpoint`
(`since=acked` before any ack), 410 `cursor_expired` (restart from last checkpoint), 429 rate limited.

### Resource payloads added in Sprint 05
| Resource | `data` fields |
|---|---|
| `goals` (snapshot) | active goals/challenges: title, kind, metric, target, progress, dates |
| `journal_excerpt` | `excerpt, entry_date, date_precision, approved_at, titles` |
| `research` (approved) | `franchise, title, note, approved_at, assignment: null, deadline: null, schedule: null, action: "none"` |
Each item has `version` = first 16 hex of SHA-256 of `data`; receivers deduplicate by `(id, version)`.

## POST /feeds/{resource}/ack (signed)
Body `{ "checkpoint": "cp1…" }` (≤ 4 KB). 200 when stored; 409 if older than the stored checkpoint or a replayed
nonce; 400 if malformed or belonging to another connection.

## POST /events (signed)
Sprint 05 import payloads (strict):
| Resource | `data` |
|---|---|
| `leisure_window` | `weekday?` 0–6 or `date?` YYYY-MM-DD, `start` HH:MM, `end` HH:MM, `tz` IANA, `valid_until?` UTC, `note?` |
| `shared_interest` | `name`, `people?` (≤10 first names), `valid_until?` |
| `time_constraint` | `kind: no_sessions_after|no_sessions_before|max_session_minutes|quiet_day`, `time?`, `minutes?`, `weekday?`, `tz`, `valid_until?`, `note?` |
| `research_request` | `topic`, `franchise?`, `detail?`, `priority?` |
| `content_context` | `topic`, `summary`, `franchise?` |
Each result adds `ack: { eventId, payloadHash, outcome, reason? }` (`payloadHash` = SHA-256 hex of `JSON.stringify(event)`,
which equals the raw body for a single-event POST). Single-event POSTs also return the ack fields at the top level.
Reusing an `event_id` with different content → `rejected`, code `event_id_reuse` (409 for single events).

## Outbound: POST {base_url}/bridge/v1/events (what counterparts must implement)
Entertainment OS sends one signed envelope per request with `Idempotency-Key: <event_id>`. The counterpart **must**
answer `{ eventId, payloadHash, outcome }` where `payloadHash` is the SHA-256 hex of the exact body received.
Any other answer (bare 2xx, 409, mismatched hash/id, >64 KB, >10 s, redirect) is a failed delivery, retried with backoff.

## Owner actions (`POST /api/eco`, session-authenticated; not part of the protocol)
`bridge.retention {id, retention}`, `bridge.reauthorize {id}`, `bridge.copiesState {id}`,
`bridge.events {id, page?, filter?: all|waiting|problems|cancelled}`, `bridge.checkpoint {id}`, `bridge.research {}`,
`bridge.research.approve {key, note?}`, `bridge.research.unapprove {key}`, `bridge.workItems {}`, `bridge.leisure {}`,
`bridge.disconnect {id, keepImported? | retention?}`, `import.preview {…, provenance?: file|fixture|mock}`.
