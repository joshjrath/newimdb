## Layout and interaction

*Written by the UX area, for the integrator to merge into `IOS_COMPATIBILITY_REPORT.md`.*

**How this was tested.** The automated checks ran in **Playwright Chromium with iPhone/iPad
emulation**: viewport size, touch, a mobile user agent and `deviceScaleFactor` 1. This is **not
WebKit and not a physical device.** Safari's collapsing toolbars, the real on-screen keyboard, the
home indicator and notch insets, and rubber-band scrolling are not reproduced. Where a behaviour
depends on them, it is stated from the code and platform rules and listed in the manual checklist
below. The Sprint 04 WebKit test (`e2e/s4-device.test.mjs`, "WebKit") is unchanged. It skips when
Playwright WebKit is absent, as it is here.

### Viewports

| Viewport | Device class | Layout |
|---|---|---|
| 375×667 | iPhone SE / 8 | phone (tab bar) |
| 390×844 | iPhone 13/14/15 | phone (tab bar) |
| 430×932 | iPhone Pro Max / Plus | phone (tab bar) |
| 820×1180 | iPad Air, portrait | phone layout (tab bar); the breakpoint is 860px |
| 1180×820 | iPad Air, landscape | rail layout (left department rail, top bar) |

### What was checked automatically (`e2e/s5-mobile.test.mjs`, Chromium emulation)

The test builds nothing itself. It runs against `npm run build` output with `next start` and a
fresh temporary `DATA_DIR`. The library is fictional and seeded: an anime 3/12 watched, a rated
movie and a franchise.

At **each of the five viewports**, on 13 routes (Home, Add a title, a title page, Anime HQ,
Library, Calendar, Insights, Rankings, Journal, Tournaments, Settings, Search and a franchise's
Universe Explorer):

1. **No horizontal overflow:** `scrollWidth ≤ innerWidth`.
2. **Phone layouts:**
   - the tab bar is visible and docked at the bottom;
   - there is no floating capture button (Capture lives in the tab bar).
3. **Landscape:** the rail is visible and Capture is docked in the top bar (`position: static`).
4. **Last row:** after scrolling to the bottom, the last interactive element in the page is not
   covered by the tab bar or by a capture button.
5. **Star rating cells** on the title page are at least **44×44 px**.
6. **Dialogs:**
   - the Quick Capture dialog fits inside the viewport;
   - on phones, no floating button shows while it is open;
   - the More sheet fits inside the viewport and lists every department.
7. **No page errors.**

**Workflow K** runs on a phone at 390×844:

1. Add a TV title by hand. The test checks that a focused control scrolls clear of the tab bar.
2. On the title page, one tap on **✓ Watched S1E1** marks exactly one episode.
3. Tap the fourth star to rate 4★. The server confirms the rating.
4. Open **Capture** from the tab bar and press **Done ✓** on the title. The server confirms the
   second episode.

Result of the last run: **6/6 pass** (see the completion report for the command output).

### Design rules (and where they live)

