# Sprint 04 security and performance

## Security

### Every new route is guarded
Each API route added in Sprint 04 was checked for how it authenticates.

| Route group | Guard |
|---|---|
| `/api/sync`, `/api/sync/library`, `/api/sync/ping` | `ownerApi`: session + same-origin |
| `/api/search` | `ownerApi` |
| `/api/passkey/*` (list, register-options, register, manage) | `ownerApi`. Adding, revoking or removing a passkey also asks for your password again. |
| `/api/auth/login/passkey/{options,verify}` | `publicApi` (it is a sign-in), with the same failed-login throttle as password sign-in. Challenges are single-use, expire after 5 minutes and require user verification. |
| `/api/push/*` | `ownerApi` |
| `/api/bridge/owner` | `ownerApi` |
| `/api/bridge/v1/{hello,feeds,events,disconnect}` | Per-connection bearer token (stored as a hash), scope check per resource, HTTPS required in production, nonce and replay window, rate limit. `hello` returns no data. |
| `POST /api/eco` (all new actions) | `ownerApi`, strict zod schema per action |

The middleware lets these through without a cookie, because each one authenticates itself or
is public by design:
- `api/bridge/v1/` (bearer token);
- the web-app manifest, icons, `sw.js` and `/offline` (no personal data).

### Sensitive data
- **Spoilers:** hidden content is filtered on the server, so it never reaches the browser. This
  is tested on HTML, JSON and write responses (`tests/s4-spoiler-unify.test.ts`,
  `e2e/s4-workflows.test.mjs`).
- **Service worker:** caches only static files, icons, fonts and `/offline`. It never caches
  `/api`, pages, backups or anything cross-origin (tested in unit and e2e). Offline copies are
  removed on sign-out.
- **Offline queue:** only `capture.*` actions can be queued; destructive actions are refused.
  Each op is applied once, in the same transaction as its receipt. Conflicts never overwrite.
- **Bridge:**
  - Least-privilege scopes per direction, with revocation.
  - Lineage for loop prevention.
  - Specular HQ can't be granted personal scopes, and Ash HQ sees only memories you approved.
  - Tokens are never exported. Outbound tokens are encrypted with `BRIDGE_SECRET_KEY`.
  - See `BRIDGE_SECURITY_REVIEW.md` and `PERMISSION_MATRIX.md`.
- **Imports:** documented exports and APIs only. Every import starts as a dry run and needs
  your approval. Each batch can be rolled back, and your existing values are never overwritten
  (an e2e test checks rating, review, date and status).
- **Backups:** no bridge tokens and no push subscription secrets. Passkey *public* keys only.
- **Headers:** the existing CSP, `X-Frame-Options: DENY`, `no-referrer` and `noindex` apply to
  every new page.

### Audits
- `npm audit`: **0 vulnerabilities** (all dependencies, and production-only).
- No new runtime dependencies. Passkeys, Web Push encryption and VAPID signing use
  `node:crypto` only.
- No secrets in the repository. `.env.example` holds empty placeholders.

## Performance
Measured on the synthetic 6,002-title library: 45,218 episodes, 20,000 characters, 37,815
roles, 5,000 moments, 3,000 wiki notes, 1,500 memories, 2,000 lore entries and 10,000 bridge
events. All data is fictional.

### Server (function timings, median of 3; `verification/perf-server.json`)
- Under 30 ms:
  - Search (FTS5);
  - anime episode pages (the 2,400-episode title, any page);
  - seasons;
  - Universe Explorer;
  - lore;
  - awards;
  - wiki;
  - memories;
  - collection;
  - challenges.
- Moments: 81 ms. Character list: about 180 ms. Metadata review queue: about 260 ms. Home:
  about 120 ms.
- Full JSON backup export and inventory fingerprint: about 1.7 s each. Both run on demand.

### Browser (Chromium headless, localhost, production build; `verification/perf-browser-*.json`)
`serverTTFB` is the time from request to first byte, which is mostly server rendering.
DOMContentLoaded and load add the browser's parsing and hydration. These are **not**
real-network or real-device numbers.
- Most new pages reach DOMContentLoaded in under 150 ms.
- Home, character list, metadata review, Insights and Wrapped: 250–470 ms.
- `/lore` sent 2.1 MB of HTML (all 2,000 entries) and took about 840 ms. Paged at 120 per
  page, it now sends 267 KB and reaches DOMContentLoaded in about 105 ms
  (`verification/perf-browser-after.json`).
- No Sprint 04 page needed more than one server round trip for its first view.

### Scale safeguards
- The episode list is paginated (50 per page by default, at most 100).
- The character list is paginated (60 per page). Lore is paginated (120 per page) and no longer
  stops at 2,000.
- Search uses SQLite FTS5 with a derived, rebuildable index.
- Spoiler checks are batched per title (one query for episode positions, not one per episode).
