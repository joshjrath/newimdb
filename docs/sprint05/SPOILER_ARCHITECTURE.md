# Spoiler architecture (Sprint 05)

This updates `docs/sprint04/SPOILER_ARCHITECTURE.md`. Everything there still holds. Spoilers are
removed **on the server**: a hidden character, moment, episode title, journal-linked record or
search result is never in page props, API responses, Assistant answers, search results or
notifications. The browser gets a count and, where offered, an explicit reveal that writes nothing.
`?spoilers=1` is still the only unredacted path.

Sprint 05 adds three owner settings, one cross-media rule, a per-title status explanation, a
Library Health hook, and Search coverage for the new record kinds. **The defaults keep Sprint 04
behaviour exactly.** Nothing in this sprint marks an episode watched, adds a date or changes a
rating.

## Modules (new or changed)

| Module | Role |
|---|---|
| `src/lib/spoiler/prefs.ts` | Owner settings in `app_setting` (`spoiler.showKnownCharacters`, `spoiler.adaptationReveal`, `spoiler.finishedTitles`, JSON values). `getSpoilerPrefs`, `setSpoilerPrefs`, `setTreatAsFinished`, `finishedTitleSet`. `app_setting` is already in the backup set. |
| `src/lib/spoiler/shield.ts` | `progressFor` now wraps the Sprint 04 computation: the per-title "I finished this" override, then (only if switched on) adaptation reveal. New `Progress` fields `treatedAsFinished?` and `viaAdaptation?`. The rule itself (`shouldHide`) is unchanged. |
| `src/lib/spoiler/guard.ts` | `positionsRevealed`: a reference that is **only** a story part (arc/saga) uses the *less certain* of the caller's certainty and `story_part.certainty` (`lessCertain`). |
| `src/lib/spoiler/titleStatus.ts` | `titleSpoilerStatus(mediaId)`: the plain-language explanation shown on the title page, plus `canTreatAsFinished`. Read-only. |
| `src/lib/spoiler/boundaries.ts` | `charactersMissingBoundaries()`: the Library Health hook (see below). |
| `src/lib/s4/depth/reveal.ts`, `src/lib/intel/arena/entities.ts` | The "known character" exemption now follows `spoiler.showKnownCharacters`. |
| `src/lib/s4/search/index.ts` | New kinds; resolve-time spoiler checks for each (see Search). |
| Actions (`src/lib/intel/actions/s5-ux.ts`) | `ux.spoiler.prefs`, `ux.spoiler.setPrefs`, `ux.spoiler.titleStatus`, `ux.spoiler.treatFinished {mediaId, on}`, `ux.spoiler.missingBoundaries`. |
| UI | Settings → *Spoiler rules* (`SpoilerPrefsPanel`), the title-page note (`TitleSpoilerNote` + `TreatFinishedButton`), the first-appearance editor wording (`CharacterEditor`). |

## 1. Arc-level contiguous reveal

An arc or saga (`story_part`) is placed at its **first** episode or chapter. It counts as reached
when that position is inside your **contiguous frontier** for the title and continuity. Watching
episode 40 without 2–39 does not reach an arc that starts at episode 12. Anything placed *inside*
the arc is still decided by its own position, not by the arc.

Certainty carries through. If the arc's start is `approximate`, one extra step of progress is
needed. If it is `unknown`, the arc stays hidden until the title is fully revealed. A caller can
only make this stricter, never looser (`lessCertain`). Tests: `tests/s5-ux-spoilers.test.ts`
("story part certainty").

## 2. "I finished this" (per title)

**The problem:** a title marked *completed* whose episode or chapter marks have gaps is not
trusted (`completionUnverified`). Only the unbroken run counts, so a series you finished years ago,
and only partly ticked, keeps hiding its characters.

**The fix:** an explicit per-title setting, "I finished this: treat all episodes as seen for
spoilers".

- **Offered only when it helps.** The title must be marked completed and its marks must have
  gaps (`canTreatAsFinished`). It is refused with a message if the title isn't completed.
- **What it does.** Every **released** part counts as seen for spoiler purposes
  (`limit = max(released, frontier)`). Future-dated episodes stay hidden. Specials outside the
  main run still need their own episode ticked.
- **What it doesn't do.** It writes **no** episode marks, reading marks, watch logs or dates.
  Tests count the rows before and after.
