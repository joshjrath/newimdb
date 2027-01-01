# Sprint 04 — bridge area (external imports + Ecosystem Bridge)

**Protocol status: PROVISIONAL v0.1** (no shared spec from Ash HQ / Specular HQ yet).

What exists
- Imports for 8 sources with preview → apply → rollback: see [EXTERNAL_INTEGRATIONS.md](EXTERNAL_INTEGRATIONS.md).
- Ecosystem Bridge: [ECOSYSTEM_BRIDGE_SPEC.md](ECOSYSTEM_BRIDGE_SPEC.md), [API_CONTRACTS.md](API_CONTRACTS.md),
  [PERMISSION_MATRIX.md](PERMISSION_MATRIX.md), [INTEGRATION_ARCHITECTURE.md](INTEGRATION_ARCHITECTURE.md),
  [BRIDGE_SECURITY_REVIEW.md](BRIDGE_SECURITY_REVIEW.md), [BRIDGE_OWNER_SETUP.md](BRIDGE_OWNER_SETUP.md),
  [COORDINATION_REQUIREMENTS.md](COORDINATION_REQUIREMENTS.md).
- Screens: `/studio/imports`, `/studio/connections` (status dashboard, scope switches, sync history, suggestions,
  synthetic test), `AppSwitcher` component, deep links `/studio/connections/open?id=eos:…`.

Implementation status
| Part | Status |
|---|---|
| Imports (8 sources) | Implemented, tested with fictional fixtures; Steam live implemented but untested against the real API (no key here) |
| Bridge feeds / events / disconnect | Implemented against synthetic counterparts; **no real Ash HQ or Specular HQ has connected** |
| Outbound webhooks | Implemented; off unless `BRIDGE_SECRET_KEY` + base URL + counterpart token |
| Cross-platform notifications, permission-aware search across apps, AI on approved data, automation triggers | Not implemented (proposed for v0.2, coordination item 18) |

Tests: `tests/s4-imports.test.ts` (10), `tests/s4-bridge.test.ts` (23).
