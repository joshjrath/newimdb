# Ecosystem Bridge — permission matrix (PROVISIONAL v0.1)

Every scope is **read-only** and **off by default**; the owner grants each one individually per connection.
A scope not in an app's column cannot be granted (enforced in `allowedScopes()` and `setScope()`).

## Entertainment OS → other apps (feeds this app serves)
| Scope | Resource | Ash HQ | Specular HQ | What is included | Never included |
|---|---|:-:|:-:|---|---|
| `entertainment.activity.read` | activity | ✅ | ❌ | title, kind, start/end, recorded minutes | notes, who you watched with, shared-space sessions not logged as yours |
| `entertainment.time.read` | time | ✅ | ❌ | recorded minutes per UTC day | estimated runtimes |
| `entertainment.completed.read` | completions | ✅ | ❌ | title, completion date (null if unknown) | ratings, review text |
| `entertainment.watchlist.read` | watchlist | ✅ | ❌ | only the queue/lists you select | shared-space queues |
| `entertainment.franchises.read` | franchises | ✅ favourites (rated ≥4★) | ✅ franchises linked to business-relevant notes | name, kind, title count | ratings, enjoyment |
| `entertainment.interests.read` | interests | ✅ | ❌ | top genres, relative weight | per-title data |
| `entertainment.memories.read` | memories | ✅ | ❌ | **only memories you approved** (`share_ash`): title, body, kind, date + precision, linked titles | places, people, unapproved memories |
| `entertainment.releases.read` | releases | ✅ | ✅ | title, event, date + precision, status | — |
| `entertainment.recommendations.read` | recommendations | ✅ | ❌ | title, kind, score | feedback history |
| `entertainment.stats.read` | stats | ✅ | ❌ | completed counts by kind, recorded minutes, title count | — |
| `entertainment.research.read` | research | ❌ | ✅ | wiki notes flagged business-relevant; release research suggestions with `assignment: null` | private wiki, reviews, enjoyment data |

## Other apps → Entertainment OS (stored as separate copies)
| Scope | Resource | From Ash HQ | From Specular HQ | Used for |
|---|---|:-:|:-:|---|
| `life.leisure_windows.read` | leisure_window | ✅ | ❌ | planner suggestions (read-only) |
| `life.interests.read` | interest | ✅ | ❌ | displayed as context |
| `life.goals.entertainment.read` | entertainment_goal | ✅ | ❌ | displayed; never creates goals |
| `life.vacations.read` | vacation | ✅ | ❌ | planner suggestions |
| `business.research_priorities.read` | research_priority | ❌ | ✅ | research suggestions (never assignments) |
| `business.availability.read` | availability | ❌ | ✅ | displayed as context |

Not accepted from anyone: People/relationships, finances, health, journal, communications (Ash HQ); employees, contractors,
payroll, confidential business data (Specular HQ). Unknown resources and extra fields are rejected.

## Cross-app isolation
Specular HQ can never be granted any Ash-derived or personal scope, and Entertainment OS never forwards data it received
from Ash HQ to Specular HQ (copies are not part of any feed; loop/relay prevention via `origin_app` + `lineage`).
