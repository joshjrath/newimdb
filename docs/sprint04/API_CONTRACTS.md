# Ecosystem Bridge — API contracts (PROVISIONAL v0.1)

Base path: `/api/bridge/v1`. All responses `Content-Type: application/json`, `Cache-Control: no-store`, `X-Bridge-Protocol: 0.1`.
Errors: `{ "error": "<message>", "code": "<code>" }`.

| Code | HTTP | Meaning |
|---|---|---|
| `unauthenticated` | 401 | missing/unknown token |
| `expired` | 401 | token past expiry |
| `revoked` | 401 | connection revoked |
| `paused` | 403 | owner paused the connection |
| `scope` | 403 | scope not granted / not allowed for this app |
| `signature` / `stale` | 401 | bad signature / timestamp outside ±5 min |
| `replay` | 409 | nonce reused |
| `rate_limited` | 429 | slow down (`Retry-After`) |
| `invalid` | 400/413/415 | body or data invalid |
| `resource` | 404 | unknown resource |
| `origin` | 403 | `origin_app` ≠ connection app |
| `version` | 400 | unsupported protocol header |

## GET /hello
No auth. `?versions=0.1` → `200 { app, protocol: { supported: ["0.1"], chosen: "0.1", status: "provisional" }, resources: { export: [...], import: [...] }, auth }`, `406` if no common version.

## GET /feeds/{resource}
Auth: bearer. Query: `cursor` (opaque), `limit` 1–200 (default 100). Item `data` per resource:

| resource | type | data fields | basis |
|---|---|---|---|
| activity | `activity` | `title{id,title,kind}`, `kind`, `started`, `ended`, `minutes` | recorded when minutes present |
| time | `recorded_time` | `day`, `minutes`, `sessions` | recorded |
| completions | `completion` | `title`, `completed_on` (nullable) | — |
| watchlist | `watchlist_item` | `title`, `list`, `lane`, `position` | — |
| franchises | `favourite_franchise` / `business_franchise_interest` | `name`, `kind`, `titles` | — |
| interests (snapshot) | `interest` | `name`, `weight` 0–1 | derived |
| memories | `memory` | `title`, `body`, `kind`, `date_precision`, `on_day`, `to_day`, `titles[]` + `tombstones[]` | — |
| releases | `release` | `title`, `event`, `kind`, `date`, `precision`, `status` | — |
| recommendations (snapshot) | `recommendation` | `title`, `year`, `kind`, `score` | derived |
| stats (snapshot) | `stats` | `completed_by_kind`, `recorded_minutes`, `titles` | recorded |
| research | `research_note`, `research_suggestion` | note: `title`, `body`, `kind`, `verification`, `tags`; suggestion: `franchise`, `title`, `release`, `precision`, `why`, `assignment: null`, `action: "none"` | derived (suggestions) |

## POST /events
Auth: bearer + signature headers. Body: envelope or `{ events: [...] }` (≤100). Envelope (strict):
`protocol "0.1"`, `event_id /^[A-Za-z0-9_\-:.]{8,100}$/`, `type upsert|delete`, `resource`, `resource_id /^[A-Za-z0-9_\-:.]{1,200}$/`,
`origin_app`, `lineage string[≤10]`, `occurred_at` UTC, `tz?`, `schema_version "1"`, `version string`, `data?`.

`data` per resource (strict; extra fields rejected):
| resource | fields |
|---|---|
| leisure_window | `weekday 0–6?`, `date YYYY-MM-DD?`, `start HH:MM`, `end HH:MM`, `tz`, `note ≤200?` |
| interest | `name ≤80`, `weight 0–1?` |
| entertainment_goal | `title ≤120`, `target?`, `period week|month|year?`, `kind ≤40?` |
| vacation | `from`, `to` (days), `label?`, `tz?` |
| research_priority | `topic ≤120`, `priority low|medium|high?`, `note ≤500?` |
| availability | `from`, `to` (UTC), `tz?`, `note?` |

Response `200 { results: [ { event_id, status: applied|duplicate|skipped|conflict|rejected, code?, message? } ] }`.

## POST /disconnect
Auth: bearer + signature. → `200 { disconnected: true, revoked, removedCopies: 0, keptCopies }`.

## Owner-only (same-origin, session)
`POST /api/eco` actions: `bridge.status|create|scope|rotate|pause|baseUrl|outboundToken|disconnect|watchlists|history|copies|suggestions`,
`import.sources|list|preview|page|apply|rollback|discard`. `POST /api/bridge/owner` `{action: "steam.live" | "bridge.sync" (id) | "bridge.synthetic"}`.
Deep links: `GET /studio/connections/open?id=eos:<kind>:<uid>` (owner session; internal redirects only).

## Contract tests
`tests/s4-bridge.test.ts` drives the real handlers with `MockCounterpart` requests and the fixtures in `tests/fixtures/bridge/`.
