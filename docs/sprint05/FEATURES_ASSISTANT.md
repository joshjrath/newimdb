# Sprint 05 features: Assistant

## Assistant

Sprint 05 extends the one existing Assistant (`src/lib/intel/assistant`); there is no second assistant. Questions are still understood locally and deterministically (regex rules in `parse.ts`, handlers in `answers.ts` and the new `s5.ts`). Facts go in the answer text, cards and stats; judgement goes in the labelled interpretation; anything that would change data is only ever *offered* (`queue.add`, `plan.create`, `list.add`) and needs your confirmation of a preview.

New questions (examples also appear in the Assistant's help list):

| Question | Intent | Answer built from |
| --- | --- | --- |
| What am I likely to enjoy next? | `likely-enjoy` | `likelyNext` forecasts (range, confidence, reasons). Forecasts, never ratings. |
| How has my taste changed since 2023 / last year? | `taste-change` (extended) | Time Machine evolution and period comparison; says what isn't recorded |
| What should I revisit? | `revisit` | high-rated titles not touched for a long time, rewatch history, recorded opinion changes |
| Which franchise should I continue / explore next? | `franchise-next` | `franchisesToExplore` |
| Which characters do I consistently rate highly? | `character-consistency` | your character ratings by franchise, within your Spoiler Shield progress |
| Which titles did I rate lower / higher than the audience? | `vs-audience` | provenance-known audience scores, one provider at a time; fixture/mock excluded |
| Recommend something I can finish in my approved free time | `leisure-fit` | `activeLeisureWindows(now)` from the Ecosystem Bridge; no window → "I won't assume any" |
| Which franchises have upcoming releases? | `upcoming-franchise` | `release_event` for titles in your franchises |
| Suggest research opportunities for Specular HQ | `research-opportunities` | same data ranked by how much you like each franchise. **Proposal only**: nothing is sent to Specular HQ or any other app |
| What memories did I create this year? | `period-memories` | Time Machine memories, moments (spoiler moments untitled) and journal entries |
| What was I watching this time last year? | `on-this-day` | `thisTimeInPastYears` |
| Help me build a spoiler-safe tournament | `tournament-help` | finished rated titles (or characters within your progress). **Proposal only**: a link to `/arena/tournaments?new=1&entrants=…`; nothing is created until you confirm in Tournaments |
| Which unfinished games align with my current interests? | `unfinished-aligned` | genres you were active on in the last 12 months × your backlog, plus forecasts |

### Leisure windows and revoked permissions

`leisure-fit` calls `activeLeisureWindows(now)` (`src/lib/s5/bridge/leisure.ts`, owned by the Ecosystem Bridge). If the connection or its leisure scope is revoked, the function returns no windows and the Assistant immediately stops using free time: it answers "insufficient" and asks how long you have. It never guesses a window. Tested in `tests/s5-assistant.test.ts` by granting and then withdrawing a window.

### Rule order

"Help me build a tournament" is read as a tournament question: the `tournament-help` rule now comes before the generic `help` rule. All other new rules come straight after `help` and before the older rules, and use specific phrasings so existing questions keep their meaning (the existing assistant tests all pass unchanged).
