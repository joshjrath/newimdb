# Integrations (Sprint 02)

| Kind | Provider | Key needed | Sent to the provider | Attribution |
|---|---|---|---|---|
| Movies, TV | TMDB, TVmaze, OMDb (unchanged from Sprint 01) | as before | title / id you look up | as before |
| Anime | AniList, Jikan, animefillerlist (unchanged) | no | title / id | as before |
| Games | IGDB (`api.igdb.com`, via a Twitch app token) | `IGDB_CLIENT_ID`, `IGDB_CLIENT_SECRET` | the search words you type | "IGDB" with link |
| Books | Open Library (`openlibrary.org`) | no | the search words you type | "Open Library" with link |
| Manga | AniList GraphQL (`graphql.anilist.co`) | no | the search words you type | "AniList" with link |
| Comics | Comic Vine (`comicvine.gamespot.com`) | `COMICVINE_API_KEY` | the search words you type | "Comic Vine" with link |

## Rules every adapter follows (`src/lib/providers/catalog/core.ts`)

- **Privacy:** only the words typed into the search box are sent. Nothing from your library, ratings or
  history goes to a provider. Keys are read from environment variables only and never written to the
  database, logs, backups or the export archive.
- **Caching:** results are kept for 24 hours in `provider_cache` (volatile, excluded from backups).
- **Rate limits:** a minimum gap between requests per provider; `429` and `5xx` get one retry with backoff.
- **Timeouts:** the shared HTTP timeout; a slow provider gives an "unavailable" state, never a broken page.
- **States shown to you:** `ok`, `needs_key` (with what to add), `unreachable`, `rate_limited`, `error` —
  per provider, so one failing provider never hides the others.
- **Sample data:** fixture results exist only when `CATALOG_FIXTURES=1` (tests, screenshots, offline
  demos). They carry `origin: "fixture"`, are labelled "Sample data (not live)", and the server refuses
  to add them to a library unless that flag is on. They are never a silent fallback.
- **Adding a result** creates a *plan* entry with the provider's facts only: no rating, date or
  progress is invented. The provider id is recorded in `media_external_id`, so adding it again returns
  the existing title instead of a duplicate.
- **Posters** are proxied through `/api/poster` from an allow-list of hosts (`covers.openlibrary.org`,
  `images.igdb.com`, `comicvine.gamespot.com`, plus the Sprint 01 hosts).

## Not done here

- No provider was reachable from the development container (network allow-list), so live calls were
  tested only through recorded shapes in unit tests. The unavailable states were verified for real.
- No paid service was registered and no keys were created; IGDB and Comic Vine stay in `needs_key`
  until you add keys yourself.
- Streaming availability stays manual (with a "verified on" date): no provider is queried for it.
