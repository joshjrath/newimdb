# iOS / iPadOS compatibility report (Sprint 05)

Specular is a web app (no native app). On iPhone and iPad it runs in Safari or installed to the
Home Screen (standalone). **Testing environment:** automated browser checks run in Chromium only
(desktop viewport and iPhone/iPad-sized emulation: viewport, touch, user agent). There is no WebKit
build in this environment, so nothing below was executed in Safari or on a physical device;
behaviour on iOS is stated from the platform's documented rules and the code, and the manual
checklist in `docs/sprint04/IOS_DEVICE_CHECKLIST.md` remains the way to confirm it on a device.

The layout parts of this report are written by the UX area in a separate section.

## PWA, offline and authentication

### What happens on iPhone/iPad, precisely
| Topic | Behaviour | Evidence |
|---|---|---|
| **Background sync** | **None.** iOS doesn't run web apps in the background and Specular doesn't use the Background Sync API (there is no `sync` listener in `public/sw.js`). Changes saved on the device are sent when Specular is **opened**, **returns to the foreground** (`visibilitychange`), the connection **comes back while it is open** (`online` event), every 60 s while open with something waiting, or on *Sync now*. The UI says this in *Devices → On iPhone and iPad* and in the sync panel. | `DeviceRuntime.tsx`; `tests/s5-sync-sw.test.ts` |
| **Saved on device vs saved on server** | Every queued change shows *Saved on this device (not yet on the server)* until the server confirms it; then *Saved to the server*. Conflicts show *Not applied — needs your choice*; refusals *Not saved — the server refused it*. Nothing unsaved expires on its own. | `queueCore.ts`, `SyncPanel.tsx`; `tests/s5-sync-queue.test.ts`, `e2e/s5-sync.test.mjs` (Chromium) |
| **Storage eviction** | Safari may evict a site's storage (IndexedDB, caches) for sites not used for a while when the app is not installed; Home-Screen web apps get their own storage that isn't subject to the same 7-day rule. Specular can't prevent eviction: keep unsynced changes short-lived (they send on next open) and use *Export unsaved changes* before long offline periods. `navigator.storage.persist()` is not requested. | platform behaviour (not executed here) |
| **Offline shell** | Navigating while offline shows `/offline` (no personal data in its HTML) with offline quick capture for titles you chose, and the sync panel. Private pages are never stored. | `tests/s5-sync-sw.test.ts`, `e2e/s4-device.test.mjs` (Chromium) |
| **Service worker updates** | Each build registers `/sw.js?v=<build>`; the new worker installs and **waits**; a *New version available — Reload* banner appears; nothing reloads by itself. On activation, caches of older versions are deleted. iOS may update the worker only when the app is opened. | `tests/s5-sync-sw.test.ts` (version-aware activation) |
| **What the service worker caches** | Public build files (`/_next/static/`, `/icons/`, fonts) and the `/offline` shell only. Never: `/api/` responses, pages, RSC/data requests, images proxied by `/_next/image`, cross-origin, non-GET, redirected or non-OK responses. | `tests/s5-sync-sw.test.ts` (runs the real `sw.js` in a sandbox), `tests/s4-device-auth.test.ts`, `e2e/s4-device.test.mjs` |
| **Sign-out** | Ends the server session, then clears this device's queue (after warning about unsynced changes and offering a JSON export), offline library, artwork and every Specular cache. After sign-out the worker may cache the login page's public build files again; no private entries remain. | `e2e/s5-sync.test.mjs` A4 (Chromium) |
| **Session expiry** | An expired session never drops queued changes: sync gets 401, the queue is kept, the chip says *Session ended · sign in to send N changes*; after signing in it syncs. | `e2e/s5-sync.test.mjs` A3, `tests/s5-sync-queue.test.ts` |
| **Push notifications** | Only when the server has VAPID keys configured; otherwise the panel shows *Unconfigured* and no subscription can be created. On iOS/iPadOS, Web Push works from 16.4 **only for Home-Screen web apps**, with permission asked from a tap. | `push.ts`, `PushPanel.tsx` (Sprint 04 tests) |
| **Haptics** | Safari has no Vibration API; Specular doesn't pretend to vibrate. | unchanged |

### Passkeys and sign-in — review result
Reviewed `src/lib/s4/device/webauthn.ts`, `cbor.ts`, `passkeys.ts`, `reauth.ts` and the routes
under `src/app/api/passkey/` and `src/app/api/auth/`. **Conclusion: the in-house implementation is
sound for this single-owner app; no defect was found that would justify adding a library**
(`@simplewebauthn/server` was not added). Each property below has an executed test in
`tests/s5-sync-auth.test.ts` (15 tests) in addition to the Sprint 04 tests
(`tests/s4-device-auth.test.ts`, `e2e/s4-device.test.mjs` with a Chromium virtual authenticator).

| Property | How it's ensured |
|---|---|
| Registration | Needs a signed-in session **and** the password again (throttled); single-use challenge; ES256/RS256 only; UV required; duplicate credentials refused; `excludeCredentials` sent. |
| Authentication | Challenge consumed first (single use even when the attempt fails); credential must be registered and not revoked; signature verified over `authenticatorData ‖ SHA-256(clientDataJSON)` with the stored key. A different device's credential id with another key fails. |
| Replay | A captured assertion can't be reused: the challenge is deleted on first use; against a new challenge the signed challenge doesn't match. |
| Challenge expiry | 5 minutes; expired challenges refused; table bounded (50) and swept. |
| Origin / RP ID | `clientDataJSON.origin` must equal the expected origin; `rpIdHash` must equal SHA-256 of the RP ID; cross-origin ceremonies refused. RP = `WEBAUTHN_RP_ID` + `WEBAUTHN_ORIGIN` when both are set, else the request's own host over HTTPS (or `localhost`). Host headers can't be abused: the authenticator signs the RP ID hash of the site the passkey was created for, so a passkey for this site can't produce a valid assertion for another host name. **Recommendation for production:** set both variables explicitly. |
| Sign counter | Stored counter advances on success; a counter that doesn't increase (when either side is non-zero) is refused as a possible clone; synced passkeys that always report 0 keep working. |
| Multiple passkeys | Up to 20 active; each works independently; revoking one leaves the others. |
| Revocation / removal | Need the password again; revocation is immediate and kept for the audit trail; removal deletes only the public key. |
| Password fallback | Always available. The password lives in the host's environment (`OWNER_PASSWORD_HASH`/`OWNER_PASSWORD`), not the database, so no migration or restore can invalidate it; the password sign-in route doesn't consult passkeys; removing every passkey can't lock you out. |
| Sign-out / sessions | Sign-out deletes the session server-side (hash only is stored) and clears the cookie; expired sessions are refused. *Studio → Health → Signed-in devices* (`SessionsPanel`) can end every other session (e.g. after revoking a lost phone's passkey — sessions aren't tied to the passkey that created them). |

Residual notes (not defects): passkey sign-in *options* requests aren't counted as failures, so a
flood of them could push the owner's pending challenge out of the bounded table (they'd just try
again); attestation is `none` by design (the owner is already signed in when registering).
