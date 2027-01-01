# Sprint 03 completion report

## Status

| Item | Status |
|------|--------|
| Development | **Complete** |
| Deployment | **Not authorised; not done** |
| Production migration | **Not authorised; not done** |
| Production data verification | **Not done.** This session has no Railway access. It must happen first (see `DEPLOYMENT_CHECKLIST.md`). |

- **Branch:** `claude/new-session-hzjnbk`. All work is local and unpushed.
- **Tags:** `sprint03-complete` (local); revert points `sprint02-complete`, `sprint03-start` and
  `pre-postcss-override`.
- **Remote:** the deployment branch is still at `b867977`, the commit production runs.

**I do not claim your production data has been verified.** Every migration, backup and restore
result here comes from fictional databases.

## Verification

| Check | Result |
|-------|--------|
| TypeScript (`tsc --noEmit`) | clean |
| Unit/integration tests (`vitest`) | **516 / 516**, 65 files (Sprint 02 baseline: 286) |
| End-to-end browser tests (production build) | **47 / 47**, 6 suites (baseline: 25) |
| `npm audit` | 0 vulnerabilities |
| Production build (`next build`) | clean |
| Migration v24 → v29, direct | personal records identical |
| Migration v24 → v25 → v27 → v29, using each sprint's tagged code | personal records identical |
| Migration v27 demo → v29 | personal records identical |
| Full backup → isolated restore → verify | all checks PASS; 81 tables byte-identical; 56 uploads present |
| Rollback from the pre-migration copy | identical to the original |
| Fictional baseline checksum | unchanged |
| Large-library performance (6,000 titles) | typical pages 5–110 ms (see `SECURITY_AND_PERFORMANCE.md`) |
| Screenshots | 87 (desktop / tablet / mobile), 0 page errors |

The logs are in `verification/`.

## What was built
See `FEATURES.md` for the section-by-section inventory and `ARCHITECTURE.md` for the design.

Summary:
- **Remediation:** exact undo for every deletion, one shared analytics foundation, verified
  pre-migration backups, the security fix, spoiler detection, layout and terminology fixes.
- **Assistant:** the native, local Assistant; works with no API key.
- **Taste:** Entertainment DNA, ten-mode explainable recommendations with feedback, and a
  Bradley–Terry Ranking Arena.
- **Planning and money:** an honest planner, services spend and usage intelligence.
- **Shared and proactive:** Together intelligence, and opt-in notifications and briefings.
- **Presentation:** Wrapped, the Home command centre, interactive Insights charts, and a calendar
  week grid with time slots.

## How it was built
- Scaffolding and shared contracts were built first.
- Four area implementations (Assistant, Taste, Life, Visual) were then developed in isolated
  worktrees.
- They were merged and integrated. Problems found and fixed during integration:
  - The Assistant's "decide" answer double-counted genre taste. The recommender score is now a
    rescaled tie-breaker.
  - The DNA enjoyment index was shown without units.
  - The Assistant's subscription answer used a looser usage rule than Services. It now uses the
    Services module.
  - An action named `assistant.cancel` conflicted with the no-cancel guarantee, so it was renamed
    `assistant.decline`.
  - Links pointed at a non-existent `/library` route.
  - The Home header was squeezed by the new Ask box.
  - The Insights screen-time headline didn't show its estimated/logged split.
  - Calendar suggestions offered past days.
  - The page-view catalogue refresh ignored `BACKGROUND_JOBS=off`. This was older behaviour.

## Limitations
- **Assistant:**
  - Its question parser is English and pattern-based. Unfamiliar phrasing gets an honest "can't
    answer" with suggestions.
  - There is no page listing past proposals; undo is offered in the toast.
  - If you enable the optional external model, set `ASSISTANT_LLM_MODEL` as well.
- **Planner:**
  - It does not yet avoid days already full of plans.
  - Single-day modes plan for today only.
- **Notifications:** with `DATA_FREEZE` on (the default), the background job writes nothing; use
  "Check now" in the inbox.
- **Recommendations:**
  - Watch Together considers the person you share the most titles with.
  - The services mode uses your recorded access, not provider availability.
  - On libraries without genres, reasons fall back to the format and say "low confidence".
- **Catalogue integrations:**
  - TMDB, AniList and the others could not be verified live from this sandbox; the network policy
    and the absence of keys prevent it.
  - Their unavailable and unconfigured states are shown honestly.
- **Insights charts:** when some kinds are missing, two non-adjacent palette colours can end up
  side by side in stacked bars. Gaps, legend, tooltip and table keep them distinguishable.
- **Screenshots:**
  - The sandbox date is 1 January 2027, so "this year" views are nearly empty.
  - Wrapped and the calendar are shown for 2026.
  - Full-page phone captures show the fixed bottom bar mid-page; that's a capture artefact.

## Deployment
Nothing is pushed. `DEPLOYMENT_CHECKLIST.md` lists, in order:
1. confirm the production commit, schema, `DATA_FREEZE` and `BACKGROUND_JOBS=off`;
2. take a fresh full backup off the volume, using `npm run backup:full`, which `b867977` already
   has;
3. verify it and restore it in isolation;
4. rehearse both migration paths on copies of the **real** database, with exact fingerprint
   comparisons;
5. rehearse a rollback;
6. present the results;
7. only then, with your explicit approval, push.
