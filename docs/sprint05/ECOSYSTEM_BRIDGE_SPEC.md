# Ecosystem Bridge — protocol specification v0.1 + Sprint 05 features (PROVISIONAL)

> **Status: provisional.** Entertainment OS, Ash HQ and Specular HQ are three independent apps: separate databases,
> separate sign-ins, separate code. Nothing here merges them. No live connection is enabled by this sprint; every
> test in this repository talks to **synthetic counterparts** (`src/lib/s5/bridge/counterpart.ts`, `MockCounterpart`).
> The Sprint 04 base specification is `docs/sprint04/ECOSYSTEM_BRIDGE_SPEC.md`; this document describes what Sprint 05
> adds and changes. What is final and what is still provisional: [BRIDGE_STATUS.md](BRIDGE_STATUS.md).

## 1. Versioning and features
- The protocol version stays **`0.1`** (header `X-Bridge-Protocol: 0.1`). Sprint 05 additions are **additive** and are
  advertised as feature flags by `GET /api/bridge/v1/hello`:
  `protocol.features = ["changes-feed", "feed-checkpoint-ack", "event-ack", "event-id-content-check", "scope-recheck-before-delivery"]`.
  A counterpart that does not know a feature keeps working with the Sprint 04 behaviour (legacy feed paging).
- App ids: `entertainment_os`, `ash_hq`, `specular_hq` (`mock` = synthetic only). Stable ids: `eos:<kind>:<uid>`.
- Unknown request fields are still rejected (strict schemas); new fields need a new `schema_version`.

## 2. Permission enforcement (1.2)
- **Recheck before every delivery.** Each outbound event is claimed in an `IMMEDIATE` SQLite transaction that also
  re-reads the connection status, the event's scope grant and the relay rule. Only then is the attempt counted and
  leased (60 s). If the scope is no longer granted → `cancelled` (reason recorded); if the connection is paused →
  `suspended`; if the event would relay another app's data → `cancelled`. Such events are **never sent**.
- **Revoking a scope** (`setScope(…, false)`) cancels every waiting event of that scope in the same transaction
  (events queued before Sprint 05 without a stored scope are matched by resource). Re-granting never resurrects them.
- **Pausing** suspends waiting events; resuming releases them to `pending`, or cancels those whose scope went meanwhile.
- **Imported copies** (`bridge_record`) carry the scope they arrived under and an `authorized` flag. They are used for
  suggestions, search, assistant and planning **only** through `authorizedBridgeRecords(kind)`, which joins live on:
  active connection + `authorized = 1` + not deleted + scope granted now. A stale flag therefore cannot leak a copy.
- **Retention** (`bridge_connection.retention`): `keep` (default — withdrawn copies stay as *retained historical copies*,
  visible in Connected apps, never used), `hide` (kept but not shown), `delete` (withdrawn copies removed at once).
  The UI always distinguishes *actively authorised* from *retained historical copy*.
- **Disconnect** (separate from single-scope revoke): status `revoked`, token hash cleared, all scopes revoked, waiting
  events cancelled, copies withdrawn (and deleted if retention = delete), feed checkpoints deleted. A revoked
  connection never syncs again (401 on every request).
- **In-flight events and remote copies after revocation:** an event already on the wire when the scope is revoked
  may still arrive (it was claimed before the revoke committed). Anything the other app already received stays in that
  app until it deletes it — Entertainment OS cannot reach into another app's database. For feeds, the next pull shows
  tombstones for items that left the shared set (memories un-approved, journal excerpt approval withdrawn, a watchlist
  unshared); a revoked feed scope returns 403 so the counterpart should drop its mirror of that resource.

## 3. Sync reliability (1.3)
### 3.1 Durable change log
Every shareable change is noted in `bridge_change(seq, resource, resource_id, op, changed_at)` via
`noteBridgeChange(resource, id, op)`. Ops: `upsert | delete | reorder`. Hooks exist for queue removal and reordering,
list item removal and list deletion, watchlist (un)sharing per connection, memory share changes, journal excerpt
approval (JOURNAL area) and research approval.

### 3.2 Feeds v2
`GET /api/bridge/v1/feeds/<resource>?mode=snapshot|changes&since=<checkpoint>|acked&cursor=<page cursor>&limit=1..200`
- **Snapshot** (`mode=snapshot`): the full current shared set, keyset-paged. The last page has `end_of_feed: true` and a
  **checkpoint**. A complete snapshot is authoritative: anything not in it is gone.
