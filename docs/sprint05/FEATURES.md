# Sprint 05 feature inventory

Status key:
- **Built** means it works end to end and is covered by tests.
- **Partial** means it works, with a stated gap.
- **Unavailable** means it is not in this build.

Sprint 01–04 features are unchanged unless noted; see `docs/sprint04/FEATURES.md`.

## 1. Sprint 04 corrections

### Offline sync
**Built.** See `OFFLINE_SYNC.md`.
- A replayed change gets the outcome it really had: applied, rejected, conflict or resolved.
  "Duplicate" now only ever means the first attempt was applied.
- Conflicts are resolved atomically. Changes to episodes, chapters and sessions must name their
  target, and rating changes must carry the version they started from.
- Nothing unsaved is ever expired. The device shows "Saved on this device" separately from "Saved
  to the server", and offers export before discarding or signing out.
- Sync receipts are now backed up, so a restore cannot cause a change to be applied twice.

### Bridge permissions and sync reliability
**Built.** See `BRIDGE_STATUS.md` and `BRIDGE_SECURITY_REVIEW.md`.
- **Permissions:** they are rechecked at delivery time. Queued events are cancelled (scope
  revoked) or suspended (connection paused), never sent. Revoked imported copies stop influencing
  search, planning and recommendations. Retention can be keep, hide or delete.
- **Sync reliability:** a durable change log and durable checkpoints. An old record edited today
  syncs today; removals, reorders and withdrawn approvals are sent. An event counts as delivered
  only when the other app acknowledges that specific event. Reusing an event id with different
  content is detected.
- **Security:** outbound requests go only to the approved host, over HTTPS, with the DNS result
  pinned. Private addresses are refused, redirects are not followed, and requests have timeouts
  and size caps.

### Other remaining limitations
**Built.** The Sprint 04 limitations addressed this sprint:
- arc-level and adaptation spoiler boundaries;
- first-appearance editing in plain words;
- the "I finished this" spoiler setting for completed titles with incomplete episode history;
- a setting for characters you rated or favourited;
- orphaned game ratings preserved and shown in Library health;
- import labels that distinguish live, file, mock and fixture data;
- mobile navigation consolidated;
- the Capture button no longer covers content;
- scroll cues on horizontal rows;
- styled error pages.

## 2. Entertainment Time Machine — Built
`/history` and `/history/compare`. See `ENTERTAINMENT_TIME_MACHINE.md`.
- **Timeline:** day, week, month, year, custom range or lifetime, built from real dated records.
  Every entry links to its record.
- **Accuracy labels:** every entry is labelled recorded, derived, correction, retrospective or
  "rating as of now". Coverage notes say when history wasn't recorded.
- **Other views:** this time in past years, a profile of any period, taste evolution, and a
  comparison of two periods.
- **Prospective tracking:** rating, status, favourite, rank, award and rewatch changes are recorded
  from now on. Nothing before Sprint 05 is invented.

## 3. Rating intelligence — Built
`/insights/ratings`. See `RATING_INTELLIGENCE.md`.
- **Breakdowns:** by format, genre, franchise, creator or studio (where the data is reliable),
  release period, criterion, and first time vs rewatch. Each shows its sample size, or "not enough
  data".
- **Audience comparison:** each comparison names its provider and shows the scale, the retrieval
  date, the number of votes and how scores were normalised. Fixture and mock ratings are excluded
  from comparisons and labelled.
- **Forecasts:** predicted enjoyment on recommendations, with a confidence level and the reasons
  for and against. A forecast is never saved as a rating.
- **Also:** franchise and sequel insights (spoiler-safe), nostalgia and rewatch comparisons (only
  where both ratings were recorded), and your own reflections.
- **Partial:** no live audience-rating provider is configured. Audience comparisons appear only
  when `external_rating` rows from a real provider exist.

## 4. Drafts, tournaments and matchups — Built
`/arena/drafts`, `/arena/tournaments` and `/arena/matchups`. See `DRAFTS_AND_TOURNAMENTS.md`.
- **Drafts:** seven templates; pools covering every format plus franchises and factions.
  - Rules for roles, formats, franchise, named roster spots and a budget.
  - Snake or linear order, randomisable.
  - Duplicate, and delete with restore.
- **Tournaments:** 2–64 entrants with byes; manual or random seeding; single elimination or
  groups feeding a knockout.
  - Undo and correction cascade to dependent results. A complete log is kept.
  - On phones, the bracket is shown one stage at a time.
- **Matchups:** every factor is labelled documented, your rating, assumption or speculation.
  Story-position spoiler gating applies.
- **Results never change your ratings, rankings or Awards.** Using a result in a ranking board is a
  separate action that asks for confirmation.
- **Partial:** participation is local named seats only. There are no invitations or accounts.

## 5. Entertainment Journal — Built
`/journal`. See `JOURNAL.md`.
- **Writing:** a safe rich-text subset, tested against stored-script attacks. Dates can be exact,
  month, year, approximate or unknown.
