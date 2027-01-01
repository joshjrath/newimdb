# Ecosystem Bridge & external imports — security review (Sprint 04)

> Protocol status: **PROVISIONAL v0.1**. Reviewed against the Sprint 04 §19 security requirements. Verified by `tests/s4-bridge.test.ts`
> (23 tests) and `tests/s4-imports.test.ts` (10 tests), all against fictional data and synthetic counterparts.

| Requirement | Implementation | Test |
|---|---|---|
| Least privilege, read-only by default | No scopes granted on create; every scope read-only; matrix limits what can ever be granted | "enforces the permission matrix", "scope enforcement" |
| Explicit authorization per scope | Per-scope switches; grant/revoke audited | "scope enforcement" |
| Token secrecy | 256-bit random, shown once, only SHA-256 stored; constant-time compare | "stores only the token hash" |
| Expiry & rotation | 90-day expiry; rotation invalidates old token instantly | "revocation, rotation, pausing and expiry" |
| Revocation effective immediately | DB read on every request; disconnect clears hash + scopes in one transaction | same, "other app can disconnect" |
| Secure storage of third-party tokens | AES-256-GCM, key from `BRIDGE_SECRET_KEY` (≥32 chars); refused without key | "encrypts outbound tokens at rest" |
| Request integrity & replay protection | HMAC-SHA256 over ts.nonce.body; ±5 min window; nonce table per connection | "replay is rejected…" |
| Idempotency | unique `event_id`; duplicate returns earlier status | "idempotent re-delivery" |
| Loop prevention | lineage check; outbound lineage starts with `entertainment_os` | "loop prevention" |
| No relaying / impersonation | `origin_app` must equal the connection's app | "can't relay another app's data" |
| Input validation (untrusted imports) | Strict zod envelope + per-resource data schemas, size limits (256 KB, 100 events) | "rejects forbidden resources and unexpected fields" |
| Rate limiting | 120 req/min token bucket per connection | "rate limits per connection" |
| SSRF | HTTPS only, no credentials, private/loopback/link-local/metadata/CGNAT/ULA blocked on literal and resolved addresses; redirects refused | "rejects non-HTTPS, private…", "outbound … blocked" |
| No arbitrary queries/actions | Fixed resource list; unknown → 404; feed SQL has no caller-controlled fragments (cursor is parsed and bound) | "scope enforcement" (`arbitrary_sql` → 404), invalid cursor → 400 |
| Data minimisation | Feeds omit ratings, review text, notes, places, people, shared-space sessions; memories only when approved | "never exports review text…", "memory approved for sharing" |
| Ash data never reaches Specular HQ | Copies never appear in feeds; Specular can't hold personal scopes | matrix test |
| No auto-assignments | Research suggestions carry `assignment: null`, `action: "none"`; no writes to plans/queue/goals/notifications | "franchise release → research suggestion" |
| Prompt injection | Imported text is stored as data and never sent to an AI model by this area; any future AI use must treat copies as untrusted | — (design) |
| Auth bypass | Bridge endpoints never accept the owner cookie as credentials; owner endpoints require session + same-origin | — (design; owner routes use `ownerApi`) |
| HTTPS-only | Production requires `x-forwarded-proto: https` on bridge endpoints | — (design) |
| Audit | grant/revoke/rotate/pause/pull/apply/rollback/disconnect in `audit_event`; events in `bridge_event` | history test |

### Imports
- No passwords or scraping. Steam live uses the documented Web API with a server-side key (never logged/returned); everything else is a user-supplied export.
- XML: MyAnimeList parser is regex-based (no entity expansion) and rejects `<!DOCTYPE`/`<!ENTITY` (XXE-safe).
- Files ≤ 25 MB, ≤ 10,000 rows per batch; CSV via the existing RFC-4180 parser.
- Personal values never overwritten (SQL guard `WHERE col IS NULL OR col = ''`); rollback refuses on later edits.

### Known gaps / follow-ups
- Rate-limit buckets and the nonce window are per process (fine for the single-instance deployment; a multi-instance deployment needs shared state).
- `version` ordering is lexicographic — counterparts must send fixed-width UTC timestamps (coordination item).
- `/api/bridge/v1/*` currently needs a middleware exclusion to be reachable without the owner cookie (integration request).
- Backups: token hashes are low-value but should be excluded or clearly marked; `outbound_token_enc` is useless without `BRIDGE_SECRET_KEY`, which must never be in a backup.
