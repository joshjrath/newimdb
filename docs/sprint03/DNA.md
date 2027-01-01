# Entertainment DNA (Sprint 03, taste area)

Code: `src/lib/intel/dna/` (`tasteProfile(db)`, `dnaDashboard(db)`, `setAdjustment`), page `/dna`.

## What each facet carries (never blended)

- **Enjoyment**: the shrunk per-feature weight (see RECOMMENDATIONS.md, K = 2) divided by 1.5★
  and clamped to −1…1. It is relative to **your own** average, and `null` when nothing with the
  feature is rated.
- **Frequency**: titles you have experienced with it, rated or not.
- **Completion**: finished ÷ (finished + dropped), when any are finished or dropped.
- **n and confidence**: the ratings the enjoyment rests on: low (< 3), medium (3–7), high (≥ 8).
- **Evidence**: the average against your overall average, the top-rated titles (linked), the
  lowest-rated one, finished/dropped counts and your correction.

Popularity is **not** used anywhere in the DNA.

Dimensions: format, genre, theme/tag, franchise, creator/studio, release decade, and characters
(the ones you rated or favourited, compared with your average title rating, always low confidence).

"Experienced" means a rating, a status past "plan", a watch date, a watched episode, a read unit,
a session or a playthrough with progress.

## Dashboard

- Rating distribution (half-star histogram) and spread
- Per format: experienced, rated, average, finished, dropped, active
- Evolution by year from the analytics ledger: records, average rating of titles rated that year,
  main format, and the best-rated genre (needs ≥ 2 rated titles in the genre that year)
- Habits: weekday, solo vs shared, rewatches, cinema visits, median session length; undated
  records are counted and left out of the charts
- Detailed criteria averages against the overall rating

The profile needs 5 ratings to be `ok`. With fewer it is `insufficient`: shown, with a
low-confidence warning. With no activity at all it is `empty`.

## Corrections

`taste_adjustment(dimension, value, stance)`, one per facet:

| Stance | Effect |
|---|---|
| more | +0.5★ |
| less | −0.5★ |
| not_me | at most −0.75★, never a favourite |
| hide | left out of the profile; titles with it are left out of recommendations |

Corrections never touch ratings or history. Setting a stance returns the previous one, so Undo puts
it back exactly. A correction for a feature with no records still steers recommendations.
