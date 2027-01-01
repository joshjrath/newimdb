# Coordination requirements (decisions outstanding with Ash HQ and Specular HQ)

Entertainment OS implements its side; these decisions must be agreed with the other apps before any live connection.
Nothing below was sent to, or tested against, a real app.

## For Ash HQ (Sprint 10)
1. **Accept the acknowledgement contract**: respond to every pushed event with `{eventId, payloadHash, outcome}`;
   `payloadHash` = SHA-256 hex of the exact request body. Confirm outcomes `accepted | rejected | conflict | already_applied`.
2. **Feed consumption**: use `mode=snapshot` then `mode=changes&since=<checkpoint>`; never store `next_cursor`;
   acknowledge checkpoints via signed `POST /feeds/<r>/ack`; on 410 restart from the last checkpoint.
3. **Deduplicate by `(id, version)`** and apply tombstones (un-approved memories and journal excerpts, unshared lists).
4. **Leisure windows**: send `tz` (IANA), prefer one-off `date` windows with `valid_until`; weekly windows are treated as
   stale after 14 days without a refresh. Confirm how time constraints should combine when several apply.
5. **Shared interests**: confirm only interest names and at most 10 first names are sent — no contact details.
6. **Journal excerpts**: confirm Ash HQ displays the excerpt as-is, never asks for the full entry, and deletes its copy
   on tombstone.
7. **Lineage**: Ash HQ must never forward Entertainment OS data to Specular HQ, and must append itself to `lineage`
   if it ever re-emits anything.
8. **Remote copies after revocation**: agree that on 403 for a feed Ash HQ drops (or marks) its mirror of that resource.
9. Agree header names, clock-skew window (±5 min), rate limits (120/min) and body caps.

## For Specular HQ
1. The same acknowledgement, feed, checkpoint and dedup rules as above.
2. **Suggestions only**: approved research arrives with `assignment`, `deadline`, `schedule` = `null` and
   `action: "none"`. Specular HQ must not turn it into assignments, deadlines, publishing or staff notifications
   without a human decision inside Specular HQ.
3. **Work items**: research requests and content context are shown in Entertainment OS separately; confirm field sizes
   and priority values (`low | medium | high`).
4. **No business-confidential, employee, contractor or payroll data** in any payload.
5. Confirm Specular HQ never receives anything from Ash HQ via Entertainment OS (enforced here; please enforce there).

## Shared open questions
- Whether to move to protocol `0.2` with the Sprint 05 features mandatory (currently feature flags on `0.1`).
- Whether a counterpart may pull more often than hourly; background delivery from Entertainment OS stays off by default.
- Retention expectations on the other side when the owner chooses *delete* here (cannot be enforced remotely).
