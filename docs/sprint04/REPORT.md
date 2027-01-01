# Sprint 04 report: The Definitive Entertainment Experience, iOS & Ecosystem Bridge

**Deployment status: not authorised, not done.**
- Nothing was pushed to `claude/new-session-hzjnbk` on GitHub (the branch Railway deploys).
- Nothing was deployed.
- Production was not touched.
- Every data result below comes from fictional or synthetic data.

## What was built
The full inventory is in `FEATURES.md`; limitations are in `LIMITATIONS.md`.

- **Remediation (§2):**
  - One server-side spoiler rule everywhere, so hidden data never reaches the browser.
  - Structured first appearances; protagonists are not exempt.
  - Recently deleted, with 14-day conflict-aware restore.
  - Assistant parsing and saved comparisons; planner availability.
  - Job classes that respect the data freeze; honest analytics splits.
- **Anime HQ and franchises (§3–4):**
  - Seasons, sagas and arcs, viewing orders.
  - Episode intelligence with provenance and corrections, reviews and rewatches.
  - Credits and themes, language preferences.
  - Anime↔manga mapping labelled exact / approximate / yours / unknown.
  - Pagination for thousands of episodes.
  - Universe Explorer as a graph plus an accessible list.
- **Depth (§5–7):**
  - Characters with aliases and versions (never merged), relations, criteria and leaderboards.
  - Factions and places.
  - Rating Lab (0.5–5; overall ratings untouched) and Compare.
  - Hall of Fame and Specular Awards: you pick the winners, and nothing is auto-picked.
- **Memory (§8, 11, 12, 16):**
  - Moments.
  - Memory Vault: no invented dates; only approved memories go to Ash HQ.
  - Personal wiki with backlinks, revisions and theory vs fact.
  - Search 2.0 (FTS5).
  - Metadata Review (approval-only).
- **Tracking (§9, 10, 13, 14, 15):**
  - Games: playthroughs, quests, bosses, endings (no playtime guessed from %).
  - Reading subtypes.
  - Collection Room: values from recorded prices only, per currency.
  - Challenges with opt-in reminders.
  - Custom Home, and a global one-handed Quick Capture.
- **iOS / iPadOS (§17):**
  - Installable web app with a version-aware service worker.
  - Idempotent, conflict-aware offline queue.
  - Passkeys (password always kept), Web Push (needs keys), share, calendar.
  - iOS docs and a manual device checklist.
- **Imports (§18):** Steam, PlayStation, Xbox, AniList, MAL, Letterboxd, Goodreads and
  StoryGraph (documented exports/APIs). Each import is a dry run first, then conflict review,
  approval and rollback. Existing values are never overwritten.
- **Ecosystem Bridge (§19):** versioned, scoped, revocable API to Ash HQ and Specular HQ, with
  loop prevention and no Ash data for Specular HQ. It is **provisional**: mock counterparts, see
  `BRIDGE_STATUS.md`.
- **Design (§20):** grouped navigation with contextual sub-pages, a palette covering every page,
  honest empty states, and layout fixes found in screenshot review.

## How it was built
- The schema and contracts came first (migrations 30–33, `src/lib/s4/contracts.ts`).
- Seven area workers then built in isolated copies, each owning its files.
- Everything was merged, integrated and reviewed in one branch.
- Cross-area work after the merges:
  - shell mounts and navigation;
  - offline queue ↔ Quick Capture with one operation id end to end;
  - memory approval → bridge events;
  - challenge reminders → notifications;
  - Wrapped → Awards;
  - wiki notes and moments on franchise and character pages;
  - unifying the spoiler rule.
- Fixes found during integration:
  - Strictly increasing edit stamps, so a stale-edit check can't be bypassed within a
    millisecond.
  - Offline replays checked by the action's own receipt.
  - Push subscriptions left out of backups.
  - The phone "More" menu opening off-screen.
  - Lore paging: it had stopped silently at 2,000 entries and sent 2.1 MB of HTML.
  - Rating Lab built-in criteria on a fresh library.
  - Home section order, the universe map layout, card alignment, poster fallbacks, and content
    hidden under the Capture button.

