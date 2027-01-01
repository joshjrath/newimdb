# Ecosystem Bridge — protocol specification v0.1 (PROVISIONAL)

> **Status: PROVISIONAL.** Neither Ash HQ (Sprint 10) nor Specular HQ has shared a specification with Entertainment OS yet.
> This document describes the interface Entertainment OS implements today and tests against **synthetic counterparts**
> (`src/lib/s4/bridge/mock.ts`, `tests/fixtures/bridge/`). It is a proposal to be agreed, not a final protocol.
> Open points: [COORDINATION_REQUIREMENTS.md](COORDINATION_REQUIREMENTS.md).

## 1. Principles
- Three independent apps: **Entertainment OS** (`entertainment_os`), **Ash HQ** (`ash_hq`), **Specular HQ** (`specular_hq`).
  No shared database, no shared sign-in, no merged backups. Each app is authoritative for its own records.
- Communication only through fixed, versioned, documented HTTP resources. No query language, no remote actions.
- Least privilege: every scope is read-only and granted individually by the owner; nothing is granted by default.
- Imported data is untrusted, validated strictly, and stored as **separate copies** with origin, version and lineage.
  Copies are never written into the receiving app's authoritative tables automatically; they surface as suggestions.

## 2. Identity and versioning
| Item | Value |
|---|---|
| Protocol version | `0.1` (header `X-Bridge-Protocol: 0.1`) |
| Negotiation | `GET /api/bridge/v1/hello?versions=0.1,0.2` → `{ protocol: { supported, chosen, status: "provisional" } }`; `406` if none match |
| App ids | `entertainment_os`, `ash_hq`, `specular_hq` (`mock` = synthetic test counterpart only) |
| Stable external ids | `eos:<kind>:<uid>` e.g. `eos:title:3f1c…`, `eos:memory:…`, `eos:franchise:…`. Built from immutable uids, never database row ids |
| Ownership | The origin app is authoritative for a resource; receivers keep copies (`bridge_record`) and never write back |
| Timestamps | UTC ISO-8601 with `Z`; an optional IANA `tz` field carries the user's zone where relevant (leisure windows) |
| Schema compatibility | `schema_version: "1"` per event; additive fields require a new schema version (unknown fields are rejected in v0.1) |

## 3. Authentication and authorization
- **Connection**: created by the owner in *Studio → Connected apps*. Produces a random 256-bit bearer token
  (`eosb_…`, shown once). Only `SHA-256(token)` is stored (`bridge_connection.inbound_token_hash`).
- **Expiry & rotation**: tokens expire after 90 days; *New token* rotates immediately (the old token fails on the next request).
- **Revocation**: *Disconnect* clears the token hash and revokes all scopes in one transaction. Every request re-reads the
  connection, so revocation, pausing and rotation are effective on the very next request.
- **Scopes**: see [PERMISSION_MATRIX.md](PERMISSION_MATRIX.md). A scope outside an app's matrix row can't be granted at all.
- **Outbound tokens** (tokens the *other* app issues to us, for webhooks) are stored AES-256-GCM encrypted with a key derived
  from `BRIDGE_SECRET_KEY`. Without that key outbound delivery is off and labelled *unconfigured*.

## 4. Transport security
- HTTPS only (production rejects non-HTTPS via `x-forwarded-proto`). Counterpart base URLs must be `https://`, contain no
  credentials, and neither the literal nor any DNS-resolved address may be private, loopback, link-local, CGNAT, multicast
  or cloud-metadata (SSRF guard, checked at save time and before every send). Redirects are refused.
- Writes (events, remote disconnect) are **signed**: `X-Bridge-Timestamp` (unix seconds), `X-Bridge-Nonce` (16–100 url-safe chars),
  `X-Bridge-Signature: sha256=<hex HMAC-SHA256(key = hex SHA-256(token), "<ts>.<nonce>.<raw body>")>`.
  Requests outside a ±5-minute window are rejected (`stale`), a reused nonce is rejected (`replay`, HTTP 409).
- Rate limit: token bucket, 120 requests/minute per connection → `429` with `Retry-After`.
- Bodies: JSON only, ≤ 256 KB, ≤ 100 events per request.