| Rule | Implementation |
|---|---|
| Dynamic viewport units | Dialogs and sheets use `dvh` with `--kb-inset` subtracted (`area5-ux.css`, "iOS layout"). |
| Safe areas | Tab bar, top bar, FAB offsets, toasts and the sync chip use `env(safe-area-inset-*)`. `viewport-fit=cover` is set in the root layout. |
| Keyboard | `ShellEffects` watches `visualViewport`. While the keyboard covers the bottom of the screen: `body.kb-open` is set, `--kb-inset` holds its height, the tab bar slides away, floating buttons hide, and the focused field is scrolled into view. |
| Scroll padding | On phones, `html { scroll-padding-top/bottom }` means focus, in-page jumps and `scrollIntoView` land clear of the top bar and the tab bar. This fixed the **Add** button on *Add a title* sitting under the tab bar. |
| Touch targets | `--tap: 44px`. Tab bar items, page-tab strips, the one-tap next episode button, spoiler-note buttons and More-sheet chips are ≥ 44px. On coarse pointers, star cells are 44×44. Each star has two half-star tap zones of 22×44 (left half = ½ star). The rating is also a keyboard slider (arrows, 1–5, Backspace), and **Clear** is a separate button. |
| Nothing behind the navigation | `#main` gets bottom padding larger than the tab bar. On desktop, Capture is docked in the top bar, so nothing floats over content. On phones it is the centre tab. |
| Floating button rules | Hidden while any dialog is open, the keyboard is open, the nav is open or a sheet is open. Lifted above save bars, selection bars and the Assistant composer. Never present on phones. |
| No clipped dialogs | On phones, `dialog` max-height is `calc(100dvh - var(--kb-inset) - 12px)` (sheets 92dvh) and it scrolls internally. |
| Horizontal rails | Rails show edge fades (CSS masks driven by `data-hs`). They use snap (`proximity`), a peek of the next card, and prev/next buttons on fine pointers only. Touch users swipe; the buttons never cover cards on touch screens. |
| Page tabs on phones | Before Sprint 05, page-level tab strips (Stats range, Calendar views, Rankings, Anime HQ) were **hidden** on phones. They now show as full-width, sideways-scrolling strips. |
| Drag alternatives | Ordering (Home layout, franchise order, rankings) has ↑/↓ buttons. The Universe map has a list view, open by default on phones, with the map collapsed. |
| Motion | Only transform and opacity; `cubic-bezier(0.23,1,0.32,1)`, 150–250ms; none under `prefers-reduced-motion`. |
| No horizontal overflow | `#main { overflow-x: clip }` as a backstop. The 50+ routes screenshotted at 390×844 on the demo library all measured 0px overflow. |

### Known limits (not verifiable here)

- The **keyboard behaviour** relies on `visualViewport` resize events, which iOS Safari fires.
  Chromium emulation has no on-screen keyboard, so this is code-reviewed only.
- **Safari's toolbars** change `innerHeight`. Layouts use `dvh` and fixed bottom bars with safe-area
  padding; how it feels while the toolbar collapses needs a device.
- **Home-Screen (standalone) mode** has no Safari toolbars; the status-bar area uses
  `black-translucent` with top safe-area padding.
- **Star half-taps.** The 22px-wide half zones are below 44px wide. The full star cell is 44×44, and
  whole-star taps (right half) are the common case. Confirm on a device that half-star taps are
  comfortable.

### Manual real-device checklist (iPhone and iPad, Safari and Home-Screen app)

Do each on an iPhone (any size), and on an iPad in both orientations. Use Safari and also the
Home-Screen app.

1. **Tab bar.**
   - It sits above the home indicator and never under it.
   - Home, Library, Capture, Discover and More all respond to one tap.
   - More opens a sheet that scrolls, shows every department and closes with a swipe down or ✕.
2. **Keyboard.**
   - Tap the search field in the top bar, a journal entry, and the Quick Capture note: the
     keyboard never covers the field being typed in.
   - The tab bar hides while typing and comes back after.
   - No button floats over the keyboard.
3. **Quick Capture.**
   - Opens from the centre tab.
   - The dialog fits on screen with the keyboard open.
   - **Done ✓** marks the next episode.
4. **Title page.**
   - **✓ Watched SxEy** works with one tap.
   - Stars: tap a whole star, tap a left half for ½, and Clear. No mis-taps on the star next to it.
5. **Rails.**
   - Home's Continue and Quick capture rails swipe smoothly, snap, and show the next card peeking.
   - No edge buttons appear on touch.
6. **Safari toolbar.** Scroll a long page (Library, Time Machine) so the toolbar collapses and
   expands: nothing jumps behind the tab bar; the last row can always be reached.
7. **Rotation (iPad).**
   - Portrait shows the tab bar and landscape shows the rail.
   - Rotating with a dialog open keeps it on screen.
8. **Universe Explorer** on an iPhone:
   - the list view is open and the map collapsed;
   - "You and this universe" reads without sideways scrolling.
9. **Tournaments on a phone.** Picking winners works by tapping, no dragging needed; the bracket
   scrolls sideways inside its own area, not the page.
10. **Error pages.**
    - Open a missing address: a styled 404 with links.
    - In airplane mode, open a page that isn't cached: the offline page.
11. **Reduced motion.** With iOS *Reduce Motion* on, sheets and menus appear without sliding.
12. **Text size.** With Larger Text at the second-largest setting, labels wrap rather than being
    cut off in the tab bar, More sheet and buttons.