- **Changes** (`mode=changes&since=…`): everything that changed after the checkpoint — change-log rows plus records whose
  `updated_at` (or their title's `updated_at`) moved, including historical corrections to old records. Each id is
  resolved to its **current** state: an item (with a content `version`) or a tombstone. A 2-second overlap window
  protects against clock skew; receivers must treat the same `(id, version)` as a no-op.
- **Page cursor vs checkpoint.** `next_cursor` is opaque, HMAC-bound to the connection and resource, and expires after
  15 minutes (410 `cursor_expired` → restart from the last checkpoint). It must never be stored. The **checkpoint**
  (`cp1.<seq>.<ms>.<mac>`) is durable and only issued at end of feed.
- **Acknowledge** with signed `POST /api/bridge/v1/feeds/<resource>/ack` `{ "checkpoint": "…" }`. Forward-only (409 if
  older). Sets `bridge_cursor.snapshot_complete = 1`. `since=acked` resumes from the acknowledged checkpoint after an
  interruption — nothing is skipped and nothing is processed twice (versions).
- **Watchlist**: items are keyed `queue:<titleUid>` / `list:<listId>:<titleUid>`, carry `position`; a reorder re-emits
  the affected items; removal or unsharing produces tombstones — only to connections that had the item shared.
- Resources with v2 paging: completions, activity, time, watchlist, memories, journal_excerpt, releases, franchises,
  research. Snapshot-only: interests, recommendations, stats, goals.
- The Sprint 04 paging (`?cursor=` without `mode`) still works for every resource.

### 3.3 Outbound delivery and acknowledgements
A 2xx or 409 status is **not** delivery. The counterpart must return, per event:
`{ "eventId": "…", "payloadHash": "<sha256 hex of the exact JSON body sent>", "outcome": "accepted|rejected|conflict|already_applied" }`
(top level, or `{ack}`, or `{results:[{ack}]}`). Mismatched or missing acknowledgements mark the event `failed` with a
retry at `next_attempt_at` (1 min × 2ⁿ⁻¹, cap 6 h, 8 attempts, then "Gave up"). `rejected` and `conflict` are final and
visible. Entertainment OS returns the same acknowledgement shape for events it receives.

### 3.4 Event-id reuse
The same `event_id` with the same content → `already_applied`; with different content → `rejected`
(`event_id_reuse`, HTTP 409 for single events). Both sides enforce it (the synthetic counterpart demonstrates the
receiver side; Entertainment OS computes content hashes deterministically so its own retries are identical).

### 3.5 Ordering, offline, conflicts
Outbound events are delivered in queue order, one claim at a time. Inbound conflicts remain explicit (`version`
comparison). After an interruption a counterpart resumes from its acknowledged checkpoint; an expired page cursor
is never fatal.

## 4. Security (1.4)
See [BRIDGE_SECURITY_REVIEW.md](BRIDGE_SECURITY_REVIEW.md). Summary: token hashes at rest; outbound tokens AES-256-GCM
with `BRIDGE_SECRET_KEY`; HMAC + timestamp + nonce on every write (including feed acks); scope enforcement on every
request and before every delivery; inbound rate limit; outbound only to the connection's **approved host**, HTTPS only,
DNS resolved once, private/loopback/link-local/CGNAT/metadata refused, the validated IP pinned for the connection
(defeats DNS rebinding), no redirects, 10 s timeout, 64 KB response cap. Node built-ins only.

## 5. Integration contracts
- Ash HQ ← Entertainment OS: activity, time, completions, stats, franchises, releases, watchlist (selected lists only),
  goals/challenges, approved memories, approved journal excerpts (excerpt + date + linked titles only), recommendations.
- Ash HQ → Entertainment OS: leisure windows (with `tz`, optional `valid_until`), interests, goals, vacations, shared
  interests (names only, ≤10 first names), time constraints. Never People, Health, Wealth or Journal data.
- Entertainment OS → Specular HQ: franchise interests (research-linked only), upcoming franchise releases, research
  possibilities, approved research. Always suggestions: `assignment`, `deadline`, `schedule` are `null`, `action: "none"`.
- Specular HQ → Entertainment OS: research priorities, research requests, content context. Shown separately as
  *work items*; never mixed into the personal library, search, recommendations or planner.
- **No implicit relay**: data received from one app is never sent to the other. Enforced by lineage/`derived_from`
  checks at queue time and again at delivery (`relayAllowed`). See [PERMISSION_MATRIX.md](PERMISSION_MATRIX.md).

Field-level contracts: [API_CONTRACTS.md](API_CONTRACTS.md).
