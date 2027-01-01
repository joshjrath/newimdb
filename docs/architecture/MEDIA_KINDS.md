# Media kinds (capability-based)

Source: `src/lib/media/kinds.ts`. Tested in `tests/kinds.test.ts`.

Each kind is described by what it can do, not by pretending to be another kind:

| Kind | Available | Progress unit | Subdivisions | Notable capabilities |
|---|---|---|---|---|
| movie | yes | watch | — | runtime, theatrical, sessions (rewatches), companions |
| tv | yes | episode | season, special | unit ratings, release calendar, rankable when finished |
| anime | yes | episode | season, cour, arc, part, special | unit ratings, filler, theatrical films |
| game | yes | hour / percent | dlc | platforms, playthroughs, sessions, milestones, companions |
| book | yes | page (or minutes for audiobooks) | part | editions, read-throughs (rereads), sessions |
| manga | yes | chapter | volume, chapter, arc | unit ratings, continuities |
| comic | yes | issue | volume, issue, arc | unit ratings, collected editions, continuities |

**Available** means the kind has real storage and screens. Only available kinds appear in
navigation, filters, search or quick add, so there are no empty departments. A test ties
`available` to the database's `media.type` CHECK constraint.

## How the new kinds were added (Sprint 02)

1. Schema 26 rebuilt `media` and `ranking_item` to widen their CHECK constraints (identity-preserving,
   digest-verified, one transaction; see `docs/recovery/RECOVERY.md` §10).
2. Schema 27 gave games, books, manga and comics their own storage. Nothing pretends to be an episode:
   see `docs/architecture/ECOSYSTEM.md`.
3. All seven kinds are `available: true`; navigation, filters and the palette read the registry.
