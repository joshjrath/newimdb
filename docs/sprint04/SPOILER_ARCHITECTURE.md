# Spoiler architecture (Sprint 04)

Spoilers are removed **on the server**. A hidden character, milestone, moment, wiki note, episode
title or episode overview is not in the page props, the API response, the Assistant answer or the
notification body. The client receives a count ("4 episode titles are hidden until you reach
them") and an explicit reveal action that writes nothing.

## Modules

| Module | Role |
|---|---|
| `src/lib/spoiler/shield.ts` | `progressFor(mediaIds)` works out how far you've got; `shouldHide(progress, pos, opts)` is the one decision. |
| `src/lib/spoiler/guard.ts` | `isRevealed(ref)`, `revealMany(refs)` (signatures unchanged), `filterRevealed(items, toRef)`, `partitionRevealed`, `rolesRevealed`, `roleRowsFor`, `charactersRevealed`. Resolves a `PositionRef` (episode, unit, segment, story part) to a position. |
| `src/lib/spoiler/titlePanels.ts` | Title-page payloads: `titleCharacters`, `titleMilestones`, `redactSegments` / `redactSegmentsCounted`, `revealEpisodes`. |

Other areas call `filterRevealed(items, toRef)` (or `partitionRevealed` for a hidden count) and
never re-implement the rule.

## The rule

A position is revealed when you watched/read that exact item, or it is inside your **contiguous
frontier** for that title and continuity, or the title is fully revealed.

- **Contiguous frontier.** Screen: main-segment (season/cour) episodes watched from the start
  without a gap. Reading: the sort key up to which every chapter/issue is read. Watching episode
  10 without 2–9 reveals episode 10 itself, not 3–9 (out-of-order progress).
- **Specials and off-main segments** (OVAs, specials, films inside a show) are revealed only once
  you watched that episode.
- **Missing records.** A position that can't be placed (no episode list, a deleted episode, no
  sort key) is hidden (`position-unknown`).
- **Uncertain ordering.** `order_certain = 0` or certainty `approximate` needs one more step of
  progress (`pos + 1`); `unknown` certainty stays hidden until the title is fully revealed.
- **Completed ≠ everything.** A completed title reveals what has been released (undated counts as
  released) plus anything you watched. Future-dated episodes/units stay hidden (`not-yet-aired`)
  even on a title marked completed (e.g. an airing show you're caught up on).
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
| Title page: episode grid | `redactSegmentsCounted`: title and overview nulled beyond the frontier ("Episode N"), count + reveal. Also applied to `POST /api/media/[id]/episodes/bulk`. |
| Arena, Wrapped | `roleRowsFor` + `rolesRevealed`; arcs use `revealAll`. |
| Assistant | moments / wiki / awards answers use the guard; hidden items are counted, never named. |
| Search | title-only (no character or plot data). |
| Recommendations | already exclude sequels of unfinished titles; no plot text. |
| Notifications | titles and dates only, no plot. |

Relation to `src/lib/s4/anime/reveal.ts` (anime area): same semantics (watched episodes are
always revealed; positions computed once per title over main segments). Recommendation: keep
`guard.ts` as the single rule and have the anime helper delegate to `isRevealed` /
`redactSegmentsCounted`.

Known gaps: `/characters` (depth area) still sends uid/rating/role for hidden cards (name and
image removed); the structure editor's own save response and the single-episode PATCH return the
edited data unredacted (the editor needs it).
