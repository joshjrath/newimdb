# User experience review (Sprint 05)

*UX area. It covers navigation, Home, Search, the command palette, the spoiler settings, Anime HQ,
the Universe Explorer, iPhone/iPad layout, error pages, and a walkthrough of every Sprint 01–04
area on the demo library.*

**How it was reviewed.**
- **Sprint 04 demo library:** a dev server, with every department screenshotted at 390×844 and
  1440×900 (`deviceScaleFactor` 1).
- **Sprint 05 demo library (after the merge):** a production build (`next start`) on a copy of
  `s05/data/demo`.
- **Route crawl:** `scripts/ux/crawl-routes.mjs`.
- **Mobile checks:** `e2e/s5-mobile.test.mjs`, Chromium emulation.
- **Screenshots** are in the scratch folder (see "Evidence").

Everything in the fixed list was verified either by screenshot or by a test, as noted.

## 1. Navigation (§11)

### Top level: ten departments

**Home · Library · Discover · Calendar · Collections · Rankings · Insights · History · Assistant ·
Studio.** The single source is `src/lib/nav.ts` (`DEPARTMENTS`, `SUBPAGES`, `deptForPath`,
`allPlaces`).

| Department | Contains |
|---|---|
| Home | Home, Notifications |
| Library | All media (and each kind), Anime HQ, Seasonal anime, Games HQ, Reading HQ |
| Discover | For you, Anime catalogue, Catalogue |
| Calendar | Calendar, Queue, Challenges & goals |
| Collections | Lists, Franchises & universes (Universe Explorer), Collection Room, Together |
| Rankings | Groups: *Rank* (Rankings); *Play* (Arena, Drafts, Tournaments, Matchups); *Honour* (Hall of Fame, Awards); *Rate* (Characters, Factions & lore, Rating Lab, Compare) |
| Insights | Stats, Rating intelligence, Entertainment DNA, Wrapped, Anime insights |
| History | Time Machine, Compare periods, Diary, Journal, Moments, Memory Vault, Personal wiki |
| Assistant | Assistant, Search everything |
| Studio | Groups: *Library* (Manage titles, Add a title, Library health, Metadata review, Rating Studio, Recently deleted); *Data* (Import & backup, Imports, Connected apps, Devices & sync, Services); *You* (Profile, Settings) |

- **No route moved.** Queue, Together, Diary and Services stopped being departments, but keep
  their addresses.
- **Aliases** for addresses people guess redirect with 307 (`next.config.ts`):
  - /settings, /health, /devices, /sync, /connections, /imports, /trash and /add go to Studio pages;
  - /insights goes to /stats;
  - /timeline and /time-machine go to /history;
  - /drafts, /tournaments and /matchups go to /arena/…;
  - /universes and /universe go to /franchises.
- **Discoverability.**
  - Every page is a palette entry (`allPlaces()`), with search words.
  - The palette also has actions: Quick capture, Write in your journal, Start a tournament,
    Start a draft, Find something to watch.
  - `tests/s5-ux-home.test.ts` checks that every static page route is reachable from the palette
    (except sign-in, offline and the public profile `/u`), and that every Sprint 05 route is wired.
- **The rail** (desktop and iPad landscape) shows sub-pages only for the department you're in.
  They are grouped under small headings, and Studio sits apart at the bottom.
- **Phones and iPad portrait (≤ 860px)** get a five-item tab bar: **Home · Library · Capture ·
  Discover · More**.
  - Capture is the centre disc, so it never floats over content.
  - More opens a grouped sheet with every department, its pages, Search and Sign out.
  - More is highlighted when you're in a department it holds.
- **The public profile** (`/u`, `/p/<token>`) is deliberately not in the owner navigation.

### Simplicity by default

- **Quick Capture:**
  - the tab-bar centre on phones;
  - the top bar on desktop;
  - the palette action "Quick capture";
  - the *Quick capture* rail on Home.
- **Continue:**
  - Home's Continue rail has a one-tap **✓ Watched SxEy** on each card.
  - Anime HQ's *Continue watching* cards have the same button (new this sprint).
- **Title pages** have one primary action under the title: **✓ Watched S3E18** or **✓ Read
  Chapter 30**, with Undo on the toast. It is hidden for completed, dropped, films and games, and
  sits next to *All episodes* / *All chapters*.

## 2. Home (§11.4) and the saved-layout rule

Home sections, in default order:

1. Quick capture
2. Continue
3. Tonight
4. Releases
5. For you
6. Recent
7. Goals & challenges
8. **Memories & milestones** (new)
9. Briefing
10. Pulse
11. Together
12. **From your other apps** (new, optional)