- **Links:** entries link to titles, characters, franchises, moments, memories, wiki notes,
  reviews, awards, rankings, tournaments and drafts.
- **Also:** moods, favourites, images, search, revisions with stale-edit protection, JSON and
  Markdown export, and recoverable deletion.
- **Where entries appear:** on title, character and franchise pages, in the Universe Explorer and
  in the Time Machine.
- **Prompts:** gentle, based on real activity, and dismissible for good.
- **Ash HQ sharing:** only an approved excerpt, shown exactly before you confirm, and withdrawable.

## 6. Entertainment Profile — Built
`/profile`, the public page `/u` and unlisted links `/p/<token>`. See `PROFILE_AND_SHARING.md`.
- **Content:** sections you choose, in the order you choose (up and down buttons, no dragging).
  Accent colours are contrast-tested. The preview is exactly what a visitor sees.
- **Privacy:** the profile is private by default. Unlisted links are revocable and only their
  hashes are stored. Public mode is optional.
- **Search engines and caching:** pages are `noindex` unless you allow indexing, and never cached.
- **Public data:** a dedicated projection of only the fields you chose, with no internal ids.
  Images are served only if they are currently shown. Checked from a browser that isn't signed in.

## 7. Ecosystem Bridge — Built against mock apps; protocol provisional
See `BRIDGE_STATUS.md`, `ECOSYSTEM_BRIDGE_SPEC.md` and `PERMISSION_MATRIX.md`.
- **Ash HQ ← Entertainment OS:** activity, time spent, recently completed titles, stats,
  franchises, upcoming releases, watchlist, goals, approved memories and journal excerpts, and
  recommendations. Each is a scope you grant separately.
- **Ash HQ → Entertainment OS:** leisure windows (time-zone aware, ignored when stale), interests,
  goals, shared interests and time constraints. These feed the planner and Home's "From your other
  apps" as optional ideas. Nothing is ever scheduled.
- **Entertainment OS ↔ Specular HQ:** franchise interests, upcoming releases and research
  possibilities only. Suggestions never carry an assignment, deadline or schedule. Specular work
  items are kept apart from leisure.
- **No relay:** nothing received from Ash HQ can reach Specular HQ.
- **Connected Apps:** status, per-scope permissions, sync history, received copies, re-authorise,
  pause and disconnect with a retention choice, each connection labelled mock, live or
  disconnected.
- **Unavailable:** live connections. No other app was contacted, and every integration stays off
  until you authorise it.

## 8. Assistant — Built
See `FEATURES_ASSISTANT.md`.
- 12 new deterministic question kinds, answered by the real planner, recommender, Time Machine and
  rating-intelligence code. Answers link to records, separate facts from estimates, and respect
  spoilers and permissions.
- Tournament and Specular HQ answers are proposals only. No external AI service is used.

## 9. Anime HQ, Universe Explorer and cross-media
**Built.** See `USER_EXPERIENCE_REVIEW.md`.
- One-tap "next episode" or "next chapter" with Undo, on title pages and Anime HQ.
- **"You and this universe"** on franchise pages: completion, insights, a personal timeline,
  favourite characters (hidden ones counted, not named), memories, journal entries, adaptations,
  awards, and drafts and tournaments.
- On phones the list view is the default and the graph is collapsed.
- Journal, Time Machine, intelligence, profile and tournaments work for every format, with
  format-specific terms.

## 10. iOS and mobile
**Partial: verified only in Chromium emulation.** See `IOS_COMPATIBILITY_REPORT.md`.
- **Layout:** a five-item tab bar with a grouped "More" sheet, keyboard-aware layout, safe areas,
  44 px touch targets, no horizontal overflow, and dialogs that fit the screen. Checked at five
  iPhone and iPad sizes.
- **PWA:** the service worker never caches private data. Sign-out clears local data after offering
  export. Sync happens on open, when the app returns to the foreground or when the connection comes
  back; there is no background-sync claim.
- **Passkeys:** reviewed and tested; password sign-in is always kept.
- **Unavailable here:** WebKit/Safari and physical devices. A manual device checklist is provided.

## 11. Navigation, design and search — Built
- **Navigation:** ten departments, with Studio set apart. 16 temporary redirects keep guessable short URLs
  working. The command palette lists every place and quick action.
- **Home:** continue, capture, recommendations, upcoming releases, goals, memories and milestones,
  and connected-app ideas. Saved Home layouts are never rearranged.
- **Search 2.0** also covers journal entries, drafts, tournaments, matchups, the profile,
  Time Machine events and authorised bridge records. Spoiler checks and permissions are enforced.

## 12. Imports, metadata and Library health — Built
- **Imports:** every imported row has a content fingerprint, so importing the same file twice
  changes nothing (tested for all 8 formats). Diary rewatches can be declined and rolled back.
- **Metadata review** shows where each value came from, and which of your corrections are
  protected from provider refreshes.
- **Library health** runs 9 checks. Findings can be dismissed; orphaned ratings can be reattached
  only with your approval. Nothing is ever deleted automatically.
