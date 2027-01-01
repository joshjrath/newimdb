# Sprint 04 — Moments, Memory Vault, Personal Wiki, Global Search, Metadata Review

Area: **memory**. Schema: migration 32 tables (no new migrations). Actions: `src/lib/intel/actions/s4-memory.ts`
(all via `POST /api/eco`, owner-only, same-origin, zod `.strict()`). Library: `src/lib/s4/memory/*`, `src/lib/s4/search/index.ts`.

## Spoilers (server-side)
`src/lib/s4/memory/visibility.ts` makes one decision for moments, wiki notes and search hits, **on the server**;
withheld items are dropped (or replaced by a placeholder carrying no text, characters or position) before any
response or render. Rules: author-marked `none` → shown; Shield off → shown; title finished → shown; known position
(episode/unit) → `revealMany` from `src/lib/spoiler/guard.ts`; unknown position on an unfinished title → hidden.
Characters (search, moment character picker) use their structured first appearance, then `first_sort`; protagonists
get **no** exemption. Episode/chapter titles beyond progress are offered by number only in pickers.

## Moments (`/moments`, title pages)
- `moment` + `moment_character` + `moment_list`/`moment_list_item` (collections, manual order via move up/down).
- Logging needs only title + name (compact composer on every title page; "More details" for where/timestamp/rating/
  quote/description/tags/characters/own link/spoiler level). Links must be http(s); no clips are stored.
- Filters: kind, tag, character, favourite, collection, title, free text; sorts: newest, rating, story order, A–Z.
  Paged (30). Ranking = your moment ratings (`momentRanking`). "Compare" links to `/compare?s=moment:<id>`.
- Edits take `expectUpdatedAt` (stale edits refused); deletes are exact and undoable (`undo` action, 14 days).

## Memory Vault (`/memories`)
- `memory` + `memory_link` (media, moment, person, franchise, character, plan, session, space, lore).
- Date precision: day / month / year / range / approximate / none, validated per precision and **never completed or
  guessed**; undated memories are kept and listed after dated ones ("Undated" archive bucket).
- Yearly + lifetime archive (`memoryArchive`). The year summary is produced from counts of recorded rows and is always
  labelled **"Summary generated from your records"**.
- "Approve for Ash HQ" requires an explicit confirmation (`memory.share {approved:true, confirm:true}`).
  `approvedMemoriesForBridge(db, {since?})` is the only export path: approved memories only; fields = externalId(uid),
  title, body, kind, date fields, linked **title names**, updatedAt. Never people, places or other links.

## Personal Wiki (`/wiki`, `/wiki/[slug]`, `/wiki/new?about=media:<id>`)
- Safe markup parsed to a token tree and rendered as React elements (no HTML injection; only http(s) external links).
  Syntax: headings, lists, bold, italic, code, quote, `||your spoiler||`, `[label](https://…)`,
  `[[character:12|Name]]`, `[[media:<uid|id>]]`, `[[wiki:<slug>]]`, `[[franchise|lore|moment|memory|person|list:<id>]]`.
- `wiki_link` kept in sync on save → links + backlinks; links to hidden notes/moments render as "hidden note/moment"
  without destination; dangling links are shown struck through.
- Verification: personal note / theory / verified externally. `business_relevant` flag (read by
  `businessRelevantNotes()` for the bridge; nothing is sent by this area).
- History: each text change stores the previous version in `wiki_revision` (toggle `wiki.history`, default on; stored
  in `app_setting.wiki_history`). Restore keeps the current text as a revision first. Stale edits refused.
- Spoiler point: `reveal_media_id` (+ episode/unit). Tied to a title only → hidden until finished.
- Note: `||inline spoilers||` are the author's own click-to-reveal text and are sent to the page (inside `<details>`);
  progress-based hiding is done server-side via the spoiler point.

## Global Search 2.0 (`/search`, `GET /api/search?q=&kinds=&limit=`)
- FTS5 `search_index` (derived, rebuildable, volatile in inventory). Kinds: media (+aliases, creators), characters
  (+aliases), franchises, lore, episodes (+overviews), seasons, arcs (story parts + legacy arcs), chapters/issues,
  reviews & watch notes, rankings, moments, wiki, memories, collections (lists + moment collections), activity notes, releases.
- Freshness: per-kind fingerprint rows (`kind='__fp'`) inside the index; `ensureSearchIndex` rebuilds only stale kinds,
  and skips even that when the connection hasn't written anything (`total_changes()` + `data_version`). Memory-area
  write paths upsert their rows immediately. `rebuildSearchIndex()` / `search.rebuild` rebuilds all (idempotent).
- Input is reduced to quoted prefix words (no FTS syntax from users). Ranking: bm25 × kind weight.
- Query-time: up to 600 candidates are resolved against **live** records and filtered for visibility before the cut;
  response-time: only visible hits are returned, snippets come only from their own text, and only a count of withheld
  matches is reported. Deleted records never appear (resolution fails).
- UI: `/` focuses, ↑/↓/Enter, kind filters with counts, recents in localStorage only.

## Metadata Review (`/studio/review`)
Checks: missing artwork, incomplete metadata (year/overview/runtime), potential duplicates (existing `findDuplicates`,
read-only → Data health), episode number gaps/repeats, titles sharing a series name without relation/franchise,
shared or disagreeing external ids, uncertain release dates / reading order, adaptation relations without mappings,
characters without a first appearance. Each item: source, suggestion, affected-record preview, link.
Listing never writes. `review.apply {approve:true}` re-detects the item and applies only **additive** suggestions
(currently: link two titles as `related`, returns an undo `relation.remove`). Merges/deletes/replacements are never
done here. Dismissals in `review_dismissal` (undo/clear available).

## Tests
`tests/s4-memory.test.ts` (16): moment logging + field preservation, parent validation, server-side withholding (no
leaked text/characters/position), stale-edit refusal and exact undo, workflow "character ranked in Arena → moment",
undated/imprecise dates preserved, links and generated-summary label, Ash HQ selector (approved only, minimal fields,
no people/places), safe markup + backlinks, revisions/restore, withheld wiki notes and links, search coverage /
idempotent rebuild / lazy staleness / deletion, search spoiler omission, FTS input sanitising, review no-mutation +
approval + additive apply + dismissal, episode gaps and first-appearance checks.

## Limitations
- Moments on titles without episodes/chapters (films, games) stay hidden until the title is finished unless marked
  "not a spoiler" (conservative by design).
- `guard.ts` (remediation area) currently only positions reading units whose `continuity = 'main'`; units with a NULL
  continuity are treated as unknown (hidden) until that guard is hardened.
- Arena subject `moment` and `subject_rating` for moments are not wired here (arena entities live outside this area);
  moments carry their own rating.
- Character links go to `/characters?c=<id>` and lore to `/lore/<id>` (depth area routes).