- **Pauses automatically.** If the status later stops being *completed* (e.g. you start a
  rewatch), the override no longer applies. It is kept, and comes back if you complete the title
  again.
- **Undo** on the toast. It can also be switched off from the title page ("Use my episode marks
  instead") and from Settings → Spoiler rules, which lists every title that has it.
- **The title page explains it.** The *Spoilers on this title* panel shows
  `titleSpoilerStatus().explanation`, e.g. "Marked completed, but your episode/chapter marks stop
  at 237 of 1100…", and "Nothing was marked watched and no dates were added" once it's on.

## 3. Adaptation reveal (off by default)

Setting: "Progress in one version reveals matching parts of its adaptation". When it is on,
progress crosses media **only** through `adaptation_map` rows with precision `exact` or `user`,
in the main continuity and not anime-original. Approximate and unknown mappings never reveal
anything.

- **Anime → source.** Take episodes 1..your limit in order. Each must be mapped (exact/user); an
  unmapped episode breaks the chain. The source is revealed up to the highest chapter covered
  *contiguously from chapter 1* by those ranges.
- **Source → anime.** Consecutive episodes from episode 1 whose mapped range ends at or before
  your reading limit.
- It only ever **raises** a limit, never lowers one. `Progress.viaAdaptation` records
  `{mediaId, title, upTo}` so the title page can say "Revealed up to position N through your
  exact mappings with …".

Tests: exact/user coverage, approximate/unknown reveal nothing, a gap breaks the chain, manga →
anime.

## 4. Characters you rated or favourited

Setting: "Show characters I've rated or favourited even before their first appearance". It is
**on by default**, which is the Sprint 04 behaviour (the owner-only "known" exemption). Turning it
off makes those characters follow the normal rule in Characters, the Arena and the Universe
Explorer favourites (they are counted, not named).

Search never used this exemption and still doesn't: search stays strict.

## 5. First appearances: the UI

The first-appearance editor on character pages (`CharacterEditor`) now explains certainty in plain
words:

- **Exact:** shown once you reach the episode or chapter.
- **Approximate:** one extra step of margin.
- **Unknown:** the worst case, hidden until you finish the title.

No position at all means the character stays hidden on unfinished titles, even a protagonist.
Continuity has suggestions (main, anime original, alternate, remake).

**Unknown is conservative everywhere.** A missing position, an unknown certainty, or a story part
with unknown certainty all hide rather than guess.

## 6. Library Health hook

`charactersMissingBoundaries({limit?, mediaId?})` returns `{items, total}`. Each item is a
character role that has no usable boundary. The reasons are:

- `no-position`: nothing set;
- `unknown`: certainty unknown;
- `label-only`: free-text label but no episode or chapter.

Each item also has `titleFinished`. A character who is *currently hidden* comes back opaque
(`characterId 0`, `name null`, `hidden true`, `href null`), so the health list never leaks a name.
Exposed as `ux.spoiler.missingBoundaries` for the DATA area's Library Health page.

## 7. Search (Sprint 05 kinds)

All kinds are checked twice: once when indexed, and again when results are returned.

| Kind | Indexed | Spoiler handling |
|---|---|---|
| Journal | title and body, owner only; deleted entries excluded | private; never in public/profile output |
| Drafts, tournaments | name and media titles | character names in picks or entrants are **not** indexed |
| Matchups | name | withheld (counted) if either side is a hidden character |
| Profile | display name and bio | owner only |
| History events | kind label and date ("Rating changed · 2026-05-31") | an event about a character or moment follows that record's rule |
| Connected apps | only `authorizedBridgeRecords()` for interests, entertainment goals and research topics | re-checked at response time: revoked or paused permission means the result is gone. Records from the mock counterpart are labelled "(mock data)". `shared_interest` (names other people) and work items are never searchable. |

## Where it's applied (additions to the Sprint 04 table)

| Surface | How |
|---|---|
| Home, *Memories & milestones* | Moments go through `visibleMask`; hidden ones are counted ("1 recent moment is hidden until you reach it"). |
| Universe Explorer, *You and this universe* | Favourite characters go through `characterVisibility` (hidden ones counted). The rest lists your own records only: dates, journal, memories, awards, arena. |
| Title page | The *Spoilers on this title* note. One-tap next episode uses the existing episode endpoint, which already redacts. |
| Settings → Spoiler rules | The two settings and the list of "I finished this" titles. |