## 5. Resources
### 5.1 Feeds served by Entertainment OS (pull, read-only)
`GET /api/bridge/v1/feeds/<resource>?cursor=<opaque>&limit=<1..200>` with `Authorization: Bearer <token>`.

Response:
```json
{ "protocol": "0.1", "resource": "completions", "items": [ { "id": "eos:completion:<uid>", "type": "completion",
  "updated_at": "…Z", "data": { … }, "provenance": { "origin_app": "entertainment_os", "authoritative": true, "basis": "recorded" },
  "lineage": ["entertainment_os"] } ], "tombstones": [ { "id": "eos:memory:<uid>", "deleted_at": "…Z" } ],
  "next_cursor": "<opaque or null>", "snapshot": false, "generated_at": "…Z", "notice": "…" }
```
Cursors are keyset-based on `(updated_at, id)`; `snapshot: true` feeds (interests, recommendations, stats) are recomputed
and return everything on each call. Field lists per resource: [API_CONTRACTS.md](API_CONTRACTS.md).

### 5.2 Events accepted by Entertainment OS (push, signed)
`POST /api/bridge/v1/events` — one envelope or `{ "events": [ … ] }`:
```json
{ "protocol": "0.1", "event_id": "ash-evt-00000001", "type": "upsert", "resource": "leisure_window",
  "resource_id": "ash-lw-100", "origin_app": "ash_hq", "lineage": ["ash_hq"], "occurred_at": "2027-01-01T10:00:00Z",
  "tz": "Europe/London", "schema_version": "1", "version": "2027-01-01T10:00:00Z", "data": { … } }
```
Per-event result: `applied | duplicate | skipped | conflict | rejected(code)`.

- **Idempotency**: `event_id` is unique; a repeat returns `duplicate` with the earlier outcome. Outbound deliveries also send `Idempotency-Key`.
- **Loop prevention**: if `lineage` already contains `entertainment_os` the event is `skipped`. Outbound events start with lineage `["entertainment_os"]`; relaying apps must append themselves.
- **Origin**: `origin_app` must equal the authenticated connection's app (no relaying other apps' data).
- **Stale writes**: `version` is compared lexicographically (use fixed-width UTC timestamps); an event older than the held copy is a `conflict` and is not applied.
- **Deletes**: `type: "delete"` tombstones the copy (`deleted_at`), keeping an audit trail.

### 5.3 Remote disconnect
`POST /api/bridge/v1/disconnect` (signed, empty JSON body allowed) — the counterpart ends the connection; copies are kept and marked.

### 5.4 Outbound notices (optional)
When a connection has a base URL and an outbound token, and `BRIDGE_SECRET_KEY` is set, Entertainment OS can POST the same
envelope shape to `<base_url>/bridge/v1/events`, signed with the counterpart's token. Delivery happens only when the owner
presses *Send pending notices now* (no background job), retries with exponential backoff (1 min × 2ⁿ, capped at 6 h, max 8 attempts).

## 6. Offline, retries, conflicts
- Pull feeds are resumable: keep `next_cursor`; a dropped connection simply re-requests the same cursor.
- Pushes are idempotent by `event_id`; retry freely after network errors.
- Conflicts are explicit (`conflict` status, visible in sync history); nothing is last-write-wins silently.

## 7. Disconnect, deletion, audit
- Disconnect revokes immediately. The owner chooses to **keep** received copies (marked as from a disconnected app, excluded
  from suggestions) or **remove** them. The owner's own records are never touched.
- Un-approving a shared memory produces a tombstone in the `memories` feed.
- Every grant, revoke, rotation, pull, apply and disconnect is written to `audit_event`; events are kept in `bridge_event`
  (sync history, pulls bounded to the last 1,000 per connection).

## 8. What is deliberately NOT in v0.1
Unified authentication, shared databases, cross-app writes into authoritative records, arbitrary queries or actions,
automatic production assignments / scripts / publishing / employee notifications, People / relationship / financial /
health / journal / communications data, employee / contractor / payroll / confidential business data.
