# Owner setup guide — Sprint 05

This covers what to set up after the Sprint 05 update: hosting variables, passkeys, your profile
and sharing, the journal, spoiler settings, Library health and offline devices. The Ecosystem
Bridge comes last. **None of this is done for you, and nothing here requires the bridge.**

## Hosting variables
| Variable | Needed? | What it does |
|---|---|---|
| `OWNER_PASSWORD` or `OWNER_PASSWORD_HASH` | Required (unchanged) | Password sign-in. It always works, even if every passkey is lost. |
| `DATA_DIR` | Unchanged | Database, uploads and backups (the Railway volume). |
| `PORT` | Railway sets it | The public profile's robots check calls the app on `127.0.0.1:$PORT`. |
| `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGIN` | Recommended | The production host name and `https://` origin. Passkeys are then tied to that host and never to a request header. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional | Web Push. Without them, reminders stay in the app. |
| `BRIDGE_SECRET_KEY` | Only for outbound bridge notices | Encrypts outbound bridge tokens. Leave it unset until you enable a live connection. |
| `BACKGROUND_JOBS=off`, `DATA_FREEZE=on` | Only during a migration window | Used by the isolated rehearsal and after a deployment. **Not a write lock**: your own edits still save. For a backup or migration window, stop the app (Railway start command `sleep infinity`, see `DEPLOYMENT_CHECKLIST.md` §A). Production (`b867977`) has no `BACKGROUND_JOBS` switch. |

## Passkeys (optional)
*Studio → Devices*. Add a passkey (this asks for your password), name it, and revoke it at any
time (also asks for your password). You can add several. Password sign-in is never removed. On
iPhone, Safari's passkey sheet is untested here; please try it once with the checklist in
`IOS_COMPATIBILITY_REPORT.md`.

## Offline devices
- On a phone, *Quick Capture* works offline. Changes are saved on the device and sent when you're
  back online.
- The chip in the header shows what is still only on the device.
- *Studio → Devices* shows each change as applied, rejected (with the reason) or conflicted (with
  a choice). Nothing is discarded without your confirmation.
- Signing out with unsynced changes warns you and offers an export first.

## Profile and sharing
- *Profile* (`/profile`) is **private** by default.
- Choose exactly which items, ratings, rankings and images appear; the preview shows exactly what
  a visitor would see.
- **Unlisted link:** create it, copy it (it's shown once) and revoke it at any time. Revoking takes
  effect immediately, images included.
- **Public mode** adds `/u`. It stays `noindex` unless you turn on "allow search engines".
- Journal entries, private notes and attachments are never shared.

## Journal
- *Journal* (`/journal`) is private.
- Link entries to titles, characters, moments and franchises. Dates can be exact, a month, a year
  or unknown; nothing is back-dated for you.
- Every edit keeps a revision.
- To show an excerpt in Ash HQ, you approve that specific excerpt on the entry page. You can
  withdraw it, and it's only sent if the bridge is connected and permitted.

## Spoiler settings
*Studio → Settings → Spoilers*:
- **Show characters I've rated:** on by default.
- **Let progress carry across adaptations:** off by default; it only applies to exact mappings.
- **I finished this:** offered on completed titles whose episode marks have gaps. It treats every
  episode as seen for spoiler purposes only. It never marks episodes watched or adds dates.

## Library health
*Studio → Library health* (`/studio/health`) runs 9 checks (orphans, missing artwork, duplicates
and others).
- It **never deletes anything**.
- You can dismiss a finding, or reattach an orphaned record to the right title (with undo).
- The first visit after the update is a good time to review what the Sprint 04 JSON backup bug may
  have left.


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
