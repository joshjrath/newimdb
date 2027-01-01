# Integration architecture (Sprint 05)

```
   Ash HQ (separate app)             Entertainment OS                     Specular HQ (separate app)
   ─────────────────────   signed    ───────────────────────────────────   signed   ─────────────────────────
   pushes life context  ───events──▶ inbound.ts → bridge_record (copies)  ◀─events── research requests/context
   pulls feeds          ◀──feeds──── feeds.ts (v1) / s5/feeds.ts (v2)      ──feeds──▶ franchises/releases/research
   receives notices     ◀─notices─── outbox.ts → net.ts (pinned HTTPS)     ─notices─▶ approved research
```
No shared database, auth or code. Each arrow is authorised by a per-connection scope the owner grants in
*Studio → Connected apps* (`/studio/connections`).

## Modules
| Concern | File |
|---|---|
| Protocol constants, schemas, feature flags | `src/lib/s4/bridge/protocol.ts`, `src/lib/s4/contracts.ts` (scope lists) |
| Auth (token hash, HMAC, nonce, rate limit) | `src/lib/s4/bridge/auth.ts` |
| HTTP handlers (hello, feeds, feed ack, events, disconnect) | `src/lib/s4/bridge/http.ts`, `src/app/api/bridge/v1/**` |
| Connections, scopes, pause, reauthorise, disconnect | `src/lib/s4/bridge/connections.ts` |
| Permission effects, retention, authorised copies, relay rule | `src/lib/s5/bridge/permissions.ts` |
| Change log | `src/lib/s5/bridge/changes.ts` (`noteBridgeChange`), `src/lib/s5/bridge/hooks.ts` |
| Feeds v2, checkpoints | `src/lib/s5/bridge/feeds.ts` |
| Outbox and delivery | `src/lib/s4/bridge/outbox.ts` |
| Acknowledgements | `src/lib/s5/bridge/ack.ts` |
| Outbound network (SSRF, pinning) | `src/lib/s5/bridge/net.ts` |
| Ash leisure → planner | `src/lib/s5/bridge/leisure.ts`, `src/lib/intel/planner/index.ts` (`plan().ecosystem`), `LeisureHintCard.tsx` |
| Specular research approval / work items | `src/lib/s5/bridge/research.ts` |
| Status and history for the UI | `src/lib/s4/bridge/status.ts` |
| Synthetic counterparts (tests, "Run synthetic test") | `src/lib/s5/bridge/counterpart.ts`, `src/lib/s4/bridge/mock.ts` |
| UI | `src/app/studio/connections/page.tsx`, `src/components/s4/bridge/*` |
| Owner actions | `src/lib/intel/actions/s4-bridge.ts`, `src/lib/intel/actions/s5-bridge.ts` |

## Functions other areas use
- `authorizedBridgeRecords(kind, db?, limit?)` — the **only** sanctioned way for search, assistant and recommendations to
  read imported context. Returns `{ connectionId, app, kind, externalId, data, provenance: "mock"|"live", receivedAt, updatedAt }`.
- `activeLeisureWindows(now, db?)` and `leisureHint(now, db?)` — planner and history. Suggestions only.
- `specularWorkItems(db?)` — Specular HQ work items, kept apart from personal data.
- `noteBridgeChange(resource, id, op)` — any area that changes shareable data.

## Data flow rules
1. Received data is stored as copies in `bridge_record`, never merged into personal records.
2. Copies are used only while actively authorised; otherwise they are retained historical copies (or hidden/deleted).
3. Outbound data is computed at read time from the owner's records; only approved or explicitly shared material leaves.
4. Nothing from Ash HQ reaches Specular HQ and vice versa.
5. Nothing creates calendar entries, assignments, deadlines, publishing or notifications as a result of bridge data.
6. Delivery happens only when the owner presses *Send pending notices now*; there is no background sender.
