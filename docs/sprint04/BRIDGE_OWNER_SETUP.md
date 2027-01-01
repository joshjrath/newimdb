# Connecting Ash HQ and Specular HQ — owner setup (PROVISIONAL)

> The protocol is provisional until Ash HQ (Sprint 10) and Specular HQ implement the same version. Until then, use
> **Run synthetic test** to see how it behaves with a mock counterpart and fictional data.

1. **Optional settings** (Railway variables; never commit them):
   - `BRIDGE_SECRET_KEY` — 32+ random characters. Only needed if Entertainment OS should *push* notices to the other app.
     Without it, the other app can still *pull* what you allow. Keep it out of backups.
   - `STEAM_API_KEY` and `STEAM_ID` — only for the live Steam import. Otherwise upload the JSON.
2. Go to **Studio → Connected apps** → choose Ash HQ or Specular HQ → optionally enter its HTTPS address → **Create connection**.
3. Copy the token (shown once) into the other app's connection settings. It expires after 90 days; use **New token** to rotate.
4. Switch on only the permissions you want, per connection. Nothing is shared by default.
   - Watchlists: choose which lists (or your Up next queue) are visible.
   - Memories: only memories you mark *Share with Ash HQ* are ever visible.
5. If the other app gives you a token for outbound notices, paste it into *Token issued by …* (stored encrypted).
6. Watch **Sync history** for every pull and event, including skipped loops and conflicts.
7. **Pause** to stop access temporarily; **Disconnect** to revoke. On disconnect you choose to keep or remove the copies
   received from that app. Your own records are never changed.

Troubleshooting: 401 `expired` → rotate the token; 403 `scope` → switch the permission on; 409 `replay` → the other app
reused a nonce; events `conflict` → the other app sent an older version than the one held.
