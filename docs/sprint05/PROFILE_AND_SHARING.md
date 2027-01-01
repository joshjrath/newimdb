# Entertainment Profile and sharing (Sprint 05)

Routes:

| Route | Who | What |
|---|---|---|
| `/profile` | owner | editor beside an exact "what a visitor sees" preview |
| `/profile/img/{avatar,banner,poster}` | owner | images for the preview (same projection) |
| `/u` | anyone, **only when visibility = public** | public profile |
| `/u/img/{avatar,banner,poster}` | same | its images |
| `/u/robots` | anyone | `{ index: boolean }` — used by the middleware only |
| `/p/<43-char token>` | anyone with a live link, while visibility is unlisted or public | unlisted profile |
| `/p/<token>/img/{avatar,banner,poster}` | same | its images |

Code: `src/lib/s5/profile/{profile,projection,candidates,images}.ts`, `src/components/s5/profile/`,
`src/app/{profile,u,p}/…`, actions `profile.*` in `src/lib/intel/actions/s5-journal.ts`.

## Editor

Display name, bio, avatar and banner (existing `/api/uploads`; only `/api/uploads/<uuid>.<ext>` URLs accepted),
accent from a curated palette (8 colours, each ≥ 7:1 contrast on the near-black background — tested), and
sections: favourite titles, featured franchises, favourite characters, favourite genres, featured rankings,
achievements (completed challenges/goals), collections (lists), selected reviews, awards, stats, Taste DNA summary,
and "Recently finished" (the only section with dates; **off by default**). Order with ↑/↓ buttons and show/hide
with a switch (touch friendly, no drag). Hand-picked sections use a checklist of candidates (max 24 each), picked
first; characters a visitor couldn't see and ranking boards of kinds that can reveal plot are disabled.

## Sharing model

- `private` (default, and the state of an untouched profile — the row is only created on first save): nobody but
  the owner; every unlisted link is dormant.
- `unlisted`: reachable only through `/p/<token>` links. Multiple labelled links; each revocable immediately.
- `public`: also at `/u`. Switching to unlisted/public needs explicit confirmation (`needs_confirmation`);
  switching to private never does.
- `allow_index` (default 0): `/u` sends `X-Robots-Tag: noindex, nofollow` and `<meta name="robots" content="noindex…">`
  unless you allow indexing. `/p/…` is always noindex.
- Caching: all these responses are `Cache-Control: private, no-store` (the app-wide header, plus explicitly on image
  responses), so revocation and visibility changes take effect on the next request.

### Tokens

`crypto.randomBytes(32)` → base64url (43 chars). Only `sha256(token)` is stored (`profile_link.token_hash`). The token
is returned once by `profile.link.create` and never listed again (`profile.get` / `profile.links` return id, label,
created, revoked, last viewed). Revoked → page 404, images 410. Unknown token or private profile → 404. Tokens of the
wrong shape are not public paths at all (sign-in redirect).

## Privacy by projection

`buildProjection(base)` / `publicProfileProjection(base)` (`projection.ts`) is the only way profile data reaches a
visitor. It copies explicitly permitted fields, one by one, into new plain objects:

- profile: display name, bio, accent hex, avatar/banner **as opaque image routes** (`<base>/img/avatar?v=<hash>`)
- titles: title, year, kind label, image route
- franchises: name, kind, image · characters: name, the title of a *revealed* appearance, image
- genres: name · rankings: board name + top 10 labels/images (title, franchise, character boards only)
- achievements: goal title + completion month · collections: name, description, count, up to 4 poster routes
  (`list.note` never)
- reviews: **only reviews you selected**; title, year, kind, rating, text (omitted when the review is marked as a
  spoiler)
- awards: ceremony name/year + winners (titles, franchises, visible characters only)
- stats: completed/rated counts and per-kind counts · Taste DNA: short summary and top genre/theme/kind/period labels
  (no evidence, ratings or characters)
- recently finished (opt-in): title, kind, year, image, month + year

Never included: database ids or uids, internal URLs (`/api/...`), journal entries, memories, wiki, notes, moments,
watch dates/history (unless "Recently finished" is on), services/subscriptions, prices/spending, people and
Together/shared spaces, security/auth config, integration/bridge data, attachments, private (unselected) reviews,
hidden characters.

**Spoiler rule for visitors:** characters are filtered with `characterVisibility(ids, db, shield = true)` — the
Spoiler Shield rule forced on regardless of your own setting and without the "you already know them" exemption. A
character is shown only if they belong to no title or at least one appearance is revealed by your progress.

