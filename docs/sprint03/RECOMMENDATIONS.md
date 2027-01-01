# Recommendations (Sprint 03, taste area)

Code: `src/lib/intel/recs/` (`recommend(mode, opts, db)`), feedback in `recs/feedback.ts`, UI in
`src/components/recommend/ForYou.tsx` (the **For you** tab of `/recommended`). Actions: `rec.list`,
`rec.feedback`, `rec.undoFeedback`, `rec.redoFeedback`.

## Principles

- Everything comes from **your own records**: ratings, statuses, progress, spaces, people, services.
  Nothing random and no fixed demo list: the same records always give the same list.
- **Every pick says why.** At least one reason based on your records (a feature you rate highly,
  with the titles behind it, or the progress, list, space or service that put it there). "Where it
  came from" is never counted as a reason. A feature you rate low shows as a heads-up instead of
  being hidden.
- **Nothing is written to personal records.** Feedback goes to `rec_feedback`; "Already
  experienced" hides a suggestion and does **not** mark it watched.
- **Offline first.** Library picks need no network. Catalogue items come from local caches only:
  - `library`: in your library
  - `cached`: the AniList catalogue (`anime_catalog`) or cached TMDB picks (`recommendation`)
  - `sample`: fictional fixtures, **only** with `CATALOG_FIXTURES=1`, always labelled
    "Sample data (not live)"
  - `live`: reserved; `recommend()` never fetches

  `providers` in the result says which sources answered (`cached`, `unavailable` or `unconfigured`).

## The taste model (shared with Entertainment DNA)

For every feature f (genre, theme/tag, creator/studio, franchise, format, decade):

    weight(f) = Σ (rating − your average) / (n_f + 2)        in stars

That is shrinkage with K = 2: one 5★ title moves a genre by a third of its distance from your
average, and 8 titles move it by 80%. Your corrections (`taste_adjustment`) and "less like this"
feedback then apply (see DNA below).

A candidate's taste score:

    taste = Σ weight(f) · c(dim) / √(number of its features that have a weight)

with c = genre 1, franchise 1, theme 0.8, creator 0.8, format 0.5, decade 0.3. The square root
stops titles with many tags from winning on quantity alone.

For anime in your library, public AniList catalogue metadata (genres, tags not marked as spoilers,
studios) is used as features, matched by AniList id or exact title, so library and catalogue are
described in the same terms. Spoiler-tagged catalogue tags are never used.

## Modes

| Mode | Candidates | Score | Needs |
|---|---|---|---|
| For You | not-yet-experienced library + catalogue, ≥ 2 known features | mean + taste + crowd nudge (±0.15★ max) | 5 ratings |
| Hidden Gems | the same, in the least-popular 40% with crowd score ≥ 7/10, taste > 0 | mean + taste | 5 ratings |
| Finish Something | library titles watching or on hold | 2 × share done + 0.5 × taste − 0.2 if on hold | — |
| Something Different | ≥ 50% of genres/themes met ≤ once, nothing you rate ≤ −0.2★ | unfamiliar share + 0.3 × max(0, taste) | 5 ratings |
| Based on Favourites | shares ≥ 2 features, or a creator or franchise, with a title rated ≥ max(4, min(5, mean + 0.5)) | weighted overlap (franchise 3, creator 2, other 1) / √(sizes) + 0.2 × taste | 5 ratings |
| Watch Together | screen titles and games on a shared space's list, or matching what you rated when watching with others | +1 if on a space list, + mean + taste (shared-viewing model once ≥ 3 shared ratings) | a space, or people on ≥ 2 titles |
| Short | known or typical length ≤ `maxMinutes` (default 120) | mean + taste + nudge | — |
| Long-Term Adventures | length ≥ 20 h | mean + taste + nudge | — |
| From Your Backlog | unexperienced library titles | mean + taste | — |
| Available Through Your Services | library titles with `media_access` on an active or trial service, or owned, free or borrowed | mean + taste (+0.3 if in progress) | recorded access |

Lengths are labelled by how they're known: `verified` (provider runtime × episodes),
`user` (your `duration_estimate`), `assumed` (typical length, shown as "about … (typical length)")
or `unknown` (never used to filter).

## Related works, sequels and spoilers

- Adaptations in another format are **related, never duplicates**: a catalogue item is dropped only
  when it is the same format and the same title or external id as a library title. Otherwise the
  link is shown ("An adaptation of X (Book), which you rated 5★").
- A sequel (a `media_relation` prequel link, or an AniList `PREQUEL`/`PARENT` relation) is held back
  until you have finished what it follows. Once you have, it says "Continues X, which you finished
  and rated …" and gets up to +0.5★ ((that rating − your average) / 2).
- Reasons never name episode titles or anything beyond your progress; Finish Something shows
  counts only ("11 of 12 episodes done").

## Feedback

| Choice | Effect |
|---|---|
| Interested | +0.5★, "You said you're interested" |
| Save for later | +0.25★, "You saved this for later", listed under Saved |
| Already experienced | hidden everywhere; the record is **not** changed |
| Less like this | hidden, and each of its genres, themes and creators gets −0.25★ (down to −1★) |
| Not interested | hidden everywhere |
| Dismiss | hidden in that mode only |

Undo stamps `undone_at`: the row stays, and its effect stops. Library subjects are stored as
`media:<uid>`, so feedback survives a restore that renumbers ids.

## Insufficient data

The taste modes need 5 ratings, and say so (`state: "insufficient"` with the reason in `basis`).
Together needs a space or shared-viewing records; Services needs recorded access. An empty result is
`state: "empty"` with a plain explanation. Nothing is padded to fill a page.
