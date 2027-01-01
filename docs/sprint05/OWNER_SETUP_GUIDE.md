# Owner setup guide — Sprint 05

## Ecosystem Bridge

**Nothing connects on its own.** Connected apps stay off until you create a connection, grant permissions and — for
outbound notices — set an approved address, an outbound token and `BRIDGE_SECRET_KEY`. Do not enable a live connection
until you have reviewed the Sprint 05 package and approved it separately.

### Where
*Studio → Connected apps* (`/studio/connections`). The app switcher in the header shows each app as **Not connected**,
**Set up · never synced** or **Connected** (and *Paused* / *No address*), and links out only to an approved HTTPS
address. Connection cards label themselves **Mock** (synthetic test counterpart), **Live** or **Disconnected**.

### Connect (when you decide to)
1. *Connect an app* → choose Ash HQ or Specular HQ. Copy the token shown once into the other app.
2. **Permissions** tab: switch on only what you want to share or accept. Every change takes effect immediately.
3. Optional outbound notices: **Settings** tab → address (HTTPS only; this becomes the single approved host),
   the other app's token, and set `BRIDGE_SECRET_KEY` (32+ random characters) in the server environment.
   Then *Send pending notices now* — nothing is ever sent in the background.

### Revoke, pause, disconnect
- **Revoke one permission**: switch it off. Anything waiting for it is cancelled (never sent) and shows as
  *cancelled* in **Sync history**. Copies received under an import permission stop being used at once.
- **Pause**: waiting notices are *suspended*; resuming releases them (or cancels those you revoked meanwhile).
- **Disconnect**: ends the connection for good. Choose what happens to received copies: **keep** (history only,
  never used), **hide**, or **delete**. Your own records are never touched.
- What the other app already received stays there until it deletes it; Entertainment OS cannot reach into it.

### Received copies
**Received copies** tab shows each copy as *active* (used for suggestions) or *retained* (historical, not used).
Change **retention** at any time; choosing *delete* removes withdrawn copies immediately.

### Re-authorise
If a connection shows "host not approved" (made before Sprint 05) or keeps failing, *Re-authorise* re-approves the
saved address and makes failed notices due again.

### Ash HQ free time in the planner
With *Leisure availability* on, the planner (Up next → *Suggest a plan*) may show a small card: a short window suggests
an episode, a long one a film. It is a suggestion only; nothing is added to any calendar. Switch the permission off and
the card disappears on the next plan.

### Research for Specular HQ
*Research for Specular HQ* lists possibilities from your franchises and releases. *Approve* shares one as a
suggestion (never an assignment, deadline or schedule); *Withdraw* sends a removal. Specular HQ work items appear in
their own section and never mix with your library.

### Testing safely
*Run synthetic test* uses a clearly labelled **mock** counterpart with fictional data. Imports let you mark a file as
your own export, a test fixture or mock data; the label follows the data everywhere.
