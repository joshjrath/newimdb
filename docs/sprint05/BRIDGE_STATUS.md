# Ecosystem Bridge — status (Sprint 05)

**Nothing is live.** No connection to a real Ash HQ or Specular HQ has been made or enabled. Every automated check uses
synthetic counterparts. Live connections wait for the owner's separate approval.

| Area | State | Notes |
|---|---|---|
| Three independent apps, no shared DB/auth/code | **Final** | architectural rule |
| Token hashing, expiry, rotation, AES-GCM outbound tokens | **Final** (in this app) | |
| HMAC + timestamp + nonce on writes | **Final** in this app · header names **provisional** | counterparts must agree |
| Scope names and permission matrix | **Provisional** | Sprint 05 added 2 export + 4 import scopes |
| Permission recheck before delivery, cancel/suspend | **Final** (in this app) | owner-visible in Sync history |
| Retention keep / hide / delete; active vs retained copies | **Final** (in this app) | |
| `authorizedBridgeRecords(kind)` as the only read path for imported context | **Final** (in this app) | |
| Change log (`bridge_change`) and hooks | **Final** (in this app) | hard deletes without hooks reconcile via snapshot |
| Feeds v2: snapshot/changes, page cursor, checkpoint, ack | **Provisional** | wire format needs counterpart sign-off |
| Per-event acknowledgement `{eventId, payloadHash, outcome}` | **Provisional** | hash definition must be agreed |
| Event-id reuse rejection | **Final** (in this app) | |
| Outbound SSRF guard, DNS pinning, no redirects, caps | **Final** (in this app) | |
| Resource payload schemas | **Provisional** (`schema_version: "1"`) | |
| Ash HQ leisure → planner hint | **Implemented, synthetic only** | suggestion only, never a calendar entry |
| Specular HQ research approval / work items | **Implemented, synthetic only** | never assignments |
| No implicit relay | **Final** | tested |
| Background delivery | **Not implemented, by design** | owner presses *Send pending notices now* |
| Live connections | **Not enabled** | awaiting owner approval |
| Rate limits and nonces | per process, in memory | resets on restart (acceptable for a single-owner app) |

## Known limitations
- Deletes made outside the hooked paths (e.g. hard deletes of titles, or an assistant proposal removing a queue item)
  are not in the change log; a counterpart reconciles them with a fresh snapshot (a complete snapshot is authoritative).
  Restores from Recently Deleted *are* picked up for journal excerpts and memories (by `undo_entry.restored_at`).
- Research *suggestions* (derived, not approved) are snapshot-only; approved research is incremental.
- Re-granting a scope does not re-activate copies withdrawn earlier until the other app sends them again.
- Protocol version stays `0.1`; Sprint 05 capabilities are feature flags so Sprint 04 counterparts keep working.
