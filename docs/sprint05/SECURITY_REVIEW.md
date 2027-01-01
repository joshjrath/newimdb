# Sprint 05 security review

What this review is based on:
- **Executed tests:** vitest and Playwright results, listed in `TESTING_REPORT.md`.
- **Code review:** by the integrator and each area's worker.

No penetration test by a third party was done. Production configuration was not inspected (there
is no Railway access). Bridge specifics are in `BRIDGE_SECURITY_REVIEW.md` and profile specifics in
`PROFILE_AND_SHARING.md`.

## Summary of findings and fixes this sprint

| # | Area | Finding | Status |
|---|---|---|---|
| 1 | Offline sync | A replayed op was reported as "duplicate" even when the original had been rejected or conflicted, so devices treated unsaved activity as saved. | **Fixed.** Tested in unit and e2e. |
| 2 | Bridge | Queued events could be delivered after their scope was revoked. | **Fixed.** Scope is rechecked in the claiming transaction; tested (Workflow I). |
| 3 | Bridge | A bare 2xx or 409 response counted as delivery. | **Fixed.** A per-event acknowledgement is required. |
| 4 | Bridge | Outbound requests weren't constrained to an approved host, DNS wasn't pinned, and redirects, time and response size weren't limited. | **Fixed.** Approved host only, HTTPS, DNS pinned, private addresses refused, no redirects, 10 s timeout, 64 KB cap. |
| 5 | Public profile | The middleware built its robots-check URL from the request's Host header, which a client controls (a server-side request forgery vector). | **Fixed** during integration: it now calls loopback `127.0.0.1:$PORT`. |
| 6 | Backups | JSON backups silently dropped rows whose parent record was gone (a Sprint 04 bug). | **Fixed.** Orphans are kept and shown in Library health. |
| 7 | Backups | Recently Deleted entries could be restored onto ids re-used after a restore. | **Fixed.** Such restores are refused with a plain message. |
| 8 | Recommendations | Opening Recommended started a provider refresh even with `BACKGROUND_JOBS=off`. | **Fixed.** The automatic refresh respects the switch; the manual Refresh button still works. |

## Review checklist

### Authentication and sessions
These are unchanged from Sprint 04 and pass their existing tests.
- **Password sign-in** is always available. The password lives in the host's environment, so no
  migration can invalidate it.
- **Passkeys** (reviewed, `tests/s5-sync-auth.test.ts`):
  - challenges are single-use, expire and are bound to their purpose;
  - origin and RP ID hash are checked;
  - counter rules are correct;
  - registering or revoking a passkey requires the password;
  - several passkeys per owner are supported.
- **Session expiry** (401) keeps the offline queue and asks you to sign in again.

### Authorisation and direct object references
Every new API route is guarded. Checked by listing every route changed since `sprint05-start`:
- `ownerApi` for owner routes;
- bridge bearer plus HMAC signature for `/api/bridge/v1/*`;
- `publicApi` only for `/u/robots` and the profile image routes.

Profile image routes serve only the current avatar or banner, or artwork in the current public
projection. `/api/uploads` stays owner-only.

### CSRF
Unchanged. State-changing routes are POST with an Origin check and a SameSite session cookie.
Public profile routes are GET-only and change nothing.

### XSS
- **Journal:** rich text is a Markdown subset parsed by the app's own code and rendered with
  `createElement`, with no HTML injection anywhere in the Sprint 05 code (no
  `dangerouslySetInnerHTML` was added). Links must be http(s). `tests/s5-journal-xss.test.ts` runs
  26 payloads: script tags, event handlers, `javascript:` and `data:` URLs, SVG, nested markup and
  attribute breaking.
- **Other text** (matchup factors, draft rules, profile bio, reflections) is rendered as React text.

### SQL injection
All queries use bound parameters. Every template interpolation in changed files was reviewed:
they are internal table or column constants, placeholder lists, or numbers already range-checked.

### SSRF and open redirects
- **Bridge:** see finding 4.
- **Profile robots check:** see finding 5.
- **Sign-in:** `next` is still restricted to same-site paths (`safeNext`).
- **App switcher:** links out only to an approved HTTPS host.
- **Redirect aliases:** the 16 aliases in `next.config.ts` point to fixed internal paths.

### Public sharing
- Private by default.
- Unlisted links store only the SHA-256 of a 32-byte random token, and revocation takes effect
  immediately.
- Pages are `noindex` unless you allow indexing, and always `no-store`.
- The projection copies permitted fields one by one and includes no internal ids.
- The e2e test `e2e/s5-profile.test.mjs`, run in a browser with no cookies, deep-scans the HTML for
  seeded private markers and tries guessed tokens, guessed image keys, `/api/eco`, `/journal`,
  `/profile` and journal attachment URLs. All were refused.

### Uploaded attachments
Journal images must be `/api/uploads/<uuid>.<ext>` URLs from the existing upload route, which
enforces type and size. Attachments are never shared through the profile or the bridge.

### Offline private data
The service worker never caches `/api/`, pages or data; this is tested by running the real `sw.js`
in a sandbox. On sign-out, after you've had the chance to export, the app clears the IndexedDB
queue, the offline library, artwork and every `specular-*` cache.

### Request throttling
Unchanged for sign-in. Inbound bridge requests are rate-limited per connection, kept in memory per
process (this is documented).

### Credential storage
- Bridge inbound tokens are stored hashed.
- Outbound tokens are encrypted with `BRIDGE_SECRET_KEY`.
- Profile link tokens are stored hashed.
- No credential appears in backups beyond those hashes. Session, challenge and nonce tables are
  volatile (`BACKUP_RESTORE_REPORT.md`).

### Backup security
Backups contain personal data but no secrets. Volatile and secret tables are listed, with what
recovering each one needs, in `BACKUP_RESTORE_REPORT.md`.

### Dependencies
`npm audit`: 0 vulnerabilities (`verification/npm-audit.txt`). No runtime dependencies were added
this sprint.

### Review package
Screenshots use fictional demo data only. Verification outputs replace scratch paths with
`<scratch>`. The archive contains no `.env`, database, session or token (checked when it was
packaged).

## Residual risks
- In-memory rate limits and nonces reset on restart. The bridge timestamp window still limits
  replay.
- `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN` should be set in production so passkey checks never rely
  on the request's host.
- Safari-specific behaviour (storage eviction, WebAuthn user interface) is untested; see
  `IOS_COMPATIBILITY_REPORT.md`.

## Rehearsal isolation (added after owner review)
The `scripts/rehearse/` tools:
- refuse to run with Railway variables or `DATABASE_FILE` present, or on production paths;
- pass child processes an allowlisted environment only: no provider, bridge, VAPID, WebAuthn,
  password or database variables;
- block outbound network in every rehearsal process;
- bind test servers to 127.0.0.1;
- keep row values out of reports unless `REHEARSE_SHOW_VALUES=1` is set locally.

`production-rehearsal.sh` also replaces paths in its output. A scan of the dress-rehearsal output
for every title, name and note in the synthetic library found none.
