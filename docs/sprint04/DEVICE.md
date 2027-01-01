# Sprint 04 — device area (iOS/iPadOS, PWA, offline, passkeys, push)

Details: `IOS_PWA.md` (install, service worker, passkeys, push, iOS capabilities, testing levels),
`OFFLINE_SYNC.md` (queue, conflicts, contract for `capture.*`), `IOS_DEVICE_CHECKLIST.md` (manual).

## Files
- Server: `src/lib/s4/device/{webauthn,cbor,passkeys,reauth,sync,push,version}.ts`
- Browser: `src/lib/s4/device/client/{idb,queue,library}.ts`
- UI: `src/components/s4/device/*` — `DeviceRuntime`/`DeviceMount` (SW registration, update banner,
  offline/sync chip), `OfflineCapture`, `SyncPanel`, `OfflineLibraryPanel` + `KeepOfflineButton`,
  `PasskeyPanel`, `PasskeySignIn`, `PushPanel`, `InstallGuide`, `ShareCardButton`, `OfflineReturn`.
- Pages: `/studio/devices`, `/offline` (no personal data in its HTML).
- APIs: `POST /api/sync`, `GET /api/sync/library?ids=`, `GET /api/sync/ping`, `GET /api/passkey`,
  `POST /api/passkey/{register-options,register,manage}`, `POST /api/auth/login/passkey/{options,verify}`
  (under `/api/auth/login/` so the existing middleware exemption for signing in applies),
  `GET /api/push`, `POST /api/push/{subscribe,unsubscribe,test}`.
- PWA: `src/app/manifest.ts`, `src/app/icon.png`, `src/app/apple-icon.png`, `public/icons/*`, `public/sw.js`,
  `scripts/device/make-icons.mjs`.
- Styles: `src/app/area-device.css` (incl. mobile review: `100dvh`, 16 px fields on touch to stop
  iOS focus-zoom, 40 px+ touch targets, safe-area left/right, home-indicator clearance, iPad width).
- Tests: `tests/s4-device-sync.test.ts`, `tests/s4-device-auth.test.ts`, `e2e/s4-device.test.mjs`.

## Tables used (schema 33, no new migrations)
`sync_receipt`, `passkey`, `webauthn_challenge`, `push_subscription`; `app_setting` key
`passkey.user_handle` (random, not personal); `audit_event` rows for passkey register/revoke/remove.

## Fixture / honesty labels
- Push is **unconfigured** unless VAPID env keys exist; the panel says so.
- WebKit and physical devices were **not** tested; emulation ≠ WebKit.
- `capture.*` actions belong to the track area; until merged, queued captures are rejected as
  "unknown action" (never lost silently).
