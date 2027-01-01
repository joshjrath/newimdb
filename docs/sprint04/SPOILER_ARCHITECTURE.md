# Spoiler architecture (Sprint 04)

Spoilers are removed **on the server**. A hidden character, milestone, moment, wiki note, episode
title or episode overview is not in the page props, the API response, the Assistant answer or the
notification body. The client receives a count ("4 episode titles are hidden until you reach
them") and an explicit reveal action that writes nothing.

## Modules

| Module | Role |
|---|---|
| `src/lib/spoiler/shield.ts` | `progressFor(mediaIds)` works out how far you've got; `shouldHide(progress, pos, opts)` is the one decision. |
| `src/lib/spoiler/guard.ts` | **The rule.** `positionRevealed(progress, resolved)` is the single decision; `positionsRevealed(items)` applies it to anything placed on a title (structured ref → legacy number → no position); `isRevealed` / `revealMany` (signatures unchanged), `filterRevealed`, `partitionRevealed`, `rolesRevealed`, `roleRowsFor`, `charactersRevealed`, `episodeDetailsRevealed` / `ownDetailsRevealed`, `episodePositions`. |
| `src/lib/spoiler/titlePanels.ts` | Title-page payloads: `titleCharacters`, `titleMilestones`, `redactSegments` / `redactSegmentsCounted`, `redactEpisode`, `revealEpisodes`; `revealRequested(req)` / `segmentsForResponse` for API routes. |

Other areas call the guard and never re-implement the rule: the anime helpers
(`src/lib/s4/anime/reveal.ts`: `RevealCtx`, `episodeRevealed`, `rangeReached` keep their API and call
`positionRevealed`), anime credits and the Universe Explorer, depth (`revealPositions`,
`characterVisibility`, `loreVisible`), memory (`visibleMask`), search and the Arena.

## The rule

A position is revealed when you watched/read that exact item, or it is inside your **contiguous
frontier** for that title and continuity, or the title is fully revealed.

- **Contiguous frontier.** Screen: main-segment (season/cour) episodes watched from the start
  without a gap. Reading: the sort key up to which every chapter/issue is read. Only that
  unbroken run counts: watching episode 10 without 2–9 does **not** reveal anything positioned at
  episode 10 (or 3–9) — e.g. a character whose first appearance is episode 10 stays hidden.
- **Own details of an item you saw.** The one exemption: an episode's own title and synopsis (a
  chapter's own title) are shown once you watched that exact episode, out of order included
  (`ownDetailsRevealed`). "Skipped" doesn't count. Nothing else placed there is unlocked by it.
- **Specials and off-main segments** (OVAs, specials, films inside a show) are revealed only once
  you watched that episode.
- **Missing records.** A position that can't be placed (no episode list, a deleted episode, no
  sort key) is hidden (`position-unknown`), even on a fully revealed title. A legacy number in a
  non-main continuity is hidden.
- **Uncertain ordering.** `order_certain = 0` or certainty `approximate` needs one more step of
  progress (`pos + 1`); a structured first appearance with certainty `unknown` stays hidden until
  the title is fully revealed. A season-only reference ("somewhere in season 2") is placed at the
  season's last episode. An arc is reached when its first episode is within progress.
- **Completed ≠ everything.** A completed title reveals what has been released (undated counts as
  released). Future-dated episodes/units stay hidden (`not-yet-aired`) even on a title marked
  completed (e.g. an airing show you're caught up on), and a title the anime catalogue lists as
  still airing is never fully revealed. If you track per episode/chapter, your own contiguous
  frontier is the evidence: completed with gaps (only episode 1 ticked) is not trusted
  (`completionUnverified`) and only the frontier counts. Completed with no ticks at all trusts
  the status. Unwatched specials stay hidden on a completed title.
- **Continuities and adaptations.** Each reading continuity has its own frontier
  (`progress.continuities`). NULL / '' / 'main' are the main continuity (existing rows are NULL);
  otherwise the largest. Progress in one never reveals another (`other-continuity`).
- **No safe roles.** The "protagonists are harmless" rule is gone. (`harmless` is ignored.)

## Structured first appearances

`character_role.first_segment_id / first_episode_id / first_unit_id / first_certainty /
continuity` are preferred; legacy `first_sort` is the fallback (old schema tolerated).
`setFirstAppearance()` / `spoiler.firstAppearance` validates that every reference belongs to the
title and writes only the structured columns (audited). No editing UI yet.

## Reveal actions (write nothing, not audited)

- `spoiler.reveal {mediaId, kind: characters|milestones}`
- `spoiler.revealEpisodes {mediaId}` → `{episodes: {id, title, overview}[]}`

The UI marks revealed items and offers "Hide spoilers again" (or reload). Turning the shield off
in settings shows everything as before.

## Where it's applied

| Surface | How |
|---|---|
| Title page: characters / milestones | `titleCharacters` / `titleMilestones`: hidden ones omitted, count + reveal. |
| Title page: episode grid | `redactSegmentsCounted`: title and overview nulled beyond the frontier ("Episode N"), count + reveal. |
| Episode/structure APIs | Same redaction on `POST …/episodes/bulk`, `PATCH …/episodes/[episodeId]` (`redactEpisode`, `withheld`), `PUT …/structure`, `POST …/episodes/text`, `POST …/segments/[segmentId]/fetch`, `GET /api/media/[id]` (with `hiddenEpisodes`), and the Studio page. Only the explicit `?spoilers=1` parameter returns them whole (the structure editor sends it after you pressed "Reveal titles"). |
| Depth (`/characters`, `/characters/[id]`, `/lore`, `/lore/[id]`, leaderboards, Compare, Hall, Awards) | Hidden characters/lore are a count only. A hidden profile returns `{ hidden: true, titles }` (no id, name, rating, role, image). Withheld subject cards are opaque (`id: 0`, no image/link; hall/award notes and vote ratings dropped). Roles, voices and role filters/boards use only appearances revealed on that title. |
| Arena, Wrapped | `roleRowsFor` + `rolesRevealed`; arcs use `revealAll`. |
| Assistant | moments / wiki / awards answers use the guard; hidden items are counted, never named. |
| Search | title-only (no character or plot data). |
| Recommendations | already exclude sequels of unfinished titles; no plot text. |
| Notifications | titles and dates only, no plot. |

`src/lib/s4/anime/reveal.ts` now delegates to `guard.ts`; tests in
`tests/s4-spoiler-unify.test.ts` check that the anime helpers, the title page, the episode page,
depth, search and the guard agree on a matrix of cases.

Known gaps: the owner-only "known" exemption remains (a character you rated, favourited or wrote a
note about is listed in /characters and the Arena even before their first appearance).
