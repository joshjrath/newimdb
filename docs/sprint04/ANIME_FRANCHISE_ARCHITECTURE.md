# Anime, manga & franchise intelligence (Sprint 04, milestone B)

Status: implemented on fictional data; all writes go through `POST /api/eco` actions (`src/lib/intel/actions/s4-anime.ts`).
Schema: tables from migrations 30–31 only (no new migrations).

## Modules (`src/lib/s4/anime/`)
| Module | What it does |
|---|---|
| `reveal.ts` | Episode positions (main seasons/cours, same order as the Spoiler Shield) and the reveal rule used by the whole area. Also resolves "episode N" / "chapter N" to ids. |
| `structure.ts` | Sagas / arcs / parts (`story_part` + `story_part_range`), nesting, overlapping and split ranges, arc rating (`subject_rating` subject `story_part` + append-only `rating_history`). Reads the older `arc` table alongside (read-only, never moved or rewritten). |
| `episodes.ts` | Paged episode browser (50/page, max 100; jump to a position; filters by season, classification, state, favourite, arc). Episode metadata (`episode_meta`) with provenance + certainty, your episode reviews, episode rewatches. |
| `orders.ts` | Viewing orders: derived **release** and **canon-only** orders (computed, never stored → never stale), stored chronological / recommended / custom orders (`viewing_order*`) whose entries can be titles, seasons/cours/specials, episodes, arcs or chapters. Windowed (200 per load). Conflict-checked edits. |
| `meta.ts` | Credits (studios, staff, voice actors per character), OP/ED themes (names + your rating only; no audio), dub/sub & language preference, catalogue source/adaptation status (labelled cached). |
| `adaptation.ts` | Anime ↔ manga (any adaptation ↔ source) mappings with explicit precision, "continue reading", adaptation progress. |
| `hq.ts` | Anime HQ sections (bounded, ≤12 cards each). Release date labels: official / estimated / unconfirmed / delayed. |
| `season.ts` | Offline seasonal browse over the cached AniList catalogue matched to the library. |
| `analytics.ts` | Episode heatmap (compact tuples, capped at 3,000 cells), season progression, arc comparison, library-wide insights. |
| `universe.ts` | Franchise Universe Explorer data: groups (main / spin-offs & companions / remakes & alternate timelines), deterministic graph layout, spoiler-filtered characters, factions, sagas, moments; upcoming; other universes a title belongs to. |

## UI
- `/anime` — Anime HQ: continue watching, airing, upcoming (date labels), sequels, recently watched episodes, planned, backlog (on hold or planned >180 days), favourites, franchise progress, manga/source progress, recommendations (Sprint 03 recommender, `types: ["anime"]`).
- `/anime/season` — seasonal browse: year, season, studio, genre, format, episode length, status, in-library filter, sort; paged 48.
- `/anime/insights` — airing vs completed, canon vs filler (watched episodes), top episodes, studios, voice actors, franchise completion, rewatches.
- Title page (anime/TV; manga/books/comics only when linked to an adaptation): `AnimeTitlePanel` → tabs *Arcs & sagas · Episode guide · Viewing orders · Credits & music · Manga & source · Stats*. The existing episode grid still owns watched state and ratings; the episode guide never changes them.
- `/franchises/[id]` — existing franchise page + `UniverseExplorer` (SVG map with an equivalent connection list, "connect titles" form with all relation types, groups, release order, ranking, characters, factions, sagas, moments, upcoming, "also part of"). `/universe/[id]` redirects there.

## Spoiler rules (server-side omission)
- An episode's title/overview is sent only if: shield off, **or** its position ≤ your contiguous frontier, **or** you watched that episode. Watching ahead does not unlock the gap. A title marked *completed* does not reveal unwatched episodes (covers airing series marked completed early).
- Arc names: your own arcs are always shown; provider/imported arc names are withheld until the arc's first episode is at most one past your frontier (or you've watched one of its episodes).
- Voice credits whose character hasn't been reached are **omitted** (a count is shown); protagonists are not assumed safe.
- Universe characters need a revealed first appearance (structured `first_episode_id` / `first_unit_id` / `first_sort`), or a finished title that is not still airing per the catalogue. Lore entities with a reveal point wait until it's reached; moments other than `spoiler = 'none'` need their episode/chapter reached.
- Mapping notes are withheld with their episode. Adaptation progress is independent: watching never marks chapters read, and vice versa.

## Data preservation
- Metadata (`episode_meta`, provider/import `story_part`, `adaptation_map` with `source`) is separate from personal values (`episode_assessment`, `reading_mark`, reviews, ratings). Provider classification never overwrites a `source = 'user'` correction (`importEpisodeMeta` reports `kept`). Editing an imported part/mapping/order makes it yours.
- Deletes (arc, order, mapping, credit, theme, rewatch, metadata correction) use `deleteUndoable` → exact undo via `undo`.
- Mappings are never inferred. "Continue reading" uses only the last *mapped* episode you watched; beyond it the state is `gap` and the message says nothing later is guessed.

## Performance
- No full episode lists are sent to the browser by this area: pages of 50; heatmap as `[n, rating, state]` tuples capped at 3,000; orders windowed at 200; mappings capped at 500 per request; graph capped at 40 nodes by default ("N more not drawn").
- Verified: 1,100-episode fictional series paginates (22 pages) with jump-to-position.

## Tests
`tests/s4-anime.test.ts` (15): arcs → logging → arc review workflow; imported arc names withheld; legacy arcs untouched + exact undo; 1,100-episode paging and spoiler omission (out-of-order, completed-but-unwatched); provider vs user classification; reviews/rewatches separate; orders; mapping precision, no guessing, gap, independent progress; voice-credit omission; universe graph/characters/multi-universe; HQ; season browse; action schemas.

Demo data: `scripts/demo/anime.seed.ts` (fictional; new file only; `SEED_ANIME=1 SEED_CONFIRM_FICTIONAL=1`).

## Limitations / honest notes
- Seasonal browse only shows what the background catalogue crawler has cached (no live call); empty state says so.
- Reading-unit ranges in arcs are stored but counted only for episodes (manga-side arc progress is not computed yet).
- The universe graph uses a simple lane layout (columns by year), not force-directed; edge labels can overlap nodes on dense maps. The list below it is the accessible equivalent.
- The **pre-existing** episode grid (`EpisodesSection`) and character board on the title page still send later episode titles / unreached characters in client data — that is the remediation area's server-side spoiler work, not changed here.
- Studios/VAs averages use only your ratings and require ≥2 rated titles to rank above unrated ones.
