# Media kinds (capability-based)

Source: `src/lib/media/kinds.ts`. Tested in `tests/kinds.test.ts`.

Each kind is described by what it can do, not by pretending to be another kind:

| Kind | Available | Progress unit | Subdivisions | Notable capabilities |
|---|---|---|---|---|
| movie | yes | watch | — | runtime, theatrical, sessions (rewatches), companions |
| tv | yes | episode | season, special | unit ratings, release calendar, rankable when finished |
| anime | yes | episode | season, cour, arc, part, special | unit ratings, filler, theatrical films |
| game | no | hour | dlc | platforms, sessions, companions |
| book | no | page | part | sessions (rereads) |
| manga | no | chapter | volume, chapter, arc | unit ratings |
| comic | no | issue | volume, issue, arc | unit ratings |

**Available** means the kind has real storage and screens. Only available kinds appear in
navigation, filters, search or quick add, so there are no empty departments. A test ties
`available` to the database's `media.type` CHECK constraint.

## Adding a kind later (planned for Sprint 02, not done)

1. Forward-only migration that rebuilds `media` with the wider CHECK. SQLite can't alter a CHECK in place, so this is a table rebuild: create `media_new`, copy, swap, inside one transaction, with `foreign_keys` handled per the SQLite 12-step procedure.
   Test it on copies with `scripts/inventory.ts --compare`. Every personal fingerprint must match.
2. Give the kind its own progress storage where episodes don't fit (games: play sessions and hours; books: pages), rather than reusing `segment`/`episode`.
3. Flip `available: true`. Navigation, palette and filters pick it up from the registry.

This needs explicit approval because it rebuilds the main table.
