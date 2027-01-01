# Sprint 04 — Depth: characters, lore, Rating Lab, comparisons, Hall of Fame, Awards

All of this is personal opinion layered on top of your records. Nothing here changes `review.rating`, and nothing is invented: no back-filled history, no auto-chosen winners, no guessed first appearances.

## Routes
| Route | What |
|---|---|
| `/characters` | Character directory (search incl. aliases, role/kind/franchise/favourite filters, paged) and `?view=boards` leaderboards |
| `/characters/[id]` | Profile: aliases, version label / version-of, franchise, appearances across adaptations with structured first appearances, voices (from `credit` role='voice'), relationships, affiliations, your rating / criteria / notes / favourite, Arena rank |
| `/lore`, `/lore/[id]` | Factions, organizations, teams, locations, powers, items, events; links to characters/titles/other lore |
| `/lab` | Rating Lab: titles overview, `?title=` editor, templates, criteria descriptions, adaptation pairs |
| `/compare?s=media:1,character:2` | Side by side (2–6). Opinion / records / metadata are separate table groups. Saved comparisons in `app_setting` `compare.saved` |
| `/hall` | Hall of Fame categories, ↑/↓ reorder buttons (keyboard + touch), induct via picker or `?add=subject:id`, suggestions kept separate |
| `/awards`, `/awards/[id]` | Specular Awards ceremonies (year or custom period) |
| Title pages | `DepthTitlePanels`: collapsed Rating Lab criteria, characters & lore summary, Compare / Hall links |

## Spoiler rules (server-side)
`src/lib/s4/depth/reveal.ts` decides visibility before anything is sent to the client:
- A character is visible if you finished a title they're in, or a structured first appearance (episode/unit) is within your progress (via `src/lib/spoiler/guard.ts`), or the legacy `first_sort` is within progress. **Unknown first appearance = hidden, protagonists included.** Characters you've rated, favourited or noted are "known" and shown.
- Hidden characters and lore are counted ("3 hidden"), never named; their profile pages return only a hidden notice. `?spoilers=1` reveals deliberately.
- Relations and lore links with a reveal point beyond progress, or pointing to a hidden character, are withheld.
- Search only matches visible characters (no leak through aliases).
- Arena character candidates use the same rule (the earlier protagonist exemption was removed).

## Rating Lab
- 0.5–5 scale only. 10-point / 100-point / letter grade are labelled *derived views*.
- Built-in templates (Anime, Games, Film & TV, Books, Manga & comics, Characters) are suggestions, not stored until you save your own. One default per kind.
- Character criteria are `rating_criterion` rows with keys `char_*` and `kinds ["character"]`, inserted with `INSERT OR IGNORE` only when absent; existing rows are never changed. Rename/hide them in Rating Studio.
- Every score change appends to `rating_history` with a context (first / rewatch / revisit / update). "Record current rating" snapshots the overall rating. No earlier history is fabricated.
- Part ratings (arc, season, story part, moment, franchise, lore) use `subject_rating` / `subject_score`.

## Leaderboards
all, protagonists, antagonists, supporting, villains (char_antagonist), designs (char_design), development (char_development), powers (char_powers); filter by franchise. Sorted by your value → Arena rating → name. Labelled as opinion, not canon. Arena now also supports story parts, moments and lore entities.

## Awards
- Default 16 categories. Nominee suggestions are grounded in the period's records (watch log, review dates, episode assessments, reading marks, activity sessions, finished runs). Best Villain is limited to antagonists; hidden characters are never suggested or nominatable.
- Statuses: nominee, shortlist, winner (one per category; the previous winner moves to shortlist), honourable mention. Undo everywhere.
- Pairwise votes are stored in `arena_match` with scope `award:<ceremony uid>:<category>`; they're excluded from Arena rankings and only *inform* — winners are chosen manually.
- Bracket is computed from vote ratings.
- Finalize → read-only archive; every write throws a `final` conflict. Reopen requires explicit confirmation.
- `ceremonyForYear(year)` is provided for a Wrapped link (integration request; Wrapped files untouched).

## Actions (`src/lib/intel/actions/s4-depth.ts`, all zod `.strict()`, owner-only via POST /api/eco)
`character.*` list, profile, extras, first, firstBy, firstOptions, firstRestore, setRole, relate, unrelate, scores, rate, leaderboard ·
`lore.*` list, get, add, update, delete, link, unlink ·
`lab.*` title, scores, scoresRestore, rate, rateRestore, snapshot, history, template.save, template.delete, criterion.describe, criteria.ensureCharacter ·
`compare.*` run, save, remove, restore ·
`hall.*` induct, update, reorder, remove ·
`awards.*` create, view, update, finalize, reopen, delete, category.add/rename/remove, suggestions, nominate, nominateSuggested, status, statusRestore, note, unnominate, vote, undoVote.

## Tests
`tests/s4-depth.test.ts` — includes workflows "character ranking" and "annual awards", "overall ratings untouched", "hidden lore omitted", protagonist-not-safe, search leak, relations withheld, first appearance by number.

## Known limitations
- The guard's unit check requires `continuity='main'`; `reading_unit.continuity` is often NULL, so chapter-level reveals fall back to "finished title" (spoiler guard owner).
- Lore reveal points are per title (finish) or exact episode/unit; no arc-level reveal yet.
- `/characters` no longer uses the old `CharactersBoard` (eco component, not removed).
