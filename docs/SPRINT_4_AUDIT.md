# Entertainment OS 4.0: functional audit

Code-level findings only (no personal data). Checked with:
- `scripts/ux/crawl-routes.mjs`: every route returns its page (81 routes, 0 failing).
- `scripts/ux/console-sweep.mjs`: every page in a real browser, with no console errors or failed requests.
- `scripts/ux/overlap-sweep.mjs`: badges or buttons covering content, clipped text and sideways overflow, in every
  library layout at 1280, 820 and 390 px. Clean after the fixes below.
- A read-only review of the source for placeholders, fake statuses, dead controls, duplicates and incorrect logic.

No user-facing "coming soon", TODO, `href="#"` or empty handlers were found. Every internal link resolves.
Fixtures are labelled as such.

## Fixed and deployed during the audit
| Finding | Class | Fix |
|---|---|---|
| The quick-actions button covered the New/Soon badge, long titles and (in list view) progress bars | Visually inconsistent | The badge moved onto the poster; titles wrap clear of the button; list rows reserve its space |
| Deleting a title was permanent: nothing went to Recently deleted | Incorrect | An exact snapshot is kept for 14 days; restoring gives identical ids and timestamps; Studio offers Undo |
| `Permissions-Policy: microphone=()` blocked the microphone for the site itself | Incorrect | `microphone=(self)` |
| Home "Continue" and "Up next" showed titles of episodes the spoiler shield hides | Incorrect (spoiler leak) | Same rule as the episode browser |
| The home-screen "Quick capture" shortcut (`/?capture=1`) just opened Home | Dead control | It opens Quick Capture |
| Voice retried silently when the speech service kept failing | Incorrect | Explained after 3 failures; recording continues |
| Home recommendations suggested seasons you'd already watched | Incorrect recommendation display | Home uses Discover's season matching |
| Saved-filter chips stretched full width; Home backdrop left a hard line under the top bar | Visually inconsistent | Fixed |
| Clicking a page waited for the server with no feedback | Performance | A loading frame appears at once; recommendations are cached until the data changes |

## Open, in priority order
### Progress and status correctness
1. **Progress denominators count specials, OVAs and films, but automatic status doesn't.** A completed show can show
   88%. Affected: `progressFor` and `PERCENT_SQL` in `repo/media.ts`, `Heatmap.tsx`, and `stats.timeLeft`.
   One rule is needed: the main run (seasons and cours) for progress and status. Extras are shown separately.
2. **"Caught up on an airing show" is stored as Completed,** and a "Completed" history event is logged every week
   (`repo/autoStatus.ts`). Caught up and finished need separate states; past history stays as recorded.
3. **"Time left" includes completed shows' unwatched extras** (`repo/stats.ts`).
4. **Arc and saga progress counts skipped episodes as watched** (`s4/anime/structure.ts:90`).

### Duplicated experiences (consolidate, keeping all records)
5. **Four watchlists:**
   - the "Plan" status;
   - Calendar "My watchlist" (`anticipation`);
   - Queue lanes (`queue_item`);
   - Together spaces (`space_item`).

   Adding a title in one place doesn't show in the others.
6. **Separate browsers for the same library:** `/games` vs `/watch/games`, `/reading` vs `/watch/books|manga|comics`, and
   `/anime` vs `/watch/anime`. Their statuses, sorts and filters differ.
7. **Two import pages** (`/studio/import`, `/studio/imports`; Letterboxd is in both), and backup/restore appears
   both there and in Studio → Backups.
8. **Three recommendation engines on `/recommended`, and two "Anime catalogue" browsers.**
9. **Three ranking models on `/rankings`,** plus character leaderboards on `/characters`.
10. **Search:** the command palette searches titles only; `/search` has the full index (characters, reviews, notes, lists).
11. **Two arc systems** (the legacy `arc` table and story parts).

### Honest status
12. **Bridge "Live" and "Connected" badges** show for paused or expired connections, or ones whose every event failed
    (`s4/bridge/status.ts`, `AppSwitcher.tsx`).
13. **Steam shows "Live available"** when only its keys are configured, without checking them.

### Tidy-up
14. **Unused components:**
    - `CharactersBoard.tsx`
    - `RailSearch.tsx`
    - `AutoSubmit.tsx`
    - `ShareCardButton.tsx` (the devices page promises a share sheet it doesn't provide)
15. **Naming:** "Specular Watch" vs "Entertainment OS". `/watch` redirects to movies while the nav uses `/watch/all`.

## Performance baseline (copy of real data, server render time)
| Page | Before | After |
|---|---|---|
| Home | 440 ms (every visit) | ~80 ms (cached); ~600 ms first visit after a change |
| Rankings | 25 ms | 25 ms |
| Library pages | 30–55 ms | unchanged |
| Click to visible response | waited for the page | 50–60 ms (loading frame) |
