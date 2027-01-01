# Rating Intelligence

Route: `/insights/ratings` (owner only). Code: `src/lib/s5/intel/` (ratings.ts, audience.ts, predict.ts, franchise.ts, nostalgia.ts), actions `history.*` in `src/lib/intel/actions/s5-history.ts`.

It extends what exists rather than adding a second scoring system: the Taste DNA library and model (`src/lib/intel/dna`) supply features and weights, the recommender (`src/lib/intel/recs`) supplies the taste score, and the Rating Lab (`/lab`, `rating_score`, `rating_history`) supplies criteria.

## Your ratings

- Distribution (half stars), mean and spread, by format.
- By genre, franchise, creator/studio/developer, and release decade: average, difference from your mean, sample size and a confidence word. Groups with fewer than 3 rated titles are listed as **not enough data**, not ranked. Creators only appear when at least 3 rated titles share one.
- First time vs rewatch/replay: only where a rewatch has its own rating (`rewatch.rating`) *and* the title has a rating; episode rewatches compare the episode's first rating with its rewatch rating.
- Over time: only ratings actually recorded at a time (rewatch ratings, Rating Lab history, Sprint 05 changes). Current ratings are never back-dated into a year.

## Criteria associated with enjoyment

Per Rating Lab criterion **per format** (criteria differ by format and are never pooled across formats): Pearson correlation with the overall rating, average overall when the criterion is ≥ 4 vs ≤ 3, and a strength word. Needs 6+ titles scored on both; otherwise **not enough data**. Correlation is described as association, not cause.

## You vs the audience

Sources, all with provenance:

- `external_rating` rows: provider, value, scale, votes, retrieved date and provenance `live | file | fixture | mock`. Fixture and mock rows are excluded from all comparisons (the page counts them separately) and are labelled wherever shown for a single title.
- IMDb from `media.imdb_rating` only when `imdb_rating_at` is set (provenance `file`, from the IMDb ratings dataset). Without a retrieval date the provenance is unknown and it is not used.
- `media.third_party_rating` is **not** used: its provenance isn't recorded.

Normalisation: both your rating (0.5–5) and the provider's score are mapped linearly to 0–100. Providers are **never combined**: each provider has its own summary and lists. A gap of 15+ points counts as "more" or "less".

Lists per provider: enjoyed more / less than the audience, underrated favourites (you 4.5★+, audience under 70), acclaimed titles that didn't land (audience 80+, you 3★ or less), genres where you differ (3+ titles, 8+ points), franchises where you align (2+ titles). Nothing is fetched here; `history.audienceSet` requires a provenance.

## Predicted enjoyment

`predictEnjoyment(mediaId)` / `predictMany` / `likelyNext`: a forecast in stars with a low–high range, a confidence (low / medium / high) with its reason, and explanations:

- the recommender's taste parts (genres, themes, creators, franchise…),
- continuation (you rated the prequel / source),
- characters you like who appear (only those visible under the Spoiler Shield),
- Rating Lab criteria that matter for this format,
- completion risk (formats and lengths you tend to drop),
- your "more/less like this" feedback.

A forecast is **never** a rating: it is never written anywhere (tests assert the review table and history are unchanged after predictions), and the UI labels it "a forecast, not a rating". It needs at least 5 ratings and traits you have rated before; otherwise it says there isn't enough data.

The existing recommender now attaches the same forecast to its picks (`Rec.forecast`, type `Forecast` in `src/lib/intel/contracts.ts`), only when there are enough ratings.

## Franchise intelligence

`franchiseInsights(franchiseId)` (for the Universe Explorer): entries with your rating or a forecast, entries that align with your taste, rating trajectory by release order, unexplored entries, which you may enjoy most, by format and era, your rated/favourite characters (spoiler-checked with `characterVisibility`; hidden ones are counted, never named), and the franchise's timeline from the Time Machine. `franchisesToExplore(limit)` ranks franchises by the best forecast among unexplored entries. Only titles already in your library are named.

## Nostalgia and changing opinions

- Titles tied to memories and journal entries.
- Opinion changes: only when at least two ratings were *recorded* on different days (rewatch ratings, Rating Lab history, history events). One recorded rating is not a change.
- Long-term favourites: 4.5★+ with activity spanning three or more years.
- Consistently at the top: titles appearing in several of your top lists, Hall of Fame and snapshots.
- No psychological claims: the page reports what's recorded.
- Reflections (`rating_reflection`): your own notes on how your opinion changed. Add, edit, remove (soft delete) and restore via `history.reflection*`.

## Accuracy summary

- Every number has its sample size; thin groups say "not enough data".
- Current ratings are labelled as current; ratings recorded at a time are labelled with their date.
- No external data is fabricated; test data is labelled and excluded.
