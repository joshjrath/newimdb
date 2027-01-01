# iOS / iPadOS — Progressive Web App (Sprint 04, device area)

Specular is a web app. There is no native Swift app. On iPhone and iPad it can be installed to the
Home Screen and then runs standalone (full screen, without Safari's toolbars).

## What exists

| Piece | Where | Notes |
|---|---|---|
| Web app manifest | `src/app/manifest.ts` → `/manifest.webmanifest` (Next links it automatically) | `display: standalone`, `start_url: /?source=pwa`, `scope: /`, theme/background `#09090b`, any + maskable icons, app shortcuts (Capture, Queue, Search, Offline). No personal data (browsers fetch manifests without cookies). |
| Icons | `public/icons/icon.svg` (source), `icon-192/512.png`, `maskable-512.png` (80 % safe zone), `apple-touch-icon.png` 180×180; `src/app/icon.png` + `src/app/apple-icon.png` (Next file convention → `<link rel="icon">`, `<link rel="apple-touch-icon">`) | Regenerate with `node scripts/device/make-icons.mjs` (uses the already-installed `sharp`). Fictional artwork: a gold lens/eye on the Specular dark stage. |
| Safe areas | existing `viewport-fit=cover` + `env(safe-area-inset-*)` in globals/system CSS; `src/app/area-device.css` adds left/right insets, `100dvh` replacements, home-indicator clearance for floating UI | |
| Service worker | `public/sw.js`, registered by `DeviceRuntime` as `/sw.js?v=<build>` | Production builds only (never in `next dev`). Caching rules below. |
| Version-aware updates | `DeviceRuntime` | A new deploy = new `?v=` → the new worker installs and **waits**; a banner says “New version available — Reload”. Nothing reloads on its own. `/api/sync/ping` also reports the running server version, so an open tab notices a deploy even before the worker updates. Version = `RAILWAY_GIT_COMMIT_SHA` (or `SOURCE_VERSION`/`GIT_COMMIT`), else Next's `BUILD_ID`. |
| Install guidance | `/studio/devices` → “Install on iPhone or iPad” | Detects standalone mode, iPhone vs iPad (iPadOS reports “Macintosh” + touch), Safari vs other browsers. |
| Offline | see `OFFLINE_SYNC.md` | |
| Passkeys | `/studio/devices` → Passkeys; `/api/passkey/*`, `/api/auth/login/passkey/*` | see below |
| Web Push | `/studio/devices` → Push notifications; `/api/push/*` | see below |

### Service-worker caching rules (security)
Cached: `/_next/static/**` (content-hashed public build assets), `/icons/**`, font files, and the
`/offline` shell page plus the static assets it references. **Never cached:** anything under
`/api/` (auth, backups, uploads, posters, data), `/_next/image`, `/_next/data`, any other HTML page
(all private and personalised — navigations are network-only and fall back to the offline shell
only when the network fails), anything cross-origin, non-GET, redirected or non-OK responses.
Caches are per build version; old versions are deleted on activation; “Remove all from this device”
and sign-out clear them (`clear-caches` message). These rules are asserted by
`tests/s4-device-auth.test.ts` (static analysis) and `e2e/s4-device.test.mjs` (real cache contents).

### Splash screen
iOS builds the launch screen for Home-Screen web apps from the manifest `background_color` and icon
(iOS 15.4+/16). Per-device `apple-touch-startup-image` images are not generated (they need one image
per device size and orientation); the launch screen is the plain dark stage. Limitation, documented.

## Passkeys (WebAuthn)
- Server verification written with `node:crypto` only (`src/lib/s4/device/webauthn.ts`, `cbor.ts`):
  ES256 and RS256; clientDataJSON type/challenge/origin/crossOrigin; rpIdHash; UP and **UV required**;
  attested credential data; signature over `authData || SHA-256(clientDataJSON)`; signCount must
  increase when either side is non-zero (clone detection); attestation `none` (not relied upon — the
  owner is already signed in with the password when registering).
- Challenges: random 32 bytes, stored in `webauthn_challenge`, **single use** (deleted on first use,
  success or not), 5-minute expiry, kind-bound (register vs authenticate).
- Registration needs a signed-in session **and** the password again (throttled like sign-in).
  Revoking or removing a passkey also needs the password. Renaming needs only the session.
- The password sign-in is never disabled. Passkeys are additive; there is no lockout path.
- Revocation is immediate: a revoked credential is excluded from sign-in options and refused if presented.
- Relying party: the request host (HTTPS, or `localhost` for local testing). Override with
  `WEBAUTHN_RP_ID` + `WEBAUTHN_ORIGIN` if a proxy hides the real host.
- Wording: “passkey (Face ID / Touch ID where your device offers it)”. A remembered session is a
  normal cookie session and is never called Face ID.
- A reviewed library (`@simplewebauthn/server`) would be a reasonable swap later; the current
  implementation is covered by tests with generated ES256 and RS256 keys and by a Chromium virtual
  authenticator end to end.

## Web Push
- Apple: Web Push works on iOS/iPadOS **16.4+ only for web apps added to the Home Screen**, and
  permission must be requested from a user gesture (WebKit blog, “Web Push for Web Apps on iOS and
  iPadOS”, February 2023, https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).
  The UI says so when opened in Safari.
- Implementation: RFC 8030 delivery, RFC 8291/8188 `aes128gcm` encryption, RFC 8292 VAPID, all with
  `node:crypto` (`src/lib/s4/device/push.ts`). Only real push services are contacted
  (`*.push.apple.com`, `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`,
  HTTPS, default port) — no requests to arbitrary endpoints (SSRF guard). Payload is minimal (title,
  short line, same-origin path). 404/410 from the push service revokes the subscription.
- **Unconfigured by default.** Owner setup: generate keys locally —
  `node -e "const c=require('crypto').createECDH('prime256v1');c.generateKeys();console.log('VAPID_PUBLIC_KEY='+c.getPublicKey().toString('base64url'));console.log('VAPID_PRIVATE_KEY='+c.getPrivateKey().toString('base64url'))"`
  — and set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT=mailto:<you>` in the host's
  variables. Without them the panel shows “Unconfigured” and no subscription can be stored.
- What sends pushes: only “Send a test” today. Hooking opted-in notifications (the in-app inbox) to
  `sendToAll()` is an integration point with the notifications area; it must respect the existing
  opt-in, quiet hours, DATA_FREEZE and BACKGROUND_JOBS rules.

## Other iOS integrations (verified against official docs; honest fallbacks)
| Capability | Status |
|---|---|
| Share sheet | `ShareCardButton` uses the Web Share API (`navigator.share`, files via `canShare`) — supported in Safari on iOS/iPadOS/macOS (MDN “Navigator.share”). Fallback: copy link. Only for things you chose to share. |
| Haptics | **Not available**: Safari on iOS does not implement the Vibration API (MDN “Navigator.vibrate” compatibility table). Nothing pretends otherwise. |
| Calendar | `.ics` download of the release calendar (`/api/calendar/ics`, existing). Opening it on iOS offers “Add All” to Calendar. Subscribed (auto-updating) calendars would need an unauthenticated feed URL — deliberately not offered. |
| Shortcuts | The Shortcuts app's “Open URLs” action can open deep links (`/?capture=1`, `/queue`, `/search`). Manifest `shortcuts` are listed too; iOS does not currently show them on long-press (Chromium/Android/Windows do). |
| Background sync | Not supported on iOS (no Background Sync API). Queued captures sync when the app is opened online. |
| Badging | Not used. |

## Testing levels (be precise)
| Level | Done? |
|---|---|
| Desktop Chromium (Playwright) | Yes — `e2e/s4-device.test.mjs`: manifest, icons, SW cache contents, offline navigation, offline capture + conflict, sync API security, passkey add/sign-in/revoke via a virtual authenticator. |
| Mobile emulation in Chromium (iPhone 13, iPhone SE, iPad Pro 11 landscape: viewport, DPR, touch, UA) | Yes — horizontal-overflow and touch-target checks on 13 pages. This is **not** WebKit. |
| Playwright WebKit | **Not run**: no WebKit build is installed in this environment (`/opt/pw-browsers` has Chromium only). The test is written and skips with a note. |
| Physical iPhone/iPad, installed PWA | **Not tested.** Use `IOS_DEVICE_CHECKLIST.md`. |
