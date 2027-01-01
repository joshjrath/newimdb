# Sprint 03 architecture

```
                 ┌──────────────── pages (App Router, server components) ────────────────┐
                 │ / · /assistant · /dna · /recommended · /arena · /queue · /wrapped ·    │
                 │ /services · /together/[id] · /calendar · /stats · /notifications · …   │
                 └───────────────┬───────────────────────────────┬───────────────────────┘
                                 │ read (direct)                 │ write: POST /api/eco {action,args}
                                 ▼                               ▼
 ┌────────── intelligence layer: src/lib/intel ──────────┐   ACTIONS registry (zod per action)
 │ assistant/  intent parser → answer builders → typed   │   src/lib/eco/actions.ts + intel/actions/*
 │             answers; proposals (preview/confirm/undo) │        │
 │ recs/       10 modes, reasons, feedback               │        ▼
 │ dna/        facets: enjoyment/frequency/completion    │   repositories (src/lib/repo/**)
 │ arena/      Bradley–Terry + uncertainty, pair choice  │   exact undo: repo/eco/exactDelete.ts
 │ planner/    11 modes, labelled durations              │
 │ services/   spend per currency, usage rules           │
 │ together/   space-only insight, slots                 │
 │ notify/     opt-in inbox, briefing, job               │
 │ wrapped/    year / month / lifetime                   │
 └──────┬───────────────────────┬────────────────────────┘
        │                       │
        ▼                       ▼
  analytics foundation     Spoiler Shield
  src/lib/analytics        src/lib/spoiler/shield.ts
  ledger → facts           contiguous progress frontier
  (one definition for Home, Insights, Goals, Wrapped, Assistant)
        │
        ▼
  SQLite (better-sqlite3, WAL, FK on) — migrations 1–29, verified pre-migration copies
```

## Principles, and where they are enforced
- **One set of numbers.**
  - Every count and duration comes from `analytics/ledger.ts` (one entry per personal record) and
    `analytics/facts.ts`.
  - Definitions are in `ANALYTICS.md`.
  - Page-specific SQL totals were removed from Home, Insights, Goals and per-format insights.
- **Grounded.**
  - Answers, recommendations, DNA facets and plans carry `Evidence[]` pointing at real records.
  - Empty or insufficient states are explicit (`DataState`).
  - Nothing is randomly selected or static.
- **Spoiler-safe.**
  - `progressFor()` gives each title's contiguous progress frontier; skipped episodes count as
    passed.
  - `shouldHide()` is used by character lists, the Assistant (which shows episode codes only and
    hides beyond-frontier characters) and Arena entities (which only offers experienced ones).
- **Suggestions never change records.**
  - Recommendations, plans and Assistant answers are read-only.
  - Changes happen only through explicit actions with previews: planner approve, assistant apply,
    arena apply to a board.
  - Each is idempotent and undoable.
- **Separation.**
  - Arena ratings never touch star ratings or manual rankings.
  - Shared (Together) progress never syncs to personal progress.
  - Calendar plans, releases and history are separate layers.
  - Suggestions stay separate from plans until approved.
- **Honest external data.**
  - Catalogue items are labelled live, cached, unavailable or sample.
  - Sample data appears only with `CATALOG_FIXTURES=1`.
  - Library-based intelligence works fully offline.

## Shared contracts
`src/lib/intel/contracts.ts` defines the types the areas exchange:
- `TitleCard`, `Evidence`, `DataState`;
- `Rec*`, `Plan*`, `Dna*`, `ArenaStanding`;
- `ServicesInsight`, `NotificationItem`, `Briefing`, `WrappedPeriod`.

Each area registers its actions in `src/lib/intel/actions/<area>.ts`. They are merged into the
single `ACTIONS` registry, so the same owner-only, same-origin and zod validation applies to all.

## Area documents
- Assistant: `ASSISTANT.md`
- Recommendations: `RECOMMENDATIONS.md`
- DNA: `DNA.md`
- Arena: `ARENA.md`
- Planner, services, Together, notifications: `LIFE.md`
- Home, Insights, Wrapped, calendar: `VISUAL.md`
- Analytics: `ANALYTICS.md`
