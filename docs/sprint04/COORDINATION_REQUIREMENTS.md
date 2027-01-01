# Ecosystem Bridge — coordination requirements (Ash HQ Sprint 10, Specular HQ)

Entertainment OS implements **provisional v0.1**. These points must be agreed before the protocol can be called final.
Until then no app should treat v0.1 as frozen.

| # | Topic | Entertainment OS proposal | Needs agreement from |
|---|---|---|---|
| 1 | Version negotiation | `GET /hello?versions=…`, header `X-Bridge-Protocol` | both |
| 2 | App ids | `entertainment_os`, `ash_hq`, `specular_hq` | both |
| 3 | External id format | `<app prefix>:<kind>:<immutable uid>` (`eos:` here); each app picks its prefix | both |
| 4 | Token issuance | each app issues its own inbound tokens; exchange by copy/paste; 90-day expiry | both |
| 5 | Signing | HMAC-SHA256, key = hex SHA-256(token), message `ts.nonce.body`, ±5 min | both |
| 6 | Event envelope | fields in API_CONTRACTS.md; `schema_version` per event | both |
| 7 | `version` ordering | fixed-width UTC ISO timestamps (lexicographic = chronological) | both |
| 8 | Lineage | append own app id when relaying; drop if own id present | both |
| 9 | Resource names & shapes | leisure_window, interest, entertainment_goal, vacation (Ash); research_priority, availability (Specular) | each |
| 10 | Feeds Ash HQ wants | activity, time, completions, watchlist, franchises, interests, memories, releases, recommendations, stats | Ash HQ |
| 11 | Feeds Specular HQ wants | franchises (business), releases, research (suggestions only) | Specular HQ |
| 12 | Webhook path on counterparts | `<base>/bridge/v1/events` | both |
| 13 | Deep links | `https://<eos>/studio/connections/open?id=eos:<kind>:<uid>`; counterparts to publish theirs | both |
| 14 | Deletion semantics | tombstones in feeds; `delete` events; receiver keeps audit | both |
| 15 | Disconnect | remote `POST /disconnect` (signed); owner chooses keep/remove copies locally | both |
| 16 | Rate limits | 120 req/min per connection, `429` + `Retry-After` | both |
| 17 | Time zones | UTC on the wire; IANA `tz` field for human-time resources | Ash HQ |
| 18 | Cross-platform notifications, permission-aware search, AI on approved data | not implemented in v0.1; propose as v0.2 resources | both |
| 19 | App switcher | each app links to the others' base URLs only; no shared session | both |
| 20 | Privacy boundary | Ash data never reaches Specular HQ; employee/payroll data never reaches Entertainment OS | both |
