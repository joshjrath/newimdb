# Sprint 04 area worker brief (applies to every area)

1. Read `docs/sprint04/OWNERSHIP.md` first. Edit only your area's files. Base: tag `sprint04-scaffold`.
2. Setup in your worktree: `ln -s /home/user/newimdb/node_modules node_modules` if missing.
3. Data safety: work only on scratch data dirs under `/tmp/claude-0/s/098507740785/scratchpad/s04/<area>/`. Fictional data only.
   Never touch production, never push, never deploy, never create tags. Stop only processes you started (by PID; also kill the
   `next-server` child — check `pgrep -f next-server` + `/proc/<pid>/environ` DATA_DIR).
4. CPU is shared by 7 workers on 4 cores: run `npx tsc --noEmit` and your own test files (`npx vitest run tests/s4-<area>*`) while
   iterating; run the full `npx vitest run` once at the end. No `next build` except at most once at the very end with
   `NEXT_DIST_DIR=.next-<area>`; dev server only briefly on your assigned port with `DATA_DIR=<scratch> OWNER_PASSWORD=sprint01-local-pass BACKGROUND_JOBS=off`.
   `next dev` rewrites tsconfig.json — restore with `git checkout tsconfig.json` before committing.
5. Quality bar: real, connected features (no disconnected stubs), reuse existing repo/components, owner-only & same-origin via
   `POST /api/eco`, zod `.strict()`, server-side spoiler omission via `src/lib/spoiler/guard.ts`, honest empty/unconfigured states,
   mobile-first (44px touch targets, works at 375px wide and on wide iPad), accessible (labels, keyboard, list alternatives to graphs/drag).
   Pagination for large sets (never ship thousands of rows to the browser). Keep the existing Specular look (see system.css tokens).
6. Tests: add focused unit tests covering data preservation (personal values never overwritten), spoiler omission where relevant,
   and your workflows. Keep all existing 516 tests passing.
7. Write `docs/sprint04/<AREA>.md` (what exists, how it works, limitations, what is fixture/mock).
8. Commit in your worktree branch with clear messages and the trailer:
   `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` / `Claude-Session: https://claude.ai/code/session_013ZQ6Nvh3JcF8LuVDHbsgAE`.
   No model identifiers, no secrets, no personal email.
9. Handback (final message, concise): branch name + final commit, files/routes/actions added, tests added and results,
   "integration requests" (links in shared files, nav, Shell, palette), "schema requests", known limitations.
