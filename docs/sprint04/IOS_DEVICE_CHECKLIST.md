# Manual iPhone / iPad checklist (physical devices)

Nothing in this list has been performed by the automated suite. Automated coverage is desktop
Chromium plus Chromium mobile emulation (see IOS_PWA.md → Testing levels). Use fictional data or
your own account on a non-production test deployment — never production until deployment is approved.

Record: device model, iOS/iPadOS version, Safari vs installed app, pass/fail, notes/screenshots.

## Install and launch
- [ ] Safari → Share → Add to Home Screen shows name “Specular” and the gold-lens icon (not a screenshot).
- [ ] Launch from the Home Screen opens standalone (no Safari toolbar), dark launch screen, lands on Home after sign-in.
- [ ] Status bar text readable; nothing hidden under the notch/Dynamic Island or the home indicator (portrait and landscape).
- [ ] Sign in inside the installed app (it has its own cookie jar); stays signed in after closing/reopening.
- [ ] iPad: Split View / Slide Over at ⅓, ½, ⅔ widths — no sideways scrolling; rail vs bottom bar switches sensibly.

## Layout and input (every department: Home, Library, a title page incl. episode grid, Discover, Calendar, Queue, Collections, Rankings, Insights, Together, Diary, Services, Assistant, Studio, Devices)
- [ ] No horizontal page scroll at any orientation.
- [ ] Bottom tab bar never covers the last item, toasts, save bars or the sync chip.
- [ ] Tapping a text field doesn't zoom the page; the keyboard doesn't cover the focused field; sheets stay usable with the keyboard up.
- [ ] Every button reachable one-handed and ≥44 pt; long-press on posters doesn't trigger unwanted callouts; drag lists have a non-drag alternative.
- [ ] Sheets/modals scroll internally and close with a visible button.
- [ ] Artwork loads progressively; scrolling a long library stays smooth; battery/heat normal over 10 minutes.

## Updates
- [ ] After a new deploy, reopening shows “New version available — Reload”; Reload loads the new version; “Later” hides it.

## Offline
- [ ] Devices → Offline titles: tick 2 titles (a show, a film). Usage figure updates.
- [ ] Airplane mode → open the app → offline shell appears for uncached pages; Quick capture lists the 2 titles with artwork.
- [ ] Capture “Watched S1 · E1” and a rating → chip shows “Offline · 2 waiting”.
- [ ] Force-quit, reopen (still offline) → captures still waiting.
- [ ] Back online → they sync; the title page shows them.
- [ ] Conflict: on the iPhone (offline) capture the next episode; on the iPad mark the same episode; bring the iPhone online → “Needs you”; choose Keep the server's version → the iPad's value remains.
- [ ] Sign out → Offline titles list is empty afterwards (unsent captures only if any were waiting).
- [ ] Safari private tab: app works; offline storage is not kept after closing (expected).

## Passkeys
- [ ] Devices → Passkeys → Add: asks for the password, then Face ID/Touch ID; appears in the list.
- [ ] Sign out → “Sign in with a passkey” (once the login page integration is merged) → Face ID → signed in.
- [ ] Password sign-in still works with a passkey present.
- [ ] Revoke (needs password) → passkey sign-in refused; password still works.
- [ ] Passkey created in Safari works in the installed app and vice versa (same site).

## Push (only if VAPID keys are configured on the test deployment)
- [ ] In Safari (not installed) the panel explains push needs the Home-Screen app.
- [ ] In the installed app: Turn on → iOS permission prompt → allowed → subscription listed.
- [ ] Send a test → notification arrives on the lock screen; tapping it opens Devices.
- [ ] Turn off → no more notifications.

## Share and calendar
- [ ] A share button opens the iOS share sheet; Copy works.
- [ ] Devices → calendar .ics download → “Add All” to Calendar shows the events.
- [ ] Shortcuts app: “Open URLs” with `https://<host>/queue` opens the installed app or Safari at Queue.
