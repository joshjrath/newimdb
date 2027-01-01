# Ecosystem Bridge: status

| Item | State |
|---|---|
| Protocol (`ECOSYSTEM_BRIDGE_SPEC.md`, `API_CONTRACTS.md`) | **Provisional.** No shared spec existed for Ash HQ or Specular HQ, so this is a proposal. The other apps must confirm it before anything is final. |
| Apps kept separate | **Final.** There is no shared database, no shared sign-in and no merged code. Everything goes through versioned HTTP (`/api/bridge/v1`). |
| Least privilege and revocation (`PERMISSION_MATRIX.md`) | Built and tested. Scopes are set per direction, and revoking a scope or disconnecting takes effect immediately. |
| Ash HQ memories | Built and tested (unit + e2e). Only memories you approve are exported, with minimal fields. Withdrawing approval sends a delete. |
| Specular HQ research suggestions | Built and tested (unit + e2e). It sends suggestions only: no assignment and no writes to the other app. Personal scopes can't be granted to Specular HQ. |
| Loop prevention | Built and tested. Events carry lineage, and events that originated in the receiving app are not echoed back. |
| Counterparts | **Mock.** A built-in synthetic counterpart, labelled "mock" in the UI, runs the real handlers. No real Ash HQ or Specular HQ was contacted. |
| Live connection | **Not configured.** Outbound calls need `BRIDGE_SECRET_KEY` and the other app's base URL and token, set by you after deployment approval. See `BRIDGE_OWNER_SETUP.md`. |
| App switcher | Built. It shows only apps you connected, and never shows tokens. |

## Evidence
- Contract and integration tests: `verification/bridge-contract-tests.txt` (39 passing).
- End-to-end workflows 3 and 4: `verification/e2e-results.txt`.
- Security review: `BRIDGE_SECURITY_REVIEW.md`.
- Connection screens (fictional, mock counterparts), in the review ZIP: `screenshots/*/connections.png` and
  `screenshots/*/imports_dry_run.png`.
- What the other teams need to agree: `COORDINATION_REQUIREMENTS.md`.