- **Memories & milestones** shows your recent moments, memories, journal entries (never deleted
  ones) and recorded milestones (finished titles, franchise milestones, awards decided, challenges
  completed). It also shows "On this day" memories and the Journal's current prompt. Moments beyond
  your progress are counted, never named.
- **From your other apps** is the slot for connected-app suggestions. It renders nothing until a
  provider is registered (`registerConnectedSuggestions`) and there is something to show. It is
  labelled "Suggestions only: nothing is added to your plans unless you do it."

### Rule: a saved Home layout is never silently rearranged

This is implemented in `src/lib/s4/track/homeLayout.ts` and tested in `tests/s5-ux-home.test.ts`.

1. **Never customised:** every section sits in its default place and is shown.
2. **Sections that existed when you saved** but are missing from your layout come back in their
   default place. This is the unchanged Sprint 04 rule. A layout without a version is treated as a
   Sprint 04 layout.
3. **Sections added after you saved** (Memories & milestones, From your other apps) are
   **appended at the end** of your order, in default order. Nothing you arranged moves.
4. **Optional sections** render nothing until they have content, so appending them is invisible.
5. **Reading never writes.** The stored value changes only when you press Save in *Customise*.
   Saving writes `{v: 5, order, hidden}`, and the `v` is how rule 3 knows what is new.

## 3. Search (§11.5)

- **New kinds:**
  - Journal (owner only, deleted excluded; opens `/journal/<id>`);
  - Drafts, Tournaments and Matchups (names and titles, but **not** character names);
  - Profile;
  - Time Machine events;
  - Connected apps.
- **Spoiler-aware** at index time and again when results are returned. A matchup with a hidden
  character is withheld and counted. A history event about a hidden character follows that
  character's rule.
- **Connected apps** go only through `authorizedBridgeRecords()`:
  - Only interests, entertainment goals and research topics are searchable.
  - Records are re-checked on every search, so a revoked or paused permission removes the result.
  - Mock-counterpart records say "(mock data)".
  - Kinds naming other people, and work items, are never searchable.
  - `src/lib/s4/search/bridge.ts` documents the choice.

Tests: `tests/s5-ux-search.test.ts`.

## 4. Spoiler settings (§1.5)

See `SPOILER_ARCHITECTURE.md`. The user-facing parts are:

- **Settings → Spoiler rules:**
  - "Show characters I've rated or favourited even before their first appearance" (on by default,
    which is the Sprint 04 behaviour);
  - "Progress in one version reveals matching parts of its adaptation" (off by default; exact and
    user-set mappings only);
  - the list of titles treated as finished, each with a switch.