## Verification

| Check | Result |
|---|---|
| Unit/integration tests (vitest) | **713 passed**, 0 failed (Sprint 03: 516) |
| End-to-end (Playwright Chromium, production build) | **61 passed, 0 failed, 1 skipped** (the WebKit test: no WebKit in this sandbox) (Sprint 03: 47). It includes all six §22 workflows plus a page sweep at phone size. `verification/e2e-results.txt` |
| TypeScript (`tsc --noEmit`) | clean |
| Production build (`next build`) | succeeds |
| `npm audit` | **0 vulnerabilities**; no new runtime dependencies |
| Migration v24 → v33 direct | personal records **IDENTICAL** |
| Migration v24 → v25 → v27 → v29 → v33 (each sprint's own build) | **IDENTICAL**; direct and stepwise end states identical to each other |
| Migration v29 → v33 (Sprint 03 copy) | **IDENTICAL** |
| Full backup → isolated restore → migrate → rollback (v24 copy) | ALL CHECKS PASSED at every step; both rollback routes restore the original exactly |
| Full backup of 6,002-title v33 library → restore | ALL CHECKS PASSED (132 tables, 117 record kinds, about 2 s) |
| Backup coverage | every new table is backed up or explicitly volatile (test-enforced) |
| Server performance (6,002 titles) | new views 0.1–260 ms; `verification/perf-server.json` |
| Browser performance | most new pages under 150 ms to DOMContentLoaded; `/lore` 840 → 105 ms after paging; `verification/perf-browser-*.json` |
| Screenshots | 174 (58 screens × desktop / tablet / mobile), fictional data, 0 page errors, 0 missed; `screenshots/manifest.json` in the ZIP |

**Not verified:**
- Your real data. The production version and schema ("b867977, v24") are as reported.
- WebKit/Safari, and physical iPhone/iPad testing. Phone checks ran in Chromium with
  iPhone-sized emulation.
- Live Steam, AniList, MAL, Ash HQ and Specular HQ.

## Documents
- **Core:**
  - `ARCHITECTURE.md`, `DATA_MODEL.md`, `FEATURES.md`, `LIMITATIONS.md`;
  - `SECURITY_AND_PERFORMANCE.md`, `BACKUP_AND_RECOVERY.md`, `DEPLOYMENT_CHECKLIST.md`
    (schema v33).
- **Areas:**
  - `REMEDIATION.md`, `SPOILER_ARCHITECTURE.md`;
  - `ANIME_FRANCHISE_ARCHITECTURE.md`, `DEPTH.md`, `MEMORY_WIKI_SEARCH.md`, `TRACKING.md`;
  - `DEVICE.md`, `IOS_PWA.md`, `OFFLINE_SYNC.md`, `IOS_DEVICE_CHECKLIST.md`;
  - `EXTERNAL_INTEGRATIONS.md`.
- **Bridge:**
  - `ECOSYSTEM_BRIDGE_SPEC.md`, `INTEGRATION_ARCHITECTURE.md`, `API_CONTRACTS.md`;
  - `PERMISSION_MATRIX.md`, `BRIDGE_STATUS.md`, `BRIDGE_SECURITY_REVIEW.md`;
  - `BRIDGE_OWNER_SETUP.md`, `COORDINATION_REQUIREMENTS.md`, `BRIDGE.md`.
- **Verification outputs:** `verification/`.

## Before any deployment
Follow `DEPLOYMENT_CHECKLIST.md`:
1. Confirm the production commit and schema, with the data freeze on and background jobs off.
2. Take a fresh full backup and store verified copies off the volume.
3. Restore it in isolation.
4. Rehearse the direct, stepwise and via-Sprint-03 migration paths with exact fingerprint
   comparisons.
5. Rehearse rollback.
6. Present the results.

Only then, with your separate explicit approval, would the branch be pushed.
