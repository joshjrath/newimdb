# Sprint 04 known limitations

This is an honest list. It includes gaps that were found and deliberately left open, and
anything that could not be verified from this environment.

## Not verified here
- **Production data.** Every migration, backup, restore and rollback result was produced on
  fictional or synthetic data. Your real library has not been backed up, restored or migrated
  by this sprint. See `DEPLOYMENT_CHECKLIST.md`.
- **Production version.** "b867977, schema v24" is as reported; there was no Railway access to
  confirm it.
- **iPhone / iPad.**
  - No WebKit browser is available in this sandbox, and nothing was tested on a physical device.
  - Mobile checks ran in Chromium with iPhone/iPad-sized emulation.
  - `IOS_DEVICE_CHECKLIST.md` lists what to try on a real device.
- **Live external services.**
  - Steam's live API, AniList, MyAnimeList and the Ash HQ and Specular HQ counterparts were not
    contacted.
  - Imports were tested with labelled fixture files. The bridge was tested against the built-in
    mock counterpart.
  - The Ecosystem Bridge protocol is **provisional**: no shared spec existed, so
    `ECOSYSTEM_BRIDGE_SPEC.md` is a proposal for the other apps to confirm.

## Spoilers
- Characters you have rated, favourited or written a note about still appear on the character
  list and in the Arena before their first appearance. This is an exemption for your own data.
  Everything else about unreached characters stays on the server.
- A completed title with no episodes ticked at all still trusts the "completed" status for
  released episodes. With *some* ticks, only the unbroken watched run counts.
- Legacy number-only first appearances (from before Sprint 04) are read as exact. Treating
  their default "unknown" certainty literally would hide every older entry.
- Watching an episode out of order reveals that episode's own title and synopsis only, not
  characters or moments placed at it.
- Lore has no arc-level reveal point; it reveals at an episode or unit.
- Marking an episode unwatched hides its title again in the editor's response, even if you had
  pressed "Reveal titles" on that page.

## Anime and franchise
- Arc progress counts episodes only (not minutes).
- There is no provider importer for episode canon/filler metadata. You enter it or correct it,
  with provenance shown. Nothing is fetched or guessed.
- Anime↔manga mappings are only what you or a labelled source entered (exact / approximate /
  yours / unknown). None are inferred.

## Tracking, collection, games
- Deleting a boss item leaves its rating in the Rating Lab history (the rating isn't lost, but
  it becomes orphaned).
- Collection totals are per currency. There is no conversion, because no exchange rates are
  recorded.
- The import source label is `file` for uploads and `live` only for Steam with keys. The
  labels "fixture" and "mock" are used in tests and docs, not in the action.
- `game.itemAdd` returns every item of the game, not just the new ones (documented API
  behaviour).
- Imported reviews are recorded with source `manual` in the review table; the import batch and
  record keep the real provenance.

## Device and offline
- iOS doesn't run background sync. Queued captures send the next time the app is opened
  online.
- Manifest shortcuts aren't shown on iOS, and there are no per-device launch images.
- Passkey verification is written with `node:crypto` (ES256/RS256) and tested with a Chromium
  virtual authenticator. A reviewed library could replace it later.
- Web Push stays "Unconfigured" until you set VAPID keys.
- Push subscriptions aren't backed up (they hold per-device secrets). Re-enable notifications
  on each device after a restore.

## Bridge
- Rate limiting and the replay window are in memory, so they reset on restart. Nonces are also
  stored, so a replay is still refused.
- Protocol versions are compared as text (`1.x`).
- Tokens are never exported in backups. Re-issue connections after a restore.

## Performance (6,002-title synthetic library, server-side)
- The full JSON backup export and the inventory fingerprint each take about 1.7 s. They are
  run on demand, not per page.
- The metadata review queue takes about 260 ms and the character list about 190 ms. Everything
  else measured is under 150 ms. See `verification/perf-server.json`.

## Design
- The Universe Explorer graph is a simple layered layout. Very large franchises fall back to
  the accessible list for full detail.
- Full-page screenshots hide the floating Capture button and the phone tab bar, because both
  are fixed to the screen.
