# Permission matrix (Sprint 05, provisional)

Every arrow needs a scope the owner grants per connection in *Studio → Connected apps*. A scope outside an app's row
cannot be granted at all (`allowedScopes(app)` in `src/lib/s4/bridge/protocol.ts`). All scopes start **off**.

## What other apps may read from Entertainment OS (export)
| Scope | Resource | Ash HQ | Specular HQ | What leaves |
|---|---|:-:|:-:|---|
| `entertainment.activity.read` | activity | ✓ | — | watch/play/read events (title, date, kind) |
| `entertainment.time.read` | time | ✓ | — | recorded minutes per UTC day (never estimates) |
| `entertainment.completed.read` | completions | ✓ | — | completed titles, completion date, rating if set |
| `entertainment.watchlist.read` | watchlist | ✓ | — | **only** lists selected for that connection |
| `entertainment.franchises.read` | franchises | ✓ | ✓ | Ash: franchises rated ≥4★ · Specular: research-linked franchises only, no enjoyment data |
| `entertainment.interests.read` | interests | ✓ | — | top genres |
| `entertainment.memories.read` | memories | ✓ | — | memories approved for Ash HQ (no places, no people) |
| `entertainment.releases.read` | releases | ✓ | ✓ | upcoming releases with date precision |
| `entertainment.recommendations.read` | recommendations | ✓ | — | recommendation titles and reasons |
| `entertainment.stats.read` | stats | ✓ | — | summary counts |
| `entertainment.research.read` | research | — | ✓ | flagged/approved research + suggestions; never assignments |
| `entertainment.goals.read` | goals | ✓ | — | active goals/challenges: title, target, progress |
| `entertainment.journal_excerpts.read` | journal_excerpt | ✓ | — | excerpt text the owner approved, entry date, linked titles — never the entry |

## What Entertainment OS accepts (import; stored as separate copies)
| Scope | Resource | From | Used for |
|---|---|---|---|
| `life.leisure_windows.read` | leisure_window | Ash HQ | planner hint (short window → episode, long → film) |
| `life.interests.read` | interest | Ash HQ | recommendations context |
| `life.goals.entertainment.read` | entertainment_goal | Ash HQ | shown in Connected apps |
| `life.vacations.read` | vacation | Ash HQ | vacation planning context |
| `life.shared_interests.read` | shared_interest | Ash HQ | names of interests + up to 10 first names, nothing else |
| `life.time_constraints.read` | time_constraint | Ash HQ | clamps leisure windows |
| `business.research_priorities.read` | research_priority | Specular HQ | work items + research suggestions |
| `business.availability.read` | availability | Specular HQ | shown only |
| `business.research_requests.read` | research_request | Specular HQ | work items |
| `business.content_context.read` | content_context | Specular HQ | work items |

Never accepted from anyone: People/relationships, Health, Wealth/financial, Journal, communications, employee or payroll data.

## Relay matrix (no implicit relay)
| Data originally from | May be sent to Ash HQ | May be sent to Specular HQ |
|---|:-:|:-:|
| Entertainment OS only | ✓ (with scope) | ✓ (with scope) |
| Ash HQ (any part) | — (loop prevention) | **never** |
| Specular HQ (any part) | **never** | ✓ only back to Specular HQ, e.g. approved research derived from its own request |

Enforced by `relayAllowed(target, lineage, derivedFrom)` (`src/lib/s5/bridge/permissions.ts`) at queue time and again
inside the delivery claim transaction; feeds for Specular HQ never read `bridge_record` rows from Ash HQ.
Tested in `tests/s5-bridge.test.ts` → "No implicit relay".

## Revocation effects
| Action | Queued events | Received copies | Feeds |
|---|---|---|---|
| Revoke one export scope | waiting events of that scope → `cancelled` | — | that resource → 403 |
| Revoke one import scope | — | copies of that scope withdrawn now (kept/hidden/deleted per retention) | — |
| Pause | waiting → `suspended`; resumed → `pending` or `cancelled` if scope gone | not used while paused | 401/403 |
| Disconnect | all waiting → `cancelled` | all withdrawn (kept/hidden/deleted) | 401; checkpoints deleted |