- **Title page, *Spoilers on this title*.** Shown only when it matters:
  - it explains why things are hidden ("Marked completed, but your episode/chapter marks stop at
    237 of 1100…");
  - it offers **I finished this: treat all as seen**, with Undo and no watch history written;
  - once on, it says so and offers "Use my episode marks instead".
- **Character page, first-appearance editor:** Exact / Approximate / Unknown are explained in plain
  words, with continuity suggestions.

## 5. Anime HQ and Universe Explorer (§9)

**Anime HQ**
- One-tap next episode on *Continue watching*.
- Upcoming and Recently watched now sit side by side; before, an empty full-width shelf split them.
- The HQ / Seasonal / Insights / Library tabs are visible on phones (they were hidden).

**Universe Explorer** (`/franchises/<id>`) has a new **You and this universe** section:
- completion ring and per-format bars;
- your activity span;
- the franchise insights summary (average, trend along the series, best format, "you may enjoy next
  (forecast)", unexplored count), from the intel area's `franchiseInsights`;
- your recent activity timeline, from dated episode marks, reading marks, watch logs and sessions
  only;
- favourite characters (hidden ones counted);
- memories and journal entries (`journal_link subject='franchise'` or its titles);
- adaptations compared, with your ratings side by side;
- your awards;
- related drafts and tournaments (`tournament_entrant entity='franchise'` or its titles).

When there is nothing yet, it offers *Write about it* (prefilled journal link) and *Start a
tournament*.

Other formats are not neglected: the timeline, completion and adaptations cover books, manga,
comics, games and films alongside anime.

On phones, the **list view is open by default** and the map is collapsed ("Map view · best on larger
screens"). Desktop keeps the map open.

## 6. Walkthrough of Sprint 01–04 areas: findings

| # | Area | Finding | Status |
|---|---|---|---|
| 1 | Navigation | 14+ top-level entries on the rail; the phone menu was a long drawer; some areas reachable only from the palette | **Fixed**: ten departments, grouped sub-pages, tab bar + More sheet |
| 2 | Phones | Page tab strips were hidden under 860px (`.page-head .seg {display:none}`), e.g. Stats ranges, Calendar views, Rankings, Anime HQ, Wrapped, Planner: dead ends on phones | **Fixed**: shown as sideways-scrolling strips (screenshots `sh/segs.png`) |
| 3 | Desktop | The floating Capture button covered content (Goals panel, franchise reorder arrows) | **Fixed**: docked in the top bar on ≥ 861px; e2e asserts it's static |
| 4 | Title page | "Related & franchise" relation labels rendered as gold badges stacked on the poster (CSS class collision with the calendar's `.rel-kind`) | **Fixed**: scoped to `.rel-list` |
| 5 | Add a title (phone) | The **Add** button could sit under the tab bar and a tap hit the tab bar | **Fixed**: `scroll-padding` on phones; Workflow K checks a focused control is clear |
| 6 | More sheet | "Games" appeared twice (library kind and Games HQ) | **Fixed**: "Games HQ", "Reading HQ" |
| 7 | Title page / Anime HQ | Marking the next episode needed scrolling into the episode grid | **Fixed**: one-tap primary action |
| 8 | Quick Capture | Two capture instances (Home card and shell) both answered the global open event | **Fixed**: only the shell instance listens (`listen` prop) |
| 9 | Error states | Default unstyled 404; the error page had no way out | **Fixed**: styled 404 (owner: inside the shell with links; visitors: bare card, no library data), error page (Try again / Home / Library health, offline notice, digest), self-contained global error |
| 10 | Universe Explorer | No personal layer; the SVG map unreadable on phones | **Fixed**: see §5 |
| 11 | Spoilers | Completed series with partial episode ticks hid characters with no explanation | **Fixed**: title-page note + "I finished this" |
| 12 | Characters | First-appearance certainty options unexplained | **Fixed**: plain-language help |
| 13 | Terminology | Mixed "Diary/History/Timeline", "Connections/Bridge", "Vault/Memories" across nav, palette and search labels | **Fixed** in nav, palette and search: Time Machine, Connected apps, Memory Vault, Library health, Devices & sync |
| 14 | Guessable URLs | /settings, /trash, /timeline etc. 404'd | **Fixed**: 307 aliases |
| 15 | Route crawl | — | **0 failing** of 78 routes on the Sprint 05 demo library (production build). `/u` answers 404 while the profile is private, as intended. `/p/<token>` and `/s/<token>` are skipped because they need a live token. |
| 16 | Home (phone) | The "Update complete" announcement covers the Home heading until dismissed | **Left**: transient and dismissible; owned by the device/update area. It could move below the top bar. |
| 17 | Connected apps | The page header shows the app switcher's initials chip next to *Imports*, which reads like an avatar | **Left** for the bridge area to relabel |
| 18 | Universe Explorer (phone) | *You and this universe* comes after the long title-order list | **Left**: order kept so the franchise editor stays first. It could move above it on phones. |
| 19 | Star input | Half-star tap zones are 22×44 inside a 44×44 star | **Left**, documented; keyboard slider and Clear are alternatives |
| 20 | Server log | With the production build on the demo library, the recommendation code logged `anilist: fetch failed` | **Noted for the integrator**: a provider lookup was attempted with `BACKGROUND_JOBS=off`. Not UX-owned; no data changed. |

No placeholders remain in UX-owned surfaces. The "From your other apps" slot renders nothing
until it has content, rather than showing a placeholder.

## 7. Motion and visual polish

- Motion is transform and opacity only, `cubic-bezier(0.23,1,0.32,1)`, 150–250ms, and none under
  reduced motion.
- Rails have edge fades, snap, a peek of the next card, and pointer-only prev/next buttons.
- Universe Explorer uses the cinematic panel treatment: radial accent wash, conic completion ring
  and a timeline rail.

## Evidence (scratch folder, not committed)

All under the integrator's scratch folder (`s05/ux/`), not shipped; the committed screenshots are in the package's `screenshots/`:

- `final/m/`, `final/d/`, `final/t/`: Sprint 05 demo library at 390×844, 1440×900 and 820×1180.
  Covers Home, title, Anime HQ, Universe Explorer, Journal, Time Machine, Rating intelligence,
  Tournaments, Drafts, Profile, Settings, Library health, Connected apps, Devices, Search,
  Calendar, Stats, Rankings, Library, Recommendations, Characters and 404.
- `walk/`: 50 routes at 390×844 on the Sprint 04 demo library. All measured 0px horizontal overflow.
- `mshots/`: e2e screenshots for each viewport (home, title, capture dialog, More sheet) and
  Workflow K.
- `crawl2.txt`: the final route crawl.
- `sh/`: before/after details (`pair.png`, `segs.png`, `spn.png`, `spn2.png`, `crop1.png`,
  `crop2.png`).
