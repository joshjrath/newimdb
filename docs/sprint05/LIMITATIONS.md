# Sprint 05 limitations

These are honest gaps: what isn't verified, what isn't built, and the trade-offs. Sprint 04
limitations not listed here were addressed this sprint (see `FEATURES.md` §1) or still apply as
documented in `docs/sprint04/LIMITATIONS.md`.

## Not verified
- **Your real data and production.** None of the 13 deployment-checklist steps has been run
  against production. The claim that production is at `b867977` with schema v24 is as reported;
  this session has no Railway access. All migration, backup and restore results come from
  fictional or synthetic copies.
- **Safari, WebKit and physical iPhones and iPads.** WebKit is not installed in this environment;
  the one WebKit e2e test is skipped and says so. Phone and tablet checks are Chromium emulation at
  iPhone and iPad sizes. A 12-item manual device checklist is in `IOS_COMPATIBILITY_REPORT.md`.
- **Live counterpart apps and providers.** Ash HQ, Specular HQ, Steam, AniList, MyAnimeList and
  audience-rating providers were never contacted. The bridge was tested only against synthetic
  counterparts.

## Provisional
- **The Ecosystem Bridge protocol (0.1)** is a proposal. No common specification from the other
  teams had been supplied. `COORDINATION_REQUIREMENTS.md` lists the open decisions; anything
  marked provisional in `BRIDGE_STATUS.md` may change.

## Known gaps and trade-offs

### Bridge
- Hard deletes that bypass the change hooks (a title deleted outright, or queue removals made by
  an Assistant proposal) reach the other app only through a fresh snapshot.
- Research suggestions are snapshot-only.
- Re-granting a scope doesn't reactivate copies you withdrew until the other app sends them again.
- Bridge rate limits and nonces are kept per process, so they reset when the server restarts.
  Replay protection also relies on the timestamp window, which survives restarts.
- Connections created before Sprint 05 send nothing until you re-authorise them (no approved host
  is stored for them).

### Offline sync
- Sign-out while offline clears local data only after you confirm, and the server session ends
  only once a request gets through.
- The app doesn't request `navigator.storage.persist()`. Safari may evict site data for a web app
  left unused for a long time, so the app shows unsynced counts and offers export.

### Time Machine and rating intelligence
- There is no history before Sprint 05. Rating changes and similar events are recorded only from
  now on; earlier periods show "not recorded", never an invented value.
- Titles created directly by imports record no "added" event. Only the UI records one.
- Audience comparisons need real `external_rating` rows. The demo's ratings are fixture data,
  labelled as such and excluded from comparisons.

### Drafts and tournaments
- Participation is local named seats only. There are no invitations or other accounts.

### Journal and profile
- Journal deletion goes through the existing Recently Deleted system, so entries are recoverable
  for 14 days (unchanged Sprint 04 behaviour).
- Logical (JSON) backups don't include upload files; full backups do.

### Mobile
- Half-star tap zones are 22 × 44 px inside a 44 × 44 px star.
- On phones, "You and this universe" appears below the franchise's title-order list.

## Assumptions made without your explicit direction
- **"Show characters I've rated or favourited"** stays on by default, because it was the Sprint 04
  behaviour. Settings → Spoiler rules can turn it off.
- **"Adaptation reveal"** (progress in the anime revealing the equivalent manga position, or the
  reverse) is off by default. It uses only exact or user-set mappings.
- **"Treat this finished title as seen"** is a per-title choice you make. It never marks episodes
  or invents watch dates.
- **Monthly taste snapshots** are taken only when background jobs and the data freeze allow it. The
  explicit "take this month's snapshot" button works under the freeze.
- **Approved Specular HQ research** is stored as an app setting (`bridge.research.approved`),
  which is backed up.
- **Sync receipts are never pruned.** They are small, and keeping them is what makes a replay after
  a restore safe.

## Production rehearsal (added after owner review)
- This session has no Railway access, so **no production backup, restore or rehearsal has been
  performed**. The owner runs `DEPLOYMENT_CHECKLIST.md` §A–E.
- Untested Railway specifics:
  - the `railway ssh` transfer form. The checklist requires a checksum check whichever channel is
    used;
  - whether a healthcheck path blocks a `sleep infinity` deployment.
- The first start of Sprint 05 prunes the oldest automatic backups in `backups/`; copy them off
  first (the server backup set does).
- The previous release (`b867977`) does not refuse a newer database. Rollback must restore the
  database before the old version starts.
