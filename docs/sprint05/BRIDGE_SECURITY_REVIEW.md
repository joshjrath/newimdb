# Ecosystem Bridge — security review (Sprint 05)

Scope: `src/lib/s4/bridge/**`, `src/lib/s5/bridge/**`, `src/app/api/bridge/**`, bridge owner actions.
Method: code review plus executed tests (`tests/s4-bridge.test.ts`, `tests/s5-bridge.test.ts`,
`tests/s5-bridge-net.test.ts`, `e2e/s5-bridge.test.mjs`). No live systems were contacted.

| Threat | Control | Evidence (executed) |
|---|---|---|
| Token theft from DB | only SHA-256 of inbound tokens stored; outbound tokens AES-256-GCM (`BRIDGE_SECRET_KEY`) | s4 tests |
| Forged / replayed writes | HMAC over `ts.nonce.body`, ±5 min window, nonce reuse → 409; feed acks signed too | s5 "replay of the signed ack" |
| Over-broad access | scope checked on every request; matrix limits grantable scopes | s4 + s5 tests |
| Sending after revoke | scope/status/relay rechecked inside the claim transaction; revoke cancels waiting events | Workflow I (unit + e2e) |
| Using revoked imported data | `authorizedBridgeRecords` live join on active connection + granted scope | "stale flag refused by live scope check" |
| Relay between apps | lineage + `derived_from` checks at queue and delivery | "No implicit relay" |
| False delivery (2xx/409) | per-event ack with eventId + payloadHash required | ack tests (5 bad behaviours) |
| Event-id reuse | content hash compared on both sides | inbound + outbound tests |
| SSRF: other host | only the connection's approved host | net test |
| SSRF: private targets | DNS resolved; private, loopback, link-local, CGNAT, ULA, metadata refused; any bad answer refuses all | net test (8 addresses + mixed) |
| DNS rebinding | resolve once, pin validated IP via custom `lookup`, SNI/Host kept | net test (lookup called once; pinned request reaches pinned IP) |
| Redirect to metadata | 3xx refused, never followed | real localhost server test |
| Slow / huge responses | 10 s timeout, 64 KB cap | real localhost server tests |
| Plain HTTP | refused outbound (localhost only with `BRIDGE_ALLOW_LOCALHOST=1` **and** not production); inbound requires HTTPS | net test |
| Flooding | 120 req/min token bucket per connection | "inbound rate limiting applies to events" |
| Pagination cursor abuse | HMAC-bound to connection + resource, 15-min expiry; checkpoints MAC'd | cursor/checkpoint test |
| Journal leakage | only approved excerpt + date + linked titles; entry title/body never read by the feed | journal tests |
| Specular HQ reading personal data | matrix forbids; feeds 403 | e2e G |

## Residual risks
- Nonce and rate-limit state are per process (reset on restart). Acceptable for a single-owner, single-process app.
- An event claimed just before a revoke commits may still be delivered (documented in-flight window, ≤ one request).
- Remote copies cannot be deleted from here; depends on counterpart behaviour (see COORDINATION_REQUIREMENTS.md).
- The HMAC key is derived from the bearer token; a leaked token allows signing until rotated. Rotation is immediate.
- Payload hash definition (exact body bytes) must be agreed with counterparts before going live.

No new npm dependencies (node built-ins only: `crypto`, `dns`, `http`, `https`, `net`).
