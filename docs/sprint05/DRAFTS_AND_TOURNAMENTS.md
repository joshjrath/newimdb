# Drafts, tournaments and character matchups (Sprint 05 — play area)

Routes (owner-only): `/arena/drafts`, `/arena/drafts/[id]`, `/arena/tournaments`, `/arena/tournaments/[id]`,
`/arena/matchups`, `/arena/matchups/[id]`. The existing `/arena` page gains a sub-navigation
(Head-to-head · Drafts · Tournaments · Matchups) and three link tiles. Every page accepts `?spoilers=1`
(the explicit, only unredacted path).

Code: `src/lib/s5/play/` (`entities.ts` pools/search/spoiler-safe cards, `bracket.ts` pure bracket maths,
`drafts.ts`, `tournaments.ts`, `matchups.ts`, `constants.ts` browser-safe constants), UI in
`src/components/s5/play/`, styles in `src/app/area5-play.css`, actions in `src/lib/intel/actions/s5-play.ts`
(all prefixed `play.`). Schema: v35 tables `draft`, `draft_participant`, `draft_pick`, `tournament`,
`tournament_entrant`, `tournament_match`, `tournament_log`, `matchup` — no new columns or migrations.

## Principles

- **Opinions are never changed.** Picks, tournament results and matchups never touch ratings, character
  ratings/rankings, ranking boards, Arena standings or Awards (a test compares every other table byte for
  byte before and after a full draft → tournament → undo → matchup workflow).
- The only bridge into rankings is explicit: on a completed tournament, **“Use this result in a ranking
  board…”** asks for confirmation, then creates a **new** board (character, franchise or title board) in
  final-placing order and opens it in the existing board editor. The action requires `confirm: true`.
  Existing boards are never edited.
- **Spoilers.** Everything uses the depth area's single rule (`characterVisibility`, `loreVisible`,
  `resolveSubjectMap`, `revealPositions`). Hidden characters/factions are never offered in a search (the
  shield applies before name matching), cannot be picked or entered (same “not in your library” error as a
  missing record, so nothing can be probed), and if something already in a draft/bracket becomes hidden it
  is sent as an opaque “Hidden character” card (`entityId: 0`, no name, image or link).
- **Nothing is lost.** Drafts, tournaments and matchups soft-delete to “Recently deleted” and restore.
  Every tournament pick, undo, correction, seeding, completion and reopen is appended to `tournament_log`.
- No accounts or sharing: draft “participants” are **local named seats** only. Nothing here is a bridge
  resource (no `noteBridgeChange`).

## Fantasy drafts

- Pools: characters, anime, movies, TV, games, books/manga/comics, any title, franchises, factions & teams
  (lore entries of kind faction/organization/team), or “Anything” (also allows custom typed entries).
- One-tap templates: ultimate anime protagonist team (protagonists, anime), favourite villains
  (antagonists), best superhero roster (named roster spots), all-time lineup (titles), best anime cast,
  best gaming characters, crossover team (anything, roster spots).
- Rules (`draft.rules` JSON): `role` (character role on a title you've reached), `kinds` (formats),
  `franchiseId`, `slots` (named roster spots — each seat fills each once), `description` (house rules),
  `template`. Optional `budget` per seat; each pick then needs a cost and seats can't overspend.
- Order: snake or linear; randomise before the first pick. Seats/order/pool lock once picks exist (seats
  can still be renamed). Undo last pick, replace a pick, finish early / reopen, duplicate (setup only, or
  with picks; `copied_from` links back), soft delete/restore.
- Completing a draft records a Time Machine event `draft_completed` (subject `draft`) — never a rating event.

## Tournaments

- Entrants: titles, characters, franchises, factions, custom entrants; or from a draft (every pick, or
  “team vs team” with one custom entrant per seat). 2–64 entrants.
- Single elimination: bracket = next power of two; missing places are byes for the top seeds in standard
  order (1 v 16, 8 v 9…), auto-advanced and not undoable. Works for 4/8/16/32/64 and any count in between.
- Seeding: as listed (manual, reorder while in setup) or random draw.
- Optional group stage: 2–8 groups (≥3 each) filled snake-wise by seed, round robin (circle method),
  standings by wins → head-to-head (two-way ties) → seed, with the tiebreak shown. When every group match
  has a result, the knockout is drawn: group winners first, then runners-up, so same-group pairs are kept
  apart in round 1.
- Results: tap an entrant to pick the winner; optional tiebreak note and match note. **Undo** clears the
  result and every later result that depended on it (each cleared result is logged with `cascadeFrom`).
  **Correction** (tapping the other entrant) logs `correct {from,to}` and cascades the same way. Changing a
  group result clears the knockout (logged match by match) and redraws it when groups are complete again.
- Completion sets the champion and records `tournament_completed` (subject `tournament`) in the Time
  Machine. A completed tournament is read-only until you **Reopen** it (logged).
- Matchup history: a match shows earlier meetings of the same two records in your other tournaments.
- Layout: columns per round on desktop/tablet (scrolls inside its own box if very wide); on phones
  (≤700px) a stage-by-stage view — round tabs, one round at a time as a vertical list, no sideways page
  scrolling; the view follows the action to the next open round.

## Character matchups

- Two characters (or the same character twice, for two versions/forms), version text per side,
  conditions/custom rules, factors, your conclusion and your call (A / B / draw / undecided).
- Every factor has a basis: **documented** (with an optional source), **your rating**, **assumption** or
  **speculation**; an optional edge (A / even / B). The page states plainly that this is opinion, and the
  tally is labelled “a count of your labels, not a verdict”.
- Versions and factors can be tied to a story position (title + episode or chapter). Until
  `positionRevealed` says you've reached it, the version text/factor is omitted from what's sent (only a
  count of hidden factors). Edits keep hidden factors/versions exactly as stored. If either character is
  hidden, the title, conditions, factors and conclusion are all withheld (they could name the spoiler).
- Storage: `matchup.factors` holds `{"v":1,"factors":[…],"aPos":…,"bPos":…}` (legacy plain arrays still read).

## Tests

- `tests/s5-play.test.ts` (vitest): bracket maths for 2/3/4/5/8/12/16/32/64 entrants, seeding, groups and
  round robin, snake/linear order; drafts (spoiler-hidden never offered or pickable, role/format/franchise
  restrictions, budget and roster spots, pools incl. factions/custom, randomise, undo, replace, duplicate,
  soft delete/restore); tournaments (full runs for 8/16/32/5/12, random/manual seeding, undo cascade,
  correction, log integrity and order, reload equality, byes, group stage + bracket rebuild, from draft,
  hidden entrants opaque, cross-tournament history, delete/restore); consistency (every other table
  unchanged; toBoard only with confirm and into a new board); matchups (basis labels, hidden versions and
  factors, edit preservation, hidden side withholds everything).
- `e2e/s5-play.test.mjs` (Playwright Chromium, production build, fresh DATA_DIR): Workflow D on desktop and
  at 390x844 (Chromium emulation, not WebKit) plus a matchup flow. `PLAY_SHOTS=<dir>` saves screenshots,
  `PLAY_VIDEO=<dir>` records the phone run.