**Images:** `/api/uploads` stays owner-only. Profile images are served by dedicated routes that rebuild the
projection and serve an image only if it is the current avatar/banner or an image key (sha256 prefix of the source)
present in the projection right now; uploads are read from disk, external artwork through the allowlisted poster
cache. A journal attachment, or the poster of a title not on the profile, never resolves.

**Preview = visitor view:** `/profile` renders `PublicProfileView` with the same projection (base `/profile`).
Public pages don't use the owner `Shell`, don't call `/api/eco`, and contain no links into the app.

## Middleware changes (`src/middleware.ts`)

Added `isPublicProfilePath()` — an exact regex:
`^/(u(/robots|/img/(avatar|banner|poster))?|p/[A-Za-z0-9_-]{43}(/img/(avatar|banner|poster))?)$`.
Matching paths skip the sign-in redirect; everything else is unchanged (`/universe`, `/u/anything`, `/p`,
`/p/<token>/extra`, `/profile`, `/journal`, every `/api/*` remain owner-only — asserted in e2e). For exactly `/u` the
middleware fetches `/u/robots` from this server over loopback (`127.0.0.1:$PORT`, never the request Host; 1.5 s timeout, fail-closed) and sets `X-Robots-Tag` to `noindex, nofollow` or `all`.
Access itself is decided server-side by each page/route (visibility, link state), as everywhere else in the app.

## Unauthenticated test results (executed, `e2e/s5-profile.test.mjs`, Chromium, production build)

```
ok 1 - E0. seed fictional library with private records that must never leak
ok 2 - E1. owner builds a profile and shares selectively through an unlisted link
ok 3 - E2. an unauthenticated browser sees only what was shared
ok 4 - E3. direct URLs and id guessing are refused to anonymous visitors
ok 5 - E4. revoking the link removes the page and its images immediately
ok 6 - E5. public mode: /u appears, noindex unless allowed, and disappears when private
ok 7 - E6. owner profile editor and preview render; preview shows the same projection
ok 8 - C. from a title page, write a journal entry linked to a character and a moment
ok 9 - C2. journal excerpt approval from the entry page
# pass 9  # fail 0
```

What E2–E5 check as a visitor with **no cookies**:
- `/p/<token>`: 200, `X-Robots-Tag` noindex, `Cache-Control` no-store, meta robots noindex; shows the display name,
  the selected title, the selected review and the visible character; page HTML contains none of the seeded private
  markers (private review text, journal text, character note, list note, memory, hidden character name, journal
  attachment URL, raw avatar upload name, any `/api/uploads` or `/api/eco` reference); no links to `/journal`,
  `/watch`, `/profile`; avatar served from `/p/<token>/img/avatar` as image/png with no-store; no horizontal overflow
  at 390×844 (Chromium emulation).
- `POST /api/eco` (profile.get, journal.list) → 401; `/api/uploads/<journal attachment>` and `/api/uploads/<avatar>`
  → 401; `/api/media/<id>` → 401; `/journal`, `/journal/1`, `/journal/new`, `/profile`, `/profile/img/avatar`, a
  title page, `/studio` → redirect to `/login`.
- Unlisted ≠ public: `/u` and `/u/img/avatar` → 404, `/u/robots` → `{index:false}`.
- Random 32-byte token → 404; truncated token → not a public path; poster key of the journal attachment, zero key,
  traversal key → 404; `/p/<token>/img/journal`, `/u/anything`, `/p`, `/p/<token>/extra`, `/universe/1` → sign-in.
- Revoke → `/p/<token>` 404 with no profile content; its avatar → 410. A second link works until the profile is set
  private (→ 404).
- Public: confirmation required; `/u` 200 with noindex header + meta; allowing indexing removes both (`X-Robots-Tag:
  all`, no noindex meta); disallowing restores noindex; hiding a section removes it for visitors; private → `/u` 404.

Unit tests (`tests/s5-profile.test.ts`, 9 tests): private default; projection deep-scan for seeded markers (secret
review, journal, note, service, price, person, memory, list note, hidden character, watch date, upload URLs, id/uid
keys); structural allow-list of every key in the projection; image resolution only for projected images (journal
attachment key refused, removal revokes); URL/accent validation and confirmation; palette contrast; section
normalisation; token hashing (32 bytes, only hash stored, never listed), revocation 410, multiple links, private
turns links off; `profile.get` never returns tokens.
