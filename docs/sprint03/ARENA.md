# Ranking Arena (Sprint 03, taste area)

Code: `src/lib/intel/arena/` (`leaderboard(subject, scope, db)`, `math.ts`, `entities.ts`), page
`/arena`. Only `arena_match` is written, except when you explicitly apply to a board.

## Model: Bradley–Terry, MAP with a Normal prior

    P(i beats j) = 1 / (1 + exp(θj − θi)),   θ ~ Normal(0, 1)

- A tie counts as ½ a win each. A skip is stored but carries no information. Undone matches are
  ignored.
- Fitting uses cyclic Newton steps on each θ. The log-posterior is strictly concave, so there is one
  optimum, independent of the order of matches (tested, including gradient ≈ 0 at the solution).
- The prior keeps an undefeated item finite and pulls little-compared items towards the middle.
- **Uncertainty** (Laplace): sd(θi) = 1/√(1 + Σ p(1−p)) over i's matches.
- **Display**: rating = 1500 + θ·400/ln 10 (Elo-like), shown as ± 1.96·sd on the same scale, a 95%
  range. An item never compared is 1500 ± 340.
- Ratings use every match of a subject, whatever filter it was made under. A leaderboard is that fit
  restricted to the filter's items.

## Pair selection

The next pair maximises (sd_i² + sd_j²) · p(1−p): a close contest between things we know least
about. It is divided by (1 + times the pair was compared), multiplied by 0.01 if the pair came up in
the last min(20, n/2) comparisons, and excluded if skipped in the last 200. For pools over 120, the
120 most uncertain items are paired with their 12 nearest rivals on each side (3,000 items in well
under a second). The choice is deterministic; sides alternate.

## Leaderboard, tiers, movement

- Only items with at least one (non-skip) comparison are ranked. The rest are "not compared yet".
- Tiers by rank percentile (share ranked above): S < 10% ≤ A < 30% ≤ B < 60% ≤ C < 80% ≤ D < 95% ≤ F.
  #1 is always S.
- Movement is the rank change against the fit without your last 10 comparisons.
- W–L–T counts come from the same matches.

## Subjects and spoiler safety

Titles (any format), characters, seasons, episodes, arcs, chapters/issues and franchises. Only
things you have experienced are offered:

| Subject | Offered when |
|---|---|
| Title | a film you've seen; anything else finished or dropped |
| Season | every episode of it watched, or the title finished |
| Episode | watched |
| Arc | the title finished, or an episode arc within your contiguous progress |
| Character | you rated or favourited them, or the Spoiler Shield shows them (protagonists, or first appearance within progress) |
| Chapter/issue | read |
| Franchise | at least one title in it experienced |

Filters: everything, one format, a list (collection) or a franchise. Recording a match re-checks
that both sides are offerable.

## Controls

Tap a side (mobile targets ≥ 44 px), or use the keys ←/A, →/D, ↓/T tie, S skip, U/Backspace undo,
R compare again. Undo keeps the match in history as undone; Redo restores it.

## Apply to a board (preview → confirm → undo)

1. **Preview** (`arena.applyPreview`) writes nothing. It lists the proposed order or tiers,
   added/moved/removed counts and a fingerprint.
2. **Confirm** (`arena.apply`) needs that fingerprint. If the arena or the board changed since the
   preview it is refused ("Preview again"). Only that one board is written: `board_top`/`board_tier`
   for titles, `board_entry` for other subjects. A new board is created if asked.
3. **Undo** (`arena.applyUndo`) restores the board's exact previous contents, or deletes the board
   if the apply created it.

Star ratings, statuses, the kind rankings (`ranking_item`, `tier_item`) and the arena history are
never changed (tested).
