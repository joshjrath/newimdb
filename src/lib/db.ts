import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * SQLite storage. One file, WAL mode, foreign keys on.
 * Owner data (reviews, ratings, ordering) lives in tables separate from
 * third-party metadata so a metadata refresh can never erase personal data.
 */

export type DB = Database.Database;

/**
 * A schema step that rebuilds tables (SQLite can't change a CHECK constraint in place).
 * Runs with foreign keys off (so dropping the old table can never cascade-delete children),
 * inside one transaction, and is verified before it commits: every table's rows identical,
 * indexes recreated, no foreign-key violations, integrity ok. Any failure rolls it all back.
 */
export interface RebuildMigration {
  kind: "rebuild";
  description: string;
  /** Replace `from` with `to` in each table's CREATE statement. Already `to`: skipped. */
  tables: { name: string; from: string; to: string }[];
  /** Extra checks inside the transaction, after the rebuild (throw to roll back). */
  verify?: (db: DB) => void;
}
export type Migration = string | RebuildMigration;

/** Forward-only. NEVER edit one that has shipped: add a new one (see 10). */
/** Forward-only schema steps. Exported read-only so tests can build older databases. */
export const MIGRATIONS: readonly Migration[] = [
  // 1 — initial schema
  `
  CREATE TABLE media (
    id            INTEGER PRIMARY KEY,
    uid           TEXT NOT NULL UNIQUE,
    type          TEXT NOT NULL CHECK (type IN ('movie','tv','anime')),
    title         TEXT NOT NULL,
    original_title TEXT,
    year          INTEGER,
    overview      TEXT,
    poster_url    TEXT,
    backdrop_url  TEXT,
    runtime_min   INTEGER,
    genres        TEXT NOT NULL DEFAULT '[]',
    tmdb_id       INTEGER,
    imdb_id       TEXT,
    mal_id        INTEGER,
    tvmaze_id     INTEGER,
    anilist_id    INTEGER,
    letterboxd_url TEXT,
    metadata_source TEXT,
    locked_fields TEXT NOT NULL DEFAULT '[]',
    third_party_rating REAL,
    third_party_rating_source TEXT,
    version       INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );
  CREATE INDEX media_type ON media(type);
  CREATE INDEX media_tmdb ON media(type, tmdb_id);
  CREATE INDEX media_mal ON media(mal_id);
  CREATE INDEX media_imdb ON media(imdb_id);

  CREATE TABLE review (
    media_id      INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    rating        REAL CHECK (rating IS NULL OR (rating >= 0.5 AND rating <= 5 AND rating * 2 = CAST(rating * 2 AS INTEGER))),
    rating_label  TEXT,
    body          TEXT NOT NULL DEFAULT '',
    watched_on    TEXT,
    spoiler       INTEGER NOT NULL DEFAULT 0,
    status        TEXT CHECK (status IS NULL OR status IN ('watching','completed','dropped','plan','on_hold')),
    featured      INTEGER NOT NULL DEFAULT 0,
    visibility    TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private')),
    source        TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','letterboxd','backup')),
    source_ref    TEXT,
    last_watched_at TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );
  CREATE INDEX review_last_watched ON review(last_watched_at);
  CREATE INDEX review_status ON review(status);

  CREATE TABLE segment (
    id            INTEGER PRIMARY KEY,
    media_id      INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL CHECK (kind IN ('season','cour','ova','movie','special')),
    label         TEXT NOT NULL,
    season_number INTEGER,
    cour_number   INTEGER,
    position      INTEGER NOT NULL,
    provider      TEXT,
    provider_ref  TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );
  CREATE INDEX segment_media ON segment(media_id, position);

  CREATE TABLE episode (
    id            INTEGER PRIMARY KEY,
    segment_id    INTEGER NOT NULL REFERENCES segment(id) ON DELETE CASCADE,
    number        INTEGER NOT NULL CHECK (number >= 1),
    title         TEXT,
    air_date      TEXT,
    overview      TEXT,
    provider_ref  TEXT,
    UNIQUE (segment_id, number)
  );

  -- The owner's assessment of an episode. Kept apart from metadata on purpose.
  CREATE TABLE episode_assessment (
    episode_id    INTEGER PRIMARY KEY REFERENCES episode(id) ON DELETE CASCADE,
    state         TEXT NOT NULL DEFAULT 'unwatched' CHECK (state IN ('unwatched','watched','skipped')),
    rating        REAL CHECK (rating IS NULL OR (rating >= 0.5 AND rating <= 5 AND rating * 2 = CAST(rating * 2 AS INTEGER))),
    filler        INTEGER NOT NULL DEFAULT 0,
    watched_at    TEXT,
    updated_at    TEXT NOT NULL,
    CHECK (rating IS NULL OR state = 'watched')
  );

  CREATE TABLE tag (
    id    INTEGER PRIMARY KEY,
    name  TEXT NOT NULL UNIQUE COLLATE NOCASE
  );
  CREATE TABLE media_tag (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    tag_id   INTEGER NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
    PRIMARY KEY (media_id, tag_id)
  );

  CREATE TABLE import_record (
    id          INTEGER PRIMARY KEY,
    source      TEXT NOT NULL,
    external_id TEXT NOT NULL,
    media_id    INTEGER REFERENCES media(id) ON DELETE SET NULL,
    content_hash TEXT,
    decision    TEXT NOT NULL,
    payload     TEXT,
    imported_at TEXT NOT NULL,
    UNIQUE (source, external_id)
  );

  CREATE TABLE audit_event (
    id        INTEGER PRIMARY KEY,
    at        TEXT NOT NULL,
    action    TEXT NOT NULL,
    entity    TEXT NOT NULL,
    entity_id TEXT,
    detail    TEXT
  );

  CREATE TABLE session (
    token_hash TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    user_agent TEXT
  );
  `,
  // 2 — reviews can come from an IMDb ratings import
  `
  CREATE TABLE review_v2 (
    media_id      INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    rating        REAL CHECK (rating IS NULL OR (rating >= 0.5 AND rating <= 5 AND rating * 2 = CAST(rating * 2 AS INTEGER))),
    rating_label  TEXT,
    body          TEXT NOT NULL DEFAULT '',
    watched_on    TEXT,
    spoiler       INTEGER NOT NULL DEFAULT 0,
    status        TEXT CHECK (status IS NULL OR status IN ('watching','completed','dropped','plan','on_hold')),
    featured      INTEGER NOT NULL DEFAULT 0,
    visibility    TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private')),
    source        TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','letterboxd','backup','imdb')),
    source_ref    TEXT,
    last_watched_at TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );
  INSERT INTO review_v2 SELECT * FROM review;
  DROP TABLE review;
  ALTER TABLE review_v2 RENAME TO review;
  CREATE INDEX review_last_watched ON review(last_watched_at);
  CREATE INDEX review_status ON review(status);
  `,
  // 3 — deploys, for the update bell
  `
  CREATE TABLE release (
    id          TEXT PRIMARY KEY,
    commit_sha  TEXT,
    message     TEXT,
    changelog   TEXT NOT NULL DEFAULT '[]',
    deployed_at TEXT NOT NULL,
    seen_at     TEXT
  );
  `,
  // 4 — people you watched with (any number per title)
  `
  CREATE TABLE person (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL
  );
  CREATE TABLE media_person (
    media_id  INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL REFERENCES person(id) ON DELETE CASCADE,
    PRIMARY KEY (media_id, person_id)
  );
  CREATE INDEX media_person_person ON media_person(person_id);
  `,
  // 5 — when each show's episode list was last checked for new episodes
  `
  ALTER TABLE media ADD COLUMN episodes_synced_at TEXT;
  ALTER TABLE media ADD COLUMN episodes_sync_note TEXT;
  `,
  // 6 — genre filters you choose in Settings, applied to titles automatically
  `
  CREATE TABLE genre (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    rules      TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE TABLE media_genre (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    genre_id INTEGER NOT NULL REFERENCES genre(id) ON DELETE CASCADE,
    -- auto: matched by the rules; manual: you added it; excluded: you removed it (never re-added)
    state    TEXT NOT NULL CHECK (state IN ('auto', 'manual', 'excluded')),
    PRIMARY KEY (media_id, genre_id)
  );
  CREATE INDEX media_genre_genre ON media_genre(genre_id, state);
  ALTER TABLE media ADD COLUMN keywords TEXT;
  ALTER TABLE media ADD COLUMN keywords_fetched_at TEXT;
  `,
  // 7 — anime detection: when a title's category was checked, and whether you set it yourself
  `
  ALTER TABLE media ADD COLUMN type_checked_at TEXT;
  ALTER TABLE media ADD COLUMN type_locked INTEGER NOT NULL DEFAULT 0;
  `,
  // 8 — recommendations picked from your library, and the ones you said no to
  `
  CREATE TABLE recommendation (
    key         TEXT PRIMARY KEY,
    type        TEXT NOT NULL CHECK (type IN ('movie', 'tv', 'anime')),
    data        TEXT NOT NULL,
    score       REAL NOT NULL,
    computed_at TEXT NOT NULL
  );
  CREATE INDEX recommendation_type ON recommendation(type, score DESC);
  CREATE TABLE recommendation_dismissed (
    key          TEXT PRIMARY KEY,
    title        TEXT,
    dismissed_at TEXT NOT NULL
  );
  -- one-off repairs that have run
  CREATE TABLE app_flag (key TEXT PRIMARY KEY, at TEXT NOT NULL, detail TEXT);
  -- where you watched a movie: in a theater, or streaming at home
  ALTER TABLE review ADD COLUMN watched_in TEXT CHECK (watched_in IS NULL OR watched_in IN ('theater', 'streaming'));
  -- when you last set a status yourself (automatic status waits until you watch something new)
  ALTER TABLE review ADD COLUMN status_manual_at TEXT;
  -- animefillerlist.com: when filler episodes were last applied
  ALTER TABLE media ADD COLUMN filler_checked_at TEXT;
  ALTER TABLE media ADD COLUMN filler_note TEXT;
  -- titles folded into another entry (an anime film into its series): imports find them here
  CREATE TABLE media_alias (
    id         INTEGER PRIMARY KEY,
    media_id   INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    segment_id INTEGER REFERENCES segment(id) ON DELETE SET NULL,
    imdb_id    TEXT,
    tmdb_id    INTEGER,
    title      TEXT NOT NULL,
    year       INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE INDEX media_alias_imdb ON media_alias(imdb_id);
  -- your own lists (mixed movies, shows and anime)
  CREATE TABLE list (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    sort        TEXT NOT NULL DEFAULT 'manual' CHECK (sort IN ('manual', 'release', 'watched', 'rating', 'title', 'added')),
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE TABLE list_item (
    list_id  INTEGER NOT NULL REFERENCES list(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (list_id, media_id)
  );
  CREATE INDEX list_item_media ON list_item(media_id);
  `,
  // 9 — how an anime's episodes are grouped on its page, and the arcs you define
  `
  ALTER TABLE media ADD COLUMN episode_view TEXT;
  CREATE TABLE arc (
    id         INTEGER PRIMARY KEY,
    media_id   INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    first_ep   INTEGER NOT NULL,
    last_ep    INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    CHECK (first_ep >= 1 AND last_ep >= first_ep)
  );
  CREATE INDEX arc_media ON arc(media_id, first_ep);
  `,
  // 10 — lists. These were added to migration 8 after it had already run on existing
  // libraries, so those never got them. IF NOT EXISTS makes this safe for both.
  `
  CREATE TABLE IF NOT EXISTS list (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    sort        TEXT NOT NULL DEFAULT 'manual' CHECK (sort IN ('manual', 'release', 'watched', 'rating', 'title', 'added')),
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS list_item (
    list_id  INTEGER NOT NULL REFERENCES list(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (list_id, media_id)
  );
  CREATE INDEX IF NOT EXISTS list_item_media ON list_item(media_id);
  `,
  // 11 — recommendations for watching with someone
  `
  ALTER TABLE recommendation ADD COLUMN person_id INTEGER;
  `,
  // 12 — full release dates (lists sort to the day) and shareable list links
  `
  ALTER TABLE media ADD COLUMN release_date TEXT;
  ALTER TABLE list ADD COLUMN share_token TEXT;
  ALTER TABLE list ADD COLUMN share_ratings INTEGER NOT NULL DEFAULT 0;
  CREATE UNIQUE INDEX IF NOT EXISTS list_share_token ON list(share_token);
  `,
  // 13 — IMDb's public rating for every title, refreshed from IMDb's ratings file
  `
  ALTER TABLE media ADD COLUMN imdb_rating REAL;
  ALTER TABLE media ADD COLUMN imdb_votes INTEGER;
  ALTER TABLE media ADD COLUMN imdb_rating_at TEXT;
  `,
  // 14 — lists can sort by IMDb rating. A new column (not a table rebuild: rebuilding
  // would cascade-delete every list's items), read in place of the old checked one.
  `
  ALTER TABLE list ADD COLUMN sort_key TEXT;
  UPDATE list SET sort_key = sort;
  `,
  // 15 — favourite episodes
  `
  ALTER TABLE episode_assessment ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX IF NOT EXISTS episode_favorite ON episode_assessment(favorite) WHERE favorite = 1;
  `,
  // 16 — rankings: your numbered top list per kind, and a tier list (S/A/B/C/F)
  `
  CREATE TABLE IF NOT EXISTS ranking_item (
    kind     TEXT NOT NULL CHECK (kind IN ('movie', 'tv', 'anime')),
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    PRIMARY KEY (kind, media_id)
  );
  CREATE TABLE IF NOT EXISTS tier_item (
    media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    tier     TEXT NOT NULL,
    position INTEGER NOT NULL
  );
  `,
  // 17 — your own rankings: from a list, a genre, a kind, or anything you add
  `
  CREATE TABLE IF NOT EXISTS ranking_board (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    source     TEXT NOT NULL DEFAULT 'any',
    source_ref TEXT,
    mode       TEXT NOT NULL DEFAULT 'tiers',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS board_top (
    board_id INTEGER NOT NULL REFERENCES ranking_board(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    PRIMARY KEY (board_id, media_id)
  );
  CREATE TABLE IF NOT EXISTS board_tier (
    board_id INTEGER NOT NULL REFERENCES ranking_board(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    tier     TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (board_id, media_id)
  );
  `,
  // 18 — your own order for your lists
  `
  ALTER TABLE list ADD COLUMN position INTEGER;
  `,
  // 19 — rewatches: extra watches of a title you already have (one entry per film, many watches)
  `
  CREATE TABLE IF NOT EXISTS watch_log (
    id         INTEGER PRIMARY KEY,
    media_id   INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    watched_on TEXT NOT NULL,
    rating     REAL,
    note       TEXT NOT NULL DEFAULT '',
    watched_in TEXT,
    source_ref TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS watch_log_media ON watch_log(media_id, watched_on);
  CREATE UNIQUE INDEX IF NOT EXISTS watch_log_source ON watch_log(source_ref) WHERE source_ref IS NOT NULL;
  `,
  // 20 — release calendar: cached TMDB release data, and the movies you want to see (and with whom)
  `
  CREATE TABLE IF NOT EXISTS release_cache (
    key        TEXT PRIMARY KEY,
    fetched_at TEXT NOT NULL,
    body       TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS anticipation (
    media_id     INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    added_at     TEXT NOT NULL,
    release_date TEXT,
    digital_date TEXT,
    planned_in   TEXT,
    priority     INTEGER NOT NULL DEFAULT 0,
    note         TEXT NOT NULL DEFAULT '',
    skipped_at   TEXT
  );
  `,
  // 21 — episodes you're allowed to watch without the person you watch the show with
  `
  ALTER TABLE episode_assessment ADD COLUMN solo INTEGER NOT NULL DEFAULT 0;
  `,
  // 22 — whether a show you watch with someone is usually watched together or on your own
  //      (episode_assessment.solo is then 0: follow the show, 1: on your own, 2: together)
  `
  ALTER TABLE media ADD COLUMN watch_default TEXT;
  `,
  // 23 — your order for movies tied on rating in the release-year rankings (one order per year)
  `
  CREATE TABLE IF NOT EXISTS release_rank (
    year     INTEGER NOT NULL,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    PRIMARY KEY (year, media_id)
  );
  `,
  // 24 — the anime catalogue behind Discover: AniList's titles with their weighted tags,
  //      studios, relations and fans' "if you liked this" picks, kept locally
  `
  CREATE TABLE IF NOT EXISTS anime_catalog (
    anilist_id   INTEGER PRIMARY KEY,
    mal_id       INTEGER,
    title        TEXT NOT NULL,
    romaji       TEXT,
    native       TEXT,
    format       TEXT,
    status       TEXT,
    season       TEXT,
    year         INTEGER,
    episodes     INTEGER,
    duration     INTEGER,
    source       TEXT,
    score        INTEGER,
    popularity   INTEGER NOT NULL DEFAULT 0,
    genres       TEXT NOT NULL DEFAULT '[]',
    tags         TEXT NOT NULL DEFAULT '[]',
    studios      TEXT NOT NULL DEFAULT '[]',
    relations    TEXT NOT NULL DEFAULT '[]',
    recs         TEXT NOT NULL DEFAULT '[]',
    cover        TEXT,
    banner       TEXT,
    color        TEXT,
    description  TEXT,
    adult        INTEGER NOT NULL DEFAULT 0,
    fetched_at   TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS anime_catalog_mal ON anime_catalog(mal_id);
  CREATE INDEX IF NOT EXISTS anime_catalog_pop ON anime_catalog(popularity DESC);
  `,
  // 25 — Sprint 01 foundation. Additive only: new tables, nothing existing is changed.
  //   merge_log:         every merge/fold keeps a full snapshot of the removed entry and any
  //                      values that couldn't be combined, so nothing is silently discarded
  //   media_external_id: provider ids for any kind of media (TMDB, IMDb, IGDB, ISBN, ...);
  //                      backfilled from the existing id columns, which stay authoritative
  //   job_setting:       on/off per background job, chosen in Settings
  //   artwork_palette:   colours taken from a poster/backdrop, cached for page theming
  `
  CREATE TABLE IF NOT EXISTS merge_log (
    id            INTEGER PRIMARY KEY,
    at            TEXT NOT NULL,
    kind          TEXT NOT NULL,
    kept_media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    kept_uid      TEXT NOT NULL,
    kept_title    TEXT NOT NULL,
    removed_uid   TEXT NOT NULL,
    removed_title TEXT NOT NULL,
    snapshot      TEXT NOT NULL,
    conflicts     TEXT NOT NULL DEFAULT '[]',
    resolved_at   TEXT
  );
  CREATE INDEX IF NOT EXISTS merge_log_kept ON merge_log(kept_media_id);
  CREATE TABLE IF NOT EXISTS media_external_id (
    media_id    INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    provider    TEXT NOT NULL,
    external_id TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    PRIMARY KEY (media_id, provider, external_id)
  );
  CREATE INDEX IF NOT EXISTS media_external_id_lookup ON media_external_id(provider, external_id);
  INSERT OR IGNORE INTO media_external_id (media_id, provider, external_id, created_at)
    SELECT id, 'tmdb:' || CASE type WHEN 'movie' THEN 'movie' ELSE 'tv' END, CAST(tmdb_id AS TEXT), created_at FROM media WHERE tmdb_id IS NOT NULL
    UNION ALL SELECT id, 'imdb', imdb_id, created_at FROM media WHERE imdb_id IS NOT NULL AND imdb_id <> ''
    UNION ALL SELECT id, 'mal', CAST(mal_id AS TEXT), created_at FROM media WHERE mal_id IS NOT NULL
    UNION ALL SELECT id, 'anilist', CAST(anilist_id AS TEXT), created_at FROM media WHERE anilist_id IS NOT NULL
    UNION ALL SELECT id, 'tvmaze', CAST(tvmaze_id AS TEXT), created_at FROM media WHERE tvmaze_id IS NOT NULL
    UNION ALL SELECT id, 'letterboxd', letterboxd_url, created_at FROM media WHERE letterboxd_url IS NOT NULL AND letterboxd_url <> '';
  CREATE TABLE IF NOT EXISTS job_setting (
    key        TEXT PRIMARY KEY,
    enabled    INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS artwork_palette (
    src         TEXT PRIMARY KEY,
    palette     TEXT NOT NULL,
    computed_at TEXT NOT NULL
  );
  `,
  // 26 — games, books, manga and comics become real kinds. SQLite can't widen a CHECK
  // constraint in place, so media and ranking_item are rebuilt with the verified procedure
  // (foreign keys off, one transaction, every table checked identical before commit). Ids,
  // uids, columns, indexes and every row are kept exactly.
  {
    kind: "rebuild",
    description: "Allow game, book, manga and comic titles",
    tables: [
      { name: "media", from: "CHECK (type IN ('movie','tv','anime'))", to: "CHECK (type IN ('movie','tv','anime','game','book','manga','comic'))" },
      { name: "ranking_item", from: "CHECK (kind IN ('movie', 'tv', 'anime'))", to: "CHECK (kind IN ('movie', 'tv', 'anime', 'game', 'book', 'manga', 'comic'))" },
    ],
  },
  // 27 — the entertainment ecosystem. Additive only: new tables and new columns with defaults.
  `
  -- Kind-specific facts about a title (games, books, manga, comics). Optional, one row per title.
  CREATE TABLE media_detail (
    media_id           INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    subtitle           TEXT,
    series_name        TEXT,
    series_position    REAL,
    publication_status TEXT CHECK (publication_status IS NULL OR publication_status IN ('announced','ongoing','hiatus','finished','cancelled')),
    total_chapters     INTEGER,
    total_volumes      INTEGER,
    page_count         INTEGER,
    multiplayer        INTEGER,
    coop               INTEGER,
    completion_level   TEXT CHECK (completion_level IS NULL OR completion_level IN ('main_story','full')),
    completion_label   TEXT,
    order_note         TEXT,
    updated_at         TEXT NOT NULL
  );
  -- Developers, publishers, authors, artists, illustrators, narrators, translators.
  CREATE TABLE media_creator (
    id       INTEGER PRIMARY KEY,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    name     TEXT NOT NULL,
    role     TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    UNIQUE (media_id, name, role)
  );
  -- A work vs its editions: a book's hardcover/ebook/audiobook, a game's platform version.
  CREATE TABLE edition (
    id           INTEGER PRIMARY KEY,
    uid          TEXT NOT NULL UNIQUE,
    media_id     INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    label        TEXT NOT NULL,
    format       TEXT NOT NULL CHECK (format IN ('physical','digital','hardcover','paperback','ebook','audiobook','collected','omnibus','other')),
    platform     TEXT,
    publisher    TEXT,
    isbn         TEXT,
    released_on  TEXT,
    page_count   INTEGER CHECK (page_count IS NULL OR page_count > 0),
    duration_min INTEGER CHECK (duration_min IS NULL OR duration_min > 0),
    note         TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL
  );
  CREATE INDEX edition_media ON edition(media_id);
  -- Services and platforms you pay for or use.
  CREATE TABLE service (
    id          INTEGER PRIMARY KEY,
    uid         TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    category    TEXT NOT NULL CHECK (category IN ('streaming','gaming','platform','reading','cinema','music','other')),
    cost_cents  INTEGER CHECK (cost_cents IS NULL OR cost_cents >= 0),
    currency    TEXT,
    billing     TEXT CHECK (billing IS NULL OR billing IN ('weekly','monthly','quarterly','yearly','once','free')),
    renews_on   TEXT,
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','trial','paused','cancelled')),
    access      TEXT NOT NULL DEFAULT 'subscription' CHECK (access IN ('subscription','owned','shared','free')),
    shared_with TEXT,
    region      TEXT,
    color       TEXT,
    note        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  -- How you can get at a title: owned outright is different from playable on a subscription.
  CREATE TABLE media_access (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    media_id   INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    edition_id INTEGER REFERENCES edition(id) ON DELETE SET NULL,
    service_id INTEGER REFERENCES service(id) ON DELETE SET NULL,
    access     TEXT NOT NULL CHECK (access IN ('owned','subscription','borrowed','library','rental','free','shared')),
    platform   TEXT,
    since      TEXT,
    until      TEXT,
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX media_access_media ON media_access(media_id);
  -- Playthroughs and read-throughs. Several per title; a new one never overwrites an old one.
  CREATE TABLE run (
    id            INTEGER PRIMARY KEY,
    uid           TEXT NOT NULL UNIQUE,
    media_id      INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    edition_id    INTEGER REFERENCES edition(id) ON DELETE SET NULL,
    number        INTEGER NOT NULL CHECK (number >= 1),
    label         TEXT,
    started_on    TEXT,
    finished_on   TEXT,
    outcome       TEXT NOT NULL DEFAULT 'active' CHECK (outcome IN ('active','paused','finished','main_story','full','abandoned')),
    percent       REAL CHECK (percent IS NULL OR (percent >= 0 AND percent <= 100)),
    position      REAL CHECK (position IS NULL OR position >= 0),
    position_unit TEXT CHECK (position_unit IS NULL OR position_unit IN ('page','minute','chapter','percent','location')),
    note          TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    UNIQUE (media_id, number)
  );
  -- Together spaces: you and a partner (or a group), owner-managed and private.
  CREATE TABLE space (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    name       TEXT NOT NULL,
    color      TEXT,
    note       TEXT NOT NULL DEFAULT '',
    archived   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE space_member (
    space_id  INTEGER NOT NULL REFERENCES space(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL REFERENCES person(id) ON DELETE CASCADE,
    PRIMARY KEY (space_id, person_id)
  );
  CREATE TABLE space_item (
    space_id INTEGER NOT NULL REFERENCES space(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    list     TEXT NOT NULL DEFAULT 'watchlist' CHECK (list IN ('watchlist','active','done')),
    position INTEGER NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (space_id, media_id)
  );
  -- Sessions: time actually spent playing, reading or listening (recorded, never estimated).
  -- ended_at NULL with source 'timer' is a running timer.
  CREATE TABLE activity_session (
    id            INTEGER PRIMARY KEY,
    uid           TEXT NOT NULL UNIQUE,
    media_id      INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    run_id        INTEGER REFERENCES run(id) ON DELETE SET NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('play','read','listen','watch')),
    started_at    TEXT,
    ended_at      TEXT,
    duration_min  REAL CHECK (duration_min IS NULL OR duration_min >= 0),
    from_pos      REAL,
    to_pos        REAL,
    unit          TEXT,
    note          TEXT NOT NULL DEFAULT '',
    space_id      INTEGER REFERENCES space(id) ON DELETE SET NULL,
    also_personal INTEGER NOT NULL DEFAULT 1,
    source        TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','timer','import','backup')),
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );
  CREATE INDEX activity_session_media ON activity_session(media_id);
  CREATE INDEX activity_session_time ON activity_session(started_at);
  -- Game campaign checklists, missions, DLC, achievements.
  CREATE TABLE milestone (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    media_id   INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('milestone','chapter','mission','dlc','achievement')),
    title      TEXT NOT NULL,
    position   INTEGER NOT NULL,
    done_at    TEXT,
    percent    REAL CHECK (percent IS NULL OR (percent >= 0 AND percent <= 100)),
    spoiler    INTEGER NOT NULL DEFAULT 0,
    note       TEXT NOT NULL DEFAULT '',
    source     TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL
  );
  CREATE INDEX milestone_media ON milestone(media_id, position);
  -- Volumes, chapters, issues and collected editions. Numbers are text ("10.5", "Annual 1");
  -- sort_key orders them; order_certain = 0 keeps "reading order unknown" visible.
  CREATE TABLE reading_unit (
    id            INTEGER PRIMARY KEY,
    media_id      INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL CHECK (kind IN ('volume','chapter','issue','collected','part')),
    parent_id     INTEGER REFERENCES reading_unit(id) ON DELETE SET NULL,
    number        TEXT NOT NULL,
    sort_key      REAL NOT NULL,
    title         TEXT,
    released_on   TEXT,
    cover_url     TEXT,
    continuity    TEXT,
    pages         INTEGER,
    order_certain INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL
  );
  CREATE UNIQUE INDEX reading_unit_identity ON reading_unit(media_id, kind, COALESCE(continuity, ''), number);
  CREATE INDEX reading_unit_order ON reading_unit(media_id, sort_key);
  CREATE TABLE reading_mark (
    unit_id    INTEGER PRIMARY KEY REFERENCES reading_unit(id) ON DELETE CASCADE,
    state      TEXT NOT NULL DEFAULT 'unread' CHECK (state IN ('unread','read','skipped')),
    rating     REAL CHECK (rating IS NULL OR (rating >= 0.5 AND rating <= 5 AND rating * 2 = CAST(rating * 2 AS INTEGER))),
    favorite   INTEGER NOT NULL DEFAULT 0,
    read_at    TEXT,
    updated_at TEXT NOT NULL,
    CHECK (rating IS NULL OR state = 'read')
  );
  CREATE TABLE collected_issue (
    collected_id INTEGER NOT NULL REFERENCES reading_unit(id) ON DELETE CASCADE,
    issue_id     INTEGER NOT NULL REFERENCES reading_unit(id) ON DELETE CASCADE,
    position     INTEGER NOT NULL,
    PRIMARY KEY (collected_id, issue_id)
  );
  -- Arcs can now span chapters or issues as well as episodes.
  ALTER TABLE arc ADD COLUMN scope TEXT NOT NULL DEFAULT 'episode';
  -- Detailed ratings: optional criteria, scored on the same half-star scale. The overall rating
  -- stays in review.rating and is never computed from these.
  CREATE TABLE rating_criterion (
    key        TEXT PRIMARY KEY,
    label      TEXT NOT NULL,
    kinds      TEXT NOT NULL DEFAULT '[]',
    weight     REAL NOT NULL DEFAULT 1 CHECK (weight >= 0),
    position   INTEGER NOT NULL DEFAULT 0,
    hidden     INTEGER NOT NULL DEFAULT 0,
    builtin    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE criterion_score (
    media_id   INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    criterion  TEXT NOT NULL,
    score      REAL NOT NULL CHECK (score IS NULL OR (score >= 0.5 AND score <= 5 AND score * 2 = CAST(score * 2 AS INTEGER))),
    note       TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (media_id, criterion)
  );
  -- Characters.
  CREATE TABLE character (
    id          INTEGER PRIMARY KEY,
    uid         TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    image_url   TEXT,
    description TEXT,
    provider    TEXT,
    external_id TEXT,
    rating      REAL CHECK (rating IS NULL OR (rating >= 0.5 AND rating <= 5 AND rating * 2 = CAST(rating * 2 AS INTEGER))),
    favorite    INTEGER NOT NULL DEFAULT 0,
    note        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE UNIQUE INDEX character_external ON character(provider, external_id) WHERE external_id IS NOT NULL;
  CREATE TABLE character_role (
    character_id     INTEGER NOT NULL REFERENCES character(id) ON DELETE CASCADE,
    media_id         INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    role             TEXT NOT NULL DEFAULT 'supporting' CHECK (role IN ('protagonist','antagonist','supporting','minor','other')),
    first_appearance TEXT,
    first_sort       REAL,
    source           TEXT NOT NULL DEFAULT 'manual',
    PRIMARY KEY (character_id, media_id)
  );
  -- Boards can rank characters, seasons, episodes, arcs, chapters and franchises.
  ALTER TABLE ranking_board ADD COLUMN subject TEXT NOT NULL DEFAULT 'media';
  CREATE TABLE board_entry (
    board_id   INTEGER NOT NULL REFERENCES ranking_board(id) ON DELETE CASCADE,
    entity     TEXT NOT NULL CHECK (entity IN ('character','segment','episode','arc','franchise','unit','run')),
    entity_id  INTEGER NOT NULL,
    tier       TEXT,
    position   INTEGER NOT NULL,
    added_at   TEXT NOT NULL,
    PRIMARY KEY (board_id, entity, entity_id)
  );
  -- Franchises, universes and relationships between works. Related works are linked,
  -- never merged. Provider relationships are kept apart from yours; hiding one is a correction.
  CREATE TABLE franchise (
    id          INTEGER PRIMARY KEY,
    uid         TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'franchise' CHECK (kind IN ('franchise','universe','series')),
    description TEXT NOT NULL DEFAULT '',
    poster_url  TEXT,
    rating      REAL CHECK (rating IS NULL OR (rating >= 0.5 AND rating <= 5 AND rating * 2 = CAST(rating * 2 AS INTEGER))),
    note        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE TABLE franchise_member (
    franchise_id   INTEGER NOT NULL REFERENCES franchise(id) ON DELETE CASCADE,
    media_id       INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    order_position INTEGER,
    order_source   TEXT CHECK (order_source IS NULL OR order_source IN ('user','provider')),
    continuity     TEXT,
    note           TEXT NOT NULL DEFAULT '',
    source         TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','provider')),
    added_at       TEXT NOT NULL,
    PRIMARY KEY (franchise_id, media_id)
  );
  CREATE TABLE media_relation (
    id            INTEGER PRIMARY KEY,
    from_media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    to_media_id   INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    relation      TEXT NOT NULL CHECK (relation IN ('sequel','prequel','spin_off','adaptation','source','remake','reboot','shared_universe','alternate','side_story','related')),
    source        TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','provider')),
    provider      TEXT,
    hidden        INTEGER NOT NULL DEFAULT 0,
    note          TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL,
    UNIQUE (from_media_id, to_media_id, relation, source),
    CHECK (from_media_id <> to_media_id)
  );
  -- Collections: smart (rule-based) as well as curated, with covers, notes and favourites.
  ALTER TABLE list ADD COLUMN kind TEXT NOT NULL DEFAULT 'manual';
  ALTER TABLE list ADD COLUMN rules TEXT;
  ALTER TABLE list ADD COLUMN cover_url TEXT;
  ALTER TABLE list ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE list ADD COLUMN note TEXT NOT NULL DEFAULT '';
  ALTER TABLE list_item ADD COLUMN note TEXT NOT NULL DEFAULT '';
  -- The queue: what to do next, in priority lanes. space_id set = a shared queue.
  CREATE TABLE queue_item (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    media_id   INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    space_id   INTEGER REFERENCES space(id) ON DELETE CASCADE,
    lane       TEXT NOT NULL DEFAULT 'normal' CHECK (lane IN ('up_next','high','normal','someday')),
    position   INTEGER NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    added_at   TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX queue_item_unique ON queue_item(media_id, COALESCE(space_id, 0));
  -- Three separate dates, never mixed: official releases (release_event), when you intend to
  -- do something (plan_event) and when you actually did it (sessions, marks, reviews).
  -- Plans store the local date and time as written, so they never shift with time zones.
  CREATE TABLE plan_event (
    id           INTEGER PRIMARY KEY,
    uid          TEXT NOT NULL UNIQUE,
    media_id     INTEGER REFERENCES media(id) ON DELETE SET NULL,
    title        TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('watch','play','read','listen','together','cinema','other')),
    starts_on    TEXT NOT NULL,
    start_time   TEXT,
    duration_min INTEGER CHECK (duration_min IS NULL OR duration_min > 0),
    target       TEXT,
    note         TEXT NOT NULL DEFAULT '',
    space_id     INTEGER REFERENCES space(id) ON DELETE SET NULL,
    done_at      TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  );
  CREATE INDEX plan_event_day ON plan_event(starts_on);
  CREATE TABLE release_event (
    id            INTEGER PRIMARY KEY,
    uid           TEXT NOT NULL UNIQUE,
    media_id      INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL CHECK (kind IN ('release','cinema','digital','premiere','episode','finale','launch','dlc','publication','volume','chapter','issue','other')),
    title         TEXT,
    date          TEXT,
    precision     TEXT NOT NULL DEFAULT 'day' CHECK (precision IN ('day','month','quarter','year','unknown')),
    status        TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','delayed','released','cancelled','tba')),
    previous_date TEXT,
    source        TEXT NOT NULL DEFAULT 'manual',
    provider_ref  TEXT,
    note          TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );
  CREATE INDEX release_event_date ON release_event(date);
  -- Shared progress is its own record: watching an episode alone never marks it watched together.
  CREATE TABLE shared_episode (
    space_id   INTEGER NOT NULL REFERENCES space(id) ON DELETE CASCADE,
    episode_id INTEGER NOT NULL REFERENCES episode(id) ON DELETE CASCADE,
    marked_at  TEXT,
    PRIMARY KEY (space_id, episode_id)
  );
  CREATE TABLE shared_unit (
    space_id  INTEGER NOT NULL REFERENCES space(id) ON DELETE CASCADE,
    unit_id   INTEGER NOT NULL REFERENCES reading_unit(id) ON DELETE CASCADE,
    marked_at TEXT,
    PRIMARY KEY (space_id, unit_id)
  );
  CREATE TABLE shared_rating (
    space_id   INTEGER NOT NULL REFERENCES space(id) ON DELETE CASCADE,
    media_id   INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    rater      TEXT NOT NULL DEFAULT 'together',
    rating     REAL CHECK (rating IS NULL OR (rating >= 0.5 AND rating <= 5 AND rating * 2 = CAST(rating * 2 AS INTEGER))),
    note       TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (space_id, media_id, rater)
  );
  -- Where to get a title, as last verified by a provider (a cache: refreshed, not personal).
  CREATE TABLE availability (
    media_id     INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    source       TEXT NOT NULL,
    service_name TEXT NOT NULL,
    offer        TEXT NOT NULL,
    region       TEXT NOT NULL DEFAULT '',
    url          TEXT,
    verified_at  TEXT NOT NULL,
    PRIMARY KEY (media_id, source, service_name, offer, region)
  );
  CREATE TABLE saved_filter (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    scope      TEXT NOT NULL DEFAULT 'library',
    query      TEXT NOT NULL,
    position   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE goal (
    id         INTEGER PRIMARY KEY,
    metric     TEXT NOT NULL CHECK (metric IN ('books','pages','games','titles','episodes','chapters','minutes_read','minutes_played')),
    period     TEXT NOT NULL CHECK (period IN ('year','month')),
    period_key TEXT NOT NULL,
    target     REAL NOT NULL CHECK (target > 0),
    created_at TEXT NOT NULL,
    UNIQUE (metric, period, period_key)
  );
  CREATE TABLE app_setting (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  -- Corrections to history keep the original value, so an edit can always be reversed.
  CREATE TABLE activity_edit (
    id        INTEGER PRIMARY KEY,
    at        TEXT NOT NULL,
    source    TEXT NOT NULL,
    source_id TEXT NOT NULL,
    field     TEXT NOT NULL,
    before    TEXT,
    after     TEXT,
    reverted_at TEXT
  );
  -- Background job status survives restarts (volatile, not personal).
  CREATE TABLE job_run (
    key        TEXT PRIMARY KEY,
    last_start TEXT,
    last_end   TEXT,
    last_ok    TEXT,
    last_error TEXT,
    outcome    TEXT,
    runs       INTEGER NOT NULL DEFAULT 0,
    failures   INTEGER NOT NULL DEFAULT 0
  );
  -- Provider ids stay in step with the title's id columns (older ids are kept as history).
  INSERT OR IGNORE INTO media_external_id (media_id, provider, external_id, created_at)
    SELECT id, 'tmdb:' || CASE type WHEN 'movie' THEN 'movie' ELSE 'tv' END, CAST(tmdb_id AS TEXT), created_at FROM media WHERE tmdb_id IS NOT NULL AND type IN ('movie','tv','anime')
    UNION ALL SELECT id, 'imdb', imdb_id, created_at FROM media WHERE imdb_id IS NOT NULL AND imdb_id <> ''
    UNION ALL SELECT id, 'mal', CAST(mal_id AS TEXT), created_at FROM media WHERE mal_id IS NOT NULL
    UNION ALL SELECT id, 'anilist', CAST(anilist_id AS TEXT), created_at FROM media WHERE anilist_id IS NOT NULL
    UNION ALL SELECT id, 'tvmaze', CAST(tvmaze_id AS TEXT), created_at FROM media WHERE tvmaze_id IS NOT NULL
    UNION ALL SELECT id, 'letterboxd', letterboxd_url, created_at FROM media WHERE letterboxd_url IS NOT NULL AND letterboxd_url <> '';
  CREATE TRIGGER media_external_ids_insert AFTER INSERT ON media BEGIN
    INSERT OR IGNORE INTO media_external_id (media_id, provider, external_id, created_at)
      SELECT NEW.id, p, v, NEW.created_at FROM (
        SELECT CASE WHEN NEW.type = 'movie' THEN 'tmdb:movie' WHEN NEW.type IN ('tv','anime') THEN 'tmdb:tv' ELSE 'tmdb:' || NEW.type END AS p, CAST(NEW.tmdb_id AS TEXT) AS v
        UNION ALL SELECT 'imdb', NEW.imdb_id UNION ALL SELECT 'mal', CAST(NEW.mal_id AS TEXT) UNION ALL SELECT 'anilist', CAST(NEW.anilist_id AS TEXT)
        UNION ALL SELECT 'tvmaze', CAST(NEW.tvmaze_id AS TEXT) UNION ALL SELECT 'letterboxd', NEW.letterboxd_url
      ) WHERE v IS NOT NULL AND v <> '';
  END;
  CREATE TRIGGER media_external_ids_update AFTER UPDATE OF tmdb_id, imdb_id, mal_id, anilist_id, tvmaze_id, letterboxd_url, type ON media BEGIN
    INSERT OR IGNORE INTO media_external_id (media_id, provider, external_id, created_at)
      SELECT NEW.id, p, v, NEW.updated_at FROM (
        SELECT CASE WHEN NEW.type = 'movie' THEN 'tmdb:movie' WHEN NEW.type IN ('tv','anime') THEN 'tmdb:tv' ELSE 'tmdb:' || NEW.type END AS p, CAST(NEW.tmdb_id AS TEXT) AS v
        UNION ALL SELECT 'imdb', NEW.imdb_id UNION ALL SELECT 'mal', CAST(NEW.mal_id AS TEXT) UNION ALL SELECT 'anilist', CAST(NEW.anilist_id AS TEXT)
        UNION ALL SELECT 'tvmaze', CAST(NEW.tvmaze_id AS TEXT) UNION ALL SELECT 'letterboxd', NEW.letterboxd_url
      ) WHERE v IS NOT NULL AND v <> '';
  END;
  CREATE TABLE provider_cache (
    key        TEXT PRIMARY KEY,
    body       TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  `,
  // 28 — Sprint 03 remediation (additive). Exact undo for deletes: the snapshot of everything a
  // delete removed or unlinked stays on the server; the browser only holds an opaque token.
  `
  CREATE TABLE undo_entry (
    token       TEXT PRIMARY KEY,
    label       TEXT NOT NULL,
    snapshot    TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    restored_at TEXT
  );
  CREATE INDEX undo_entry_created ON undo_entry(created_at);
  `,
  // 29 — Sprint 03 intelligence (additive only: new tables, nothing existing is touched).
  `
  -- Ranking Arena: every head-to-head choice you make. Ratings are derived from these (rebuildable)
  -- and are kept apart from your manual rankings and star ratings.
  CREATE TABLE arena_match (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    subject    TEXT NOT NULL CHECK (subject IN ('media','character','franchise','segment','episode','arc','unit')),
    scope      TEXT NOT NULL DEFAULT 'all',
    left_id    INTEGER NOT NULL,
    right_id   INTEGER NOT NULL,
    result     TEXT NOT NULL CHECK (result IN ('left','right','tie','skip')),
    created_at TEXT NOT NULL,
    undone_at  TEXT,
    CHECK (left_id <> right_id)
  );
  CREATE INDEX arena_match_scope ON arena_match(subject, scope, created_at);
  -- Recommendation feedback. Subjects are stable keys ('media:<uid>' or '<provider>:<id>').
  CREATE TABLE rec_feedback (
    id          INTEGER PRIMARY KEY,
    uid         TEXT NOT NULL UNIQUE,
    subject_key TEXT NOT NULL,
    title       TEXT NOT NULL DEFAULT '',
    kind        TEXT NOT NULL CHECK (kind IN ('interested','not_interested','experienced','less_like_this','save','dismiss')),
    mode        TEXT,
    features    TEXT,
    created_at  TEXT NOT NULL,
    undone_at   TEXT
  );
  CREATE INDEX rec_feedback_subject ON rec_feedback(subject_key, kind);
  -- Your corrections to Entertainment DNA. They steer the profile; they never edit history.
  CREATE TABLE taste_adjustment (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    dimension  TEXT NOT NULL CHECK (dimension IN ('genre','theme','kind','creator','franchise','period','character')),
    value      TEXT NOT NULL,
    stance     TEXT NOT NULL CHECK (stance IN ('more','less','not_me','hide')),
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (dimension, value)
  );
  -- Your own length estimates (games, books…), kept apart from verified runtimes.
  CREATE TABLE duration_estimate (
    media_id   INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    minutes    REAL NOT NULL CHECK (minutes > 0),
    scope      TEXT NOT NULL DEFAULT 'main' CHECK (scope IN ('main','full','per_unit')),
    note       TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );
  -- Exchange rates you set (1 currency = rate × base). Without one, currencies are never summed.
  CREATE TABLE currency_rate (
    currency   TEXT PRIMARY KEY CHECK (length(currency) = 3),
    base       TEXT NOT NULL CHECK (length(base) = 3),
    rate       REAL NOT NULL CHECK (rate > 0),
    updated_at TEXT NOT NULL
  );
  -- Notifications (opt-in). dedup_key stops the same reminder twice; sources say where it came from.
  CREATE TABLE notification (
    id            INTEGER PRIMARY KEY,
    uid           TEXT NOT NULL UNIQUE,
    category      TEXT NOT NULL,
    dedup_key     TEXT NOT NULL UNIQUE,
    title         TEXT NOT NULL,
    body          TEXT NOT NULL DEFAULT '',
    href          TEXT,
    sources       TEXT NOT NULL DEFAULT '[]',
    created_at    TEXT NOT NULL,
    due_at        TEXT,
    read_at       TEXT,
    dismissed_at  TEXT,
    snoozed_until TEXT
  );
  CREATE INDEX notification_inbox ON notification(dismissed_at, created_at);
  -- Changes the Assistant proposed: nothing happens until you confirm the exact preview.
  CREATE TABLE assistant_proposal (
    token      TEXT PRIMARY KEY,
    action     TEXT NOT NULL,
    args       TEXT NOT NULL,
    summary    TEXT NOT NULL,
    preview    TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','applied','cancelled','expired','failed')),
    result     TEXT,
    created_at TEXT NOT NULL,
    decided_at TEXT
  );
  -- When a Together space is usually free (for scheduling suggestions).
  CREATE TABLE together_slot (
    id         INTEGER PRIMARY KEY,
    space_id   INTEGER NOT NULL REFERENCES space(id) ON DELETE CASCADE,
    weekday    INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
    start_min  INTEGER NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
    end_min    INTEGER NOT NULL CHECK (end_min BETWEEN 1 AND 1440),
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    CHECK (end_min > start_min)
  );
  CREATE INDEX together_slot_space ON together_slot(space_id, weekday);
  `,
  // 30 — Sprint 04: widen three value lists (verified rebuild; every row and table digest must match).
  {
    kind: "rebuild",
    description: "Sprint 04: new Arena subjects, board entities and franchise relation types",
    tables: [
      { name: "arena_match", from: "CHECK (subject IN ('media','character','franchise','segment','episode','arc','unit'))", to: "CHECK (subject IN ('media','character','franchise','segment','episode','arc','unit','story_part','moment','game_item','lore'))" },
      { name: "board_entry", from: "CHECK (entity IN ('character','segment','episode','arc','franchise','unit','run'))", to: "CHECK (entity IN ('character','segment','episode','arc','franchise','unit','run','story_part','moment','game_item','lore'))" },
      { name: "media_relation", from: "CHECK (relation IN ('sequel','prequel','spin_off','adaptation','source','remake','reboot','shared_universe','alternate','side_story','related'))", to: "CHECK (relation IN ('sequel','prequel','spin_off','adaptation','source','remake','reboot','shared_universe','alternate','side_story','related','companion','alternate_timeline','user_defined'))" },
    ],
  },
  // 31 — Sprint 04 entertainment depth: anime structure, adaptations, lore, characters, rating
  // laboratory, games, reading, collections, challenges. Additive only: new tables, and new columns
  // with defaults on existing tables. Nothing existing is rewritten.
  `
  -- Sagas, arcs and parts with structured (possibly non-consecutive) ranges. The older 'arc' table
  -- (first_ep/last_ep) is left as it is and read alongside these.
  CREATE TABLE story_part (
    id          INTEGER PRIMARY KEY,
    uid         TEXT NOT NULL UNIQUE,
    media_id    INTEGER REFERENCES media(id) ON DELETE CASCADE,
    franchise_id INTEGER REFERENCES franchise(id) ON DELETE CASCADE,
    parent_id   INTEGER REFERENCES story_part(id) ON DELETE SET NULL,
    kind        TEXT NOT NULL DEFAULT 'arc' CHECK (kind IN ('saga','arc','part','season_arc')),
    name        TEXT NOT NULL,
    position    REAL NOT NULL DEFAULT 0,
    canon       TEXT NOT NULL DEFAULT 'unknown' CHECK (canon IN ('canon','filler','mixed','original','unknown')),
    continuity  TEXT NOT NULL DEFAULT 'main',
    source      TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','provider','import')),
    certainty   TEXT NOT NULL DEFAULT 'exact' CHECK (certainty IN ('exact','approximate','unknown')),
    note        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    CHECK (media_id IS NOT NULL OR franchise_id IS NOT NULL)
  );
  CREATE INDEX story_part_media ON story_part(media_id, position);
  CREATE INDEX story_part_franchise ON story_part(franchise_id, position);
  CREATE TABLE story_part_range (
    id            INTEGER PRIMARY KEY,
    part_id       INTEGER NOT NULL REFERENCES story_part(id) ON DELETE CASCADE,
    from_episode_id INTEGER REFERENCES episode(id) ON DELETE CASCADE,
    to_episode_id   INTEGER REFERENCES episode(id) ON DELETE CASCADE,
    from_unit_id  INTEGER REFERENCES reading_unit(id) ON DELETE CASCADE,
    to_unit_id    INTEGER REFERENCES reading_unit(id) ON DELETE CASCADE,
    position      INTEGER NOT NULL DEFAULT 0,
    CHECK ((from_episode_id IS NOT NULL AND to_episode_id IS NOT NULL) OR (from_unit_id IS NOT NULL AND to_unit_id IS NOT NULL))
  );
  CREATE INDEX story_part_range_part ON story_part_range(part_id, position);

  -- Viewing / reading orders (release, chronological, recommended, canon-only, your own).
  CREATE TABLE viewing_order (
    id           INTEGER PRIMARY KEY,
    uid          TEXT NOT NULL UNIQUE,
    media_id     INTEGER REFERENCES media(id) ON DELETE CASCADE,
    franchise_id INTEGER REFERENCES franchise(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('release','chronological','recommended','canon','custom')),
    source       TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','provider','import')),
    certainty    TEXT NOT NULL DEFAULT 'exact' CHECK (certainty IN ('exact','approximate','unknown')),
    note         TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    CHECK (media_id IS NOT NULL OR franchise_id IS NOT NULL)
  );
  CREATE TABLE viewing_order_item (
    id         INTEGER PRIMARY KEY,
    order_id   INTEGER NOT NULL REFERENCES viewing_order(id) ON DELETE CASCADE,
    position   REAL NOT NULL,
    media_id   INTEGER REFERENCES media(id) ON DELETE CASCADE,
    segment_id INTEGER REFERENCES segment(id) ON DELETE CASCADE,
    episode_id INTEGER REFERENCES episode(id) ON DELETE CASCADE,
    part_id    INTEGER REFERENCES story_part(id) ON DELETE CASCADE,
    unit_id    INTEGER REFERENCES reading_unit(id) ON DELETE CASCADE,
    note       TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX viewing_order_item_order ON viewing_order_item(order_id, position);

  -- Episode metadata classification (with provenance), kept apart from your personal values.
  CREATE TABLE episode_meta (
    episode_id   INTEGER PRIMARY KEY REFERENCES episode(id) ON DELETE CASCADE,
    canon        TEXT NOT NULL DEFAULT 'unknown' CHECK (canon IN ('canon','filler','mixed','original','recap','special','unknown')),
    source       TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','provider','import')),
    source_name  TEXT,
    certainty    TEXT NOT NULL DEFAULT 'exact' CHECK (certainty IN ('exact','approximate','unknown')),
    broadcast_on TEXT,
    updated_at   TEXT NOT NULL
  );
  -- Your own words about an episode.
  CREATE TABLE episode_review (
    episode_id INTEGER PRIMARY KEY REFERENCES episode(id) ON DELETE CASCADE,
    body       TEXT NOT NULL DEFAULT '',
    note       TEXT NOT NULL DEFAULT '',
    spoiler    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  -- Optional per-episode rewatch history (the first watch stays in episode_assessment).
  CREATE TABLE episode_rewatch (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    episode_id INTEGER NOT NULL REFERENCES episode(id) ON DELETE CASCADE,
    watched_on TEXT,
    rating     REAL CHECK (rating IS NULL OR (rating >= 0.5 AND rating <= 5)),
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX episode_rewatch_episode ON episode_rewatch(episode_id);

  -- Anime ↔ manga (or any adaptation ↔ source) mappings. Precision is always explicit.
  CREATE TABLE adaptation_map (
    id              INTEGER PRIMARY KEY,
    uid             TEXT NOT NULL UNIQUE,
    media_id        INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    episode_id      INTEGER REFERENCES episode(id) ON DELETE CASCADE,
    part_id         INTEGER REFERENCES story_part(id) ON DELETE CASCADE,
    source_media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    from_unit_id    INTEGER REFERENCES reading_unit(id) ON DELETE SET NULL,
    to_unit_id      INTEGER REFERENCES reading_unit(id) ON DELETE SET NULL,
    from_label      TEXT,
    to_label        TEXT,
    precision       TEXT NOT NULL DEFAULT 'user' CHECK (precision IN ('exact','approximate','user','unknown')),
    source          TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','provider','import')),
    anime_original  INTEGER NOT NULL DEFAULT 0,
    note            TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    CHECK (media_id <> source_media_id)
  );
  CREATE INDEX adaptation_map_media ON adaptation_map(media_id);
  CREATE INDEX adaptation_map_source ON adaptation_map(source_media_id);

  -- Credits beyond creators: voice actors per character, staff, studios (with provenance).
  CREATE TABLE credit (
    id           INTEGER PRIMARY KEY,
    media_id     INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    character_id INTEGER REFERENCES character(id) ON DELETE CASCADE,
    person       TEXT NOT NULL,
    role         TEXT NOT NULL CHECK (role IN ('studio','director','writer','creator','voice','composer','artist','author','translator','narrator','producer','other')),
    language     TEXT,
    source       TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','provider','import')),
    position     INTEGER NOT NULL DEFAULT 0,
    favorite     INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX credit_media ON credit(media_id, role);
  CREATE INDEX credit_person ON credit(person);
  -- Opening / ending / insert themes: names and your opinion only (no audio).
  CREATE TABLE theme_song (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    media_id   INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    segment_id INTEGER REFERENCES segment(id) ON DELETE SET NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('opening','ending','insert','theme')),
    number     INTEGER,
    title      TEXT NOT NULL,
    artist     TEXT,
    episodes   TEXT,
    rating     REAL CHECK (rating IS NULL OR (rating >= 0.5 AND rating <= 5)),
    favorite   INTEGER NOT NULL DEFAULT 0,
    note       TEXT NOT NULL DEFAULT '',
    source     TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','provider','import')),
    created_at TEXT NOT NULL
  );
  CREATE INDEX theme_song_media ON theme_song(media_id);
  -- Dub/sub and language preferences per title.
  CREATE TABLE media_pref (
    media_id   INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    audio      TEXT CHECK (audio IS NULL OR audio IN ('sub','dub','either','original')),
    languages  TEXT NOT NULL DEFAULT '[]',
    note       TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );

  -- Characters: aliases, versions and structured first appearances (additive columns).
  ALTER TABLE character ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE character ADD COLUMN version_label TEXT;
  ALTER TABLE character ADD COLUMN version_of INTEGER REFERENCES character(id) ON DELETE SET NULL;
  ALTER TABLE character ADD COLUMN franchise_id INTEGER REFERENCES franchise(id) ON DELETE SET NULL;
  ALTER TABLE character_role ADD COLUMN first_segment_id INTEGER REFERENCES segment(id) ON DELETE SET NULL;
  ALTER TABLE character_role ADD COLUMN first_episode_id INTEGER REFERENCES episode(id) ON DELETE SET NULL;
  ALTER TABLE character_role ADD COLUMN first_unit_id INTEGER REFERENCES reading_unit(id) ON DELETE SET NULL;
  ALTER TABLE character_role ADD COLUMN first_certainty TEXT NOT NULL DEFAULT 'unknown';
  ALTER TABLE character_role ADD COLUMN continuity TEXT NOT NULL DEFAULT 'main';
  CREATE TABLE character_relation (
    id           INTEGER PRIMARY KEY,
    character_id INTEGER NOT NULL REFERENCES character(id) ON DELETE CASCADE,
    other_id     INTEGER NOT NULL REFERENCES character(id) ON DELETE CASCADE,
    relation     TEXT NOT NULL,
    media_id     INTEGER REFERENCES media(id) ON DELETE SET NULL,
    reveal_episode_id INTEGER REFERENCES episode(id) ON DELETE SET NULL,
    reveal_unit_id    INTEGER REFERENCES reading_unit(id) ON DELETE SET NULL,
    note         TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    CHECK (character_id <> other_id)
  );
  CREATE INDEX character_relation_char ON character_relation(character_id);

  -- Factions, organizations, locations, powers… and their links to characters and titles.
  CREATE TABLE lore_entity (
    id           INTEGER PRIMARY KEY,
    uid          TEXT NOT NULL UNIQUE,
    franchise_id INTEGER REFERENCES franchise(id) ON DELETE SET NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('faction','organization','team','location','power','item','event','other')),
    name         TEXT NOT NULL,
    aliases      TEXT NOT NULL DEFAULT '[]',
    description  TEXT NOT NULL DEFAULT '',
    image_url    TEXT,
    reveal_media_id   INTEGER REFERENCES media(id) ON DELETE SET NULL,
    reveal_episode_id INTEGER REFERENCES episode(id) ON DELETE SET NULL,
    reveal_unit_id    INTEGER REFERENCES reading_unit(id) ON DELETE SET NULL,
    note         TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  );
  CREATE INDEX lore_entity_franchise ON lore_entity(franchise_id, kind);
  CREATE TABLE lore_link (
    id         INTEGER PRIMARY KEY,
    entity_id  INTEGER NOT NULL REFERENCES lore_entity(id) ON DELETE CASCADE,
    subject    TEXT NOT NULL CHECK (subject IN ('character','media','lore')),
    subject_id INTEGER NOT NULL,
    relation   TEXT NOT NULL DEFAULT 'member',
    reveal_episode_id INTEGER REFERENCES episode(id) ON DELETE SET NULL,
    reveal_unit_id    INTEGER REFERENCES reading_unit(id) ON DELETE SET NULL,
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (entity_id, subject, subject_id, relation)
  );
  CREATE INDEX lore_link_subject ON lore_link(subject, subject_id);

  -- Rating laboratory: any subject can be rated overall and by criteria; templates and history.
  ALTER TABLE rating_criterion ADD COLUMN description TEXT NOT NULL DEFAULT '';
  CREATE TABLE subject_rating (
    subject    TEXT NOT NULL CHECK (subject IN ('segment','story_part','arc','unit','character','moment','franchise','game_item','theme_song','lore')),
    subject_id INTEGER NOT NULL,
    rating     REAL CHECK (rating IS NULL OR (rating >= 0.5 AND rating <= 5)),
    review     TEXT NOT NULL DEFAULT '',
    favorite   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (subject, subject_id)
  );
  CREATE TABLE subject_score (
    subject    TEXT NOT NULL,
    subject_id INTEGER NOT NULL,
    criterion  TEXT NOT NULL,
    score      REAL NOT NULL CHECK (score >= 0.5 AND score <= 5),
    note       TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (subject, subject_id, criterion)
  );
  CREATE TABLE rating_template (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    name       TEXT NOT NULL,
    subject    TEXT NOT NULL DEFAULT 'media',
    kinds      TEXT NOT NULL DEFAULT '[]',
    criteria   TEXT NOT NULL DEFAULT '[]',
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  -- Append-only opinion history, recorded from now on (never back-filled or invented).
  CREATE TABLE rating_history (
    id          INTEGER PRIMARY KEY,
    subject     TEXT NOT NULL,
    subject_id  INTEGER NOT NULL,
    criterion   TEXT,
    score       REAL CHECK (score IS NULL OR (score >= 0.5 AND score <= 5)),
    context     TEXT NOT NULL DEFAULT 'update' CHECK (context IN ('first','rewatch','revisit','update')),
    recorded_at TEXT NOT NULL,
    note        TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX rating_history_subject ON rating_history(subject, subject_id, recorded_at);

  -- Games: quests, missions, bosses, achievements, DLC, endings, routes (typed checklist items).
  CREATE TABLE game_item (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    media_id   INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    run_id     INTEGER REFERENCES run(id) ON DELETE SET NULL,
    parent_id  INTEGER REFERENCES game_item(id) ON DELETE SET NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('quest','mission','chapter','boss','achievement','dlc','ending','route','mod','collectible','other')),
    title      TEXT NOT NULL,
    position   REAL NOT NULL DEFAULT 0,
    optional   INTEGER NOT NULL DEFAULT 0,
    state      TEXT NOT NULL DEFAULT 'todo' CHECK (state IN ('todo','doing','done','skipped')),
    done_at    TEXT,
    spoiler    INTEGER NOT NULL DEFAULT 0,
    note       TEXT NOT NULL DEFAULT '',
    source     TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','provider','import')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX game_item_media ON game_item(media_id, kind, position);
  -- Per-playthrough detail, kept separate: completion %, recorded time and achievements never mix.
  CREATE TABLE run_detail (
    run_id             INTEGER PRIMARY KEY REFERENCES run(id) ON DELETE CASCADE,
    difficulty         TEXT,
    mode               TEXT CHECK (mode IS NULL OR mode IN ('story','main','completionist','competitive','sandbox','coop','other')),
    main_status        TEXT CHECK (main_status IS NULL OR main_status IN ('not_started','in_progress','finished','abandoned')),
    optional_percent   REAL CHECK (optional_percent IS NULL OR (optional_percent >= 0 AND optional_percent <= 100)),
    achievements_done  INTEGER CHECK (achievements_done IS NULL OR achievements_done >= 0),
    achievements_total INTEGER CHECK (achievements_total IS NULL OR achievements_total >= 0),
    ending             TEXT,
    platform           TEXT,
    mods               TEXT NOT NULL DEFAULT '',
    updated_at         TEXT NOT NULL
  );
  -- Subtypes that reuse an existing kind's tracking (audiobook, light novel, webtoon, visual novel,
  -- western animation, documentary, podcast, live events…) and a tracking template for games.
  ALTER TABLE media_detail ADD COLUMN subtype TEXT;
  ALTER TABLE media_detail ADD COLUMN track_template TEXT;

  -- Collection room: condition, price, dates, wishlist and collector's flags on ownership records.
  ALTER TABLE media_access ADD COLUMN condition TEXT;
  ALTER TABLE media_access ADD COLUMN price_cents INTEGER;
  ALTER TABLE media_access ADD COLUMN currency TEXT;
  ALTER TABLE media_access ADD COLUMN acquired_on TEXT;
  ALTER TABLE media_access ADD COLUMN wishlist INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE media_access ADD COLUMN collector INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE media_access ADD COLUMN shelf TEXT;

  -- Challenges extend the existing goals (one system). Old goals keep working unchanged.
  ALTER TABLE goal ADD COLUMN title TEXT;
  ALTER TABLE goal ADD COLUMN kind TEXT NOT NULL DEFAULT 'metric';
  ALTER TABLE goal ADD COLUMN ref TEXT;
  ALTER TABLE goal ADD COLUMN starts_on TEXT;
  ALTER TABLE goal ADD COLUMN ends_on TEXT;
  ALTER TABLE goal ADD COLUMN completed_at TEXT;
  ALTER TABLE goal ADD COLUMN archived_at TEXT;
  ALTER TABLE goal ADD COLUMN note TEXT NOT NULL DEFAULT '';
  `,
  // 32 — Sprint 04 memory and knowledge: moments, memories, wiki, hall of fame, awards, search
  // index (derived), recovery metadata. Additive only.
  `
  CREATE TABLE moment (
    id           INTEGER PRIMARY KEY,
    uid          TEXT NOT NULL UNIQUE,
    media_id     INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    segment_id   INTEGER REFERENCES segment(id) ON DELETE SET NULL,
    episode_id   INTEGER REFERENCES episode(id) ON DELETE SET NULL,
    unit_id      INTEGER REFERENCES reading_unit(id) ON DELETE SET NULL,
    part_id      INTEGER REFERENCES story_part(id) ON DELETE SET NULL,
    game_item_id INTEGER REFERENCES game_item(id) ON DELETE SET NULL,
    position_label TEXT,
    timestamp_sec  INTEGER CHECK (timestamp_sec IS NULL OR timestamp_sec >= 0),
    kind         TEXT NOT NULL DEFAULT 'moment' CHECK (kind IN ('moment','fight','emotional','introduction','twist','finale','quote','mission','boss','milestone','ending','other')),
    title        TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    quote        TEXT,
    rating       REAL CHECK (rating IS NULL OR (rating >= 0.5 AND rating <= 5)),
    favorite     INTEGER NOT NULL DEFAULT 0,
    spoiler      TEXT NOT NULL DEFAULT 'auto' CHECK (spoiler IN ('none','auto','minor','major')),
    tags         TEXT NOT NULL DEFAULT '[]',
    link_url     TEXT,
    note         TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  );
  CREATE INDEX moment_media ON moment(media_id, created_at);
  CREATE TABLE moment_character (
    moment_id    INTEGER NOT NULL REFERENCES moment(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES character(id) ON DELETE CASCADE,
    PRIMARY KEY (moment_id, character_id)
  );
  CREATE TABLE moment_list (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    name       TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE moment_list_item (
    list_id   INTEGER NOT NULL REFERENCES moment_list(id) ON DELETE CASCADE,
    moment_id INTEGER NOT NULL REFERENCES moment(id) ON DELETE CASCADE,
    position  INTEGER NOT NULL,
    PRIMARY KEY (list_id, moment_id)
  );

  -- Memories you write. Dates may be exact, approximate, a range, or absent: never invented.
  CREATE TABLE memory (
    id             INTEGER PRIMARY KEY,
    uid            TEXT NOT NULL UNIQUE,
    title          TEXT NOT NULL,
    body           TEXT NOT NULL DEFAULT '',
    kind           TEXT NOT NULL DEFAULT 'memory' CHECK (kind IN ('memory','cinema','convention','live','vacation','first','nostalgia','opinion','milestone','shared','other')),
    date_precision TEXT NOT NULL DEFAULT 'none' CHECK (date_precision IN ('day','month','year','range','approximate','none')),
    on_day         TEXT,
    to_day         TEXT,
    place          TEXT,
    favorite       INTEGER NOT NULL DEFAULT 0,
    share_ash      INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
  );
  CREATE INDEX memory_day ON memory(on_day);
  CREATE TABLE memory_link (
    memory_id  INTEGER NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
    subject    TEXT NOT NULL CHECK (subject IN ('media','moment','person','franchise','character','plan','session','space','lore')),
    subject_id INTEGER NOT NULL,
    PRIMARY KEY (memory_id, subject, subject_id)
  );
  CREATE INDEX memory_link_subject ON memory_link(subject, subject_id);

  -- Personal wiki: notes with entity links, backlinks (derived from wiki_link) and history.
  CREATE TABLE wiki_note (
    id           INTEGER PRIMARY KEY,
    uid          TEXT NOT NULL UNIQUE,
    slug         TEXT NOT NULL UNIQUE,
    title        TEXT NOT NULL,
    body         TEXT NOT NULL DEFAULT '',
    kind         TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note','lore','theory','interpretation','review','research','timeline')),
    verification TEXT NOT NULL DEFAULT 'personal' CHECK (verification IN ('personal','theory','external')),
    subject      TEXT,
    subject_id   INTEGER,
    reveal_media_id   INTEGER REFERENCES media(id) ON DELETE SET NULL,
    reveal_episode_id INTEGER REFERENCES episode(id) ON DELETE SET NULL,
    reveal_unit_id    INTEGER REFERENCES reading_unit(id) ON DELETE SET NULL,
    tags         TEXT NOT NULL DEFAULT '[]',
    business_relevant INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  );
  CREATE INDEX wiki_note_subject ON wiki_note(subject, subject_id);
  CREATE TABLE wiki_link (
    note_id    INTEGER NOT NULL REFERENCES wiki_note(id) ON DELETE CASCADE,
    subject    TEXT NOT NULL,
    subject_id INTEGER NOT NULL,
    PRIMARY KEY (note_id, subject, subject_id)
  );
  CREATE INDEX wiki_link_target ON wiki_link(subject, subject_id);
  CREATE TABLE wiki_revision (
    id       INTEGER PRIMARY KEY,
    note_id  INTEGER NOT NULL REFERENCES wiki_note(id) ON DELETE CASCADE,
    title    TEXT NOT NULL,
    body     TEXT NOT NULL,
    saved_at TEXT NOT NULL
  );
  CREATE INDEX wiki_revision_note ON wiki_revision(note_id, saved_at);

  -- Hall of Fame: hand-picked, never replaced by algorithms.
  CREATE TABLE hall_of_fame (
    id          INTEGER PRIMARY KEY,
    uid         TEXT NOT NULL UNIQUE,
    category    TEXT NOT NULL,
    subject     TEXT NOT NULL,
    subject_id  INTEGER NOT NULL,
    position    REAL NOT NULL DEFAULT 0,
    note        TEXT NOT NULL DEFAULT '',
    inducted_on TEXT,
    created_at  TEXT NOT NULL,
    UNIQUE (category, subject, subject_id)
  );
  -- Specular Awards: ceremonies, categories, nominees; winners are chosen by you.
  CREATE TABLE award_ceremony (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    name       TEXT NOT NULL,
    year       INTEGER,
    from_day   TEXT,
    to_day     TEXT,
    status     TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','final')),
    note       TEXT NOT NULL DEFAULT '',
    finalized_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE award_category (
    id          INTEGER PRIMARY KEY,
    ceremony_id INTEGER NOT NULL REFERENCES award_ceremony(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    subject     TEXT NOT NULL DEFAULT 'media',
    kinds       TEXT NOT NULL DEFAULT '[]',
    position    INTEGER NOT NULL DEFAULT 0,
    note        TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX award_category_ceremony ON award_category(ceremony_id, position);
  CREATE TABLE award_nominee (
    id          INTEGER PRIMARY KEY,
    category_id INTEGER NOT NULL REFERENCES award_category(id) ON DELETE CASCADE,
    subject     TEXT NOT NULL,
    subject_id  INTEGER NOT NULL,
    status      TEXT NOT NULL DEFAULT 'nominee' CHECK (status IN ('nominee','shortlist','winner','honorable')),
    position    INTEGER NOT NULL DEFAULT 0,
    note        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    UNIQUE (category_id, subject, subject_id)
  );

  -- Recovery history: what each undo snapshot was, so "Recently deleted" can list it.
  ALTER TABLE undo_entry ADD COLUMN entity TEXT;
  ALTER TABLE undo_entry ADD COLUMN entity_id INTEGER;
  ALTER TABLE undo_entry ADD COLUMN expires_at TEXT;

  -- Global search index: DERIVED from your records, rebuildable at any time, never a source of truth.
  CREATE VIRTUAL TABLE search_index USING fts5(kind UNINDEXED, ref UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2');

  -- Metadata review: suggestions you dismissed (so they don't come back).
  CREATE TABLE review_dismissal (
    key          TEXT PRIMARY KEY,
    dismissed_at TEXT NOT NULL
  );
  `,
  // 33 — Sprint 04 devices and connections: offline sync receipts, passkeys, web push, external
  // import batches, the Ecosystem Bridge. Additive only.
  `
  -- Offline changes replayed by a device: one receipt per operation id makes replays idempotent.
  CREATE TABLE sync_receipt (
    op_id       TEXT PRIMARY KEY,
    device_id   TEXT NOT NULL,
    action      TEXT NOT NULL,
    args_hash   TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('applied','conflict','rejected')),
    result      TEXT,
    received_at TEXT NOT NULL
  );
  CREATE INDEX sync_receipt_device ON sync_receipt(device_id, received_at);
  -- Passkeys (WebAuthn). Public keys only; the password sign-in remains.
  CREATE TABLE passkey (
    id            INTEGER PRIMARY KEY,
    credential_id TEXT NOT NULL UNIQUE,
    public_key    TEXT NOT NULL,
    counter       INTEGER NOT NULL DEFAULT 0,
    transports    TEXT NOT NULL DEFAULT '[]',
    name          TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    last_used_at  TEXT,
    revoked_at    TEXT
  );
  CREATE TABLE webauthn_challenge (
    id         TEXT PRIMARY KEY,
    challenge  TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('register','authenticate')),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE push_subscription (
    id         INTEGER PRIMARY KEY,
    endpoint   TEXT NOT NULL UNIQUE,
    keys       TEXT NOT NULL,
    label      TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    revoked_at TEXT
  );

  -- External imports: each file/sync is a batch with a dry run, field decisions and a rollback.
  CREATE TABLE import_batch (
    id             INTEGER PRIMARY KEY,
    uid            TEXT NOT NULL UNIQUE,
    source         TEXT NOT NULL,
    label          TEXT NOT NULL DEFAULT '',
    status         TEXT NOT NULL DEFAULT 'preview' CHECK (status IN ('preview','applied','rolled_back','failed')),
    summary        TEXT NOT NULL DEFAULT '{}',
    undo_token     TEXT,
    created_at     TEXT NOT NULL,
    applied_at     TEXT,
    rolled_back_at TEXT
  );
  ALTER TABLE import_record ADD COLUMN batch_id INTEGER REFERENCES import_batch(id) ON DELETE SET NULL;
  ALTER TABLE import_record ADD COLUMN fields TEXT;

  -- Ecosystem Bridge (provisional protocol, see docs/sprint04/ECOSYSTEM_BRIDGE_SPEC.md).
  CREATE TABLE bridge_connection (
    id               INTEGER PRIMARY KEY,
    uid              TEXT NOT NULL UNIQUE,
    app              TEXT NOT NULL CHECK (app IN ('ash_hq','specular_hq','mock')),
    label            TEXT NOT NULL,
    base_url         TEXT,
    status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','paused','revoked')),
    protocol_version TEXT,
    inbound_token_hash TEXT,
    outbound_token_enc TEXT,
    token_expires_at TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    revoked_at       TEXT
  );
  CREATE TABLE bridge_scope (
    connection_id INTEGER NOT NULL REFERENCES bridge_connection(id) ON DELETE CASCADE,
    scope         TEXT NOT NULL,
    direction     TEXT NOT NULL CHECK (direction IN ('export','import')),
    granted_at    TEXT NOT NULL,
    revoked_at    TEXT,
    PRIMARY KEY (connection_id, scope, direction)
  );
  CREATE TABLE bridge_event (
    id            INTEGER PRIMARY KEY,
    event_id      TEXT NOT NULL UNIQUE,
    connection_id INTEGER REFERENCES bridge_connection(id) ON DELETE SET NULL,
    direction     TEXT NOT NULL CHECK (direction IN ('out','in')),
    type          TEXT NOT NULL,
    resource      TEXT NOT NULL,
    resource_id   TEXT NOT NULL,
    origin_app    TEXT NOT NULL,
    lineage       TEXT NOT NULL DEFAULT '[]',
    payload       TEXT,
    payload_hash  TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','applied','skipped','failed','conflict')),
    error         TEXT,
    attempts      INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    processed_at  TEXT
  );
  CREATE INDEX bridge_event_conn ON bridge_event(connection_id, direction, created_at);
  CREATE TABLE bridge_cursor (
    connection_id INTEGER NOT NULL REFERENCES bridge_connection(id) ON DELETE CASCADE,
    stream        TEXT NOT NULL,
    cursor        TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (connection_id, stream)
  );
  -- Imported copies from other apps: separate from your own records, with origin and version.
  CREATE TABLE bridge_record (
    id            INTEGER PRIMARY KEY,
    connection_id INTEGER REFERENCES bridge_connection(id) ON DELETE SET NULL,
    origin_app    TEXT NOT NULL,
    origin_id     TEXT NOT NULL,
    kind          TEXT NOT NULL,
    data          TEXT NOT NULL,
    version       TEXT NOT NULL,
    received_at   TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    deleted_at    TEXT,
    UNIQUE (origin_app, origin_id, kind)
  );
  CREATE TABLE bridge_nonce (
    nonce   TEXT PRIMARY KEY,
    seen_at TEXT NOT NULL
  );
  `,  // 34 — Sprint 05: outgoing bridge events get explicit acknowledgement outcomes and can be
  // cancelled or suspended when a permission is withdrawn (verified rebuild; every row must match).
  {
    kind: "rebuild",
    description: "Sprint 05: bridge event outcomes (acknowledged, rejected, already applied, cancelled, suspended)",
    tables: [
      { name: "bridge_event", from: "CHECK (status IN ('pending','delivered','applied','skipped','failed','conflict'))", to: "CHECK (status IN ('pending','delivered','applied','skipped','failed','conflict','acknowledged','rejected','already_applied','cancelled','suspended'))" },
    ],
  },
  // 35 — Sprint 05: Time Machine history, rating intelligence, drafts and tournaments, journal,
  // profile and sharing, bridge reliability, offline-sync resolution, library health.
  // Additive only: new tables, and new columns with defaults. Nothing existing is rewritten.
  `
  -- Offline sync: a conflicted or rejected op stays that way until you resolve it.
  ALTER TABLE sync_receipt ADD COLUMN resolved_at TEXT;
  ALTER TABLE sync_receipt ADD COLUMN resolution TEXT;
  ALTER TABLE sync_receipt ADD COLUMN media_id INTEGER;

  -- Time Machine: an append-only record of changes from now on. Nothing before Sprint 05 is
  -- invented; history before this point shows as "not recorded".
  CREATE TABLE history_event (
    id          INTEGER PRIMARY KEY,
    uid         TEXT NOT NULL UNIQUE,
    occurred_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    kind        TEXT NOT NULL,
    subject     TEXT NOT NULL,
    subject_id  INTEGER,
    media_id    INTEGER,
    before_json TEXT,
    after_json  TEXT,
    source      TEXT NOT NULL DEFAULT 'recorded' CHECK (source IN ('recorded','correction','retrospective','import','sync')),
    note        TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX history_event_time ON history_event(occurred_at);
  CREATE INDEX history_event_subject ON history_event(subject, subject_id, occurred_at);
  CREATE INDEX history_event_media ON history_event(media_id, occurred_at);
  -- A snapshot of what was true when it was taken (favourites, top ranks, taste), never backfilled.
  CREATE TABLE taste_snapshot (
    id         INTEGER PRIMARY KEY,
    period_key TEXT NOT NULL UNIQUE,
    taken_at   TEXT NOT NULL,
    data       TEXT NOT NULL
  );

  -- Rating intelligence: external audience ratings with provider, scale, date and provenance.
  CREATE TABLE external_rating (
    id           INTEGER PRIMARY KEY,
    media_id     INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    provider     TEXT NOT NULL,
    value        REAL NOT NULL,
    scale_max    REAL NOT NULL,
    votes        INTEGER,
    retrieved_at TEXT NOT NULL,
    provenance   TEXT NOT NULL DEFAULT 'live' CHECK (provenance IN ('live','file','fixture','mock')),
    UNIQUE (media_id, provider)
  );
  -- Your own reflections on how an opinion changed (nostalgia, rewatch), in your words.
  CREATE TABLE rating_reflection (
    id         INTEGER PRIMARY KEY,
    uid        TEXT NOT NULL UNIQUE,
    media_id   INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    tags       TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  -- Fantasy drafts.
  CREATE TABLE draft (
    id          INTEGER PRIMARY KEY,
    uid         TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    pool        TEXT NOT NULL DEFAULT 'character',
    rules       TEXT NOT NULL DEFAULT '{}',
    rounds      INTEGER NOT NULL DEFAULT 5 CHECK (rounds BETWEEN 1 AND 50),
    order_mode  TEXT NOT NULL DEFAULT 'snake' CHECK (order_mode IN ('snake','linear')),
    budget      INTEGER,
    status      TEXT NOT NULL DEFAULT 'setup' CHECK (status IN ('setup','drafting','complete')),
    copied_from INTEGER REFERENCES draft(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    deleted_at  TEXT
  );
  CREATE TABLE draft_participant (
    id         INTEGER PRIMARY KEY,
    draft_id   INTEGER NOT NULL REFERENCES draft(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    position   INTEGER NOT NULL,
    is_owner   INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE draft_pick (
    id             INTEGER PRIMARY KEY,
    draft_id       INTEGER NOT NULL REFERENCES draft(id) ON DELETE CASCADE,
    participant_id INTEGER NOT NULL REFERENCES draft_participant(id) ON DELETE CASCADE,
    pick_no        INTEGER NOT NULL,
    entity         TEXT NOT NULL CHECK (entity IN ('media','character','franchise','faction','custom')),
    entity_id      INTEGER,
    custom_label   TEXT,
    slot           TEXT,
    cost           INTEGER,
    created_at     TEXT NOT NULL,
    UNIQUE (draft_id, pick_no)
  );

  -- Tournaments. Results never change your ratings, rankings or Awards.
  CREATE TABLE tournament (
    id           INTEGER PRIMARY KEY,
    uid          TEXT NOT NULL UNIQUE,
    name         TEXT NOT NULL,
    entrant_kind TEXT NOT NULL DEFAULT 'mixed',
    format       TEXT NOT NULL DEFAULT 'single' CHECK (format IN ('single','groups')),
    seeding      TEXT NOT NULL DEFAULT 'manual' CHECK (seeding IN ('manual','random')),
    status       TEXT NOT NULL DEFAULT 'setup' CHECK (status IN ('setup','active','complete')),
    draft_id     INTEGER REFERENCES draft(id) ON DELETE SET NULL,
    rules        TEXT NOT NULL DEFAULT '{}',
    champion_id  INTEGER,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    completed_at TEXT,
    deleted_at   TEXT
  );
  CREATE TABLE tournament_entrant (
    id            INTEGER PRIMARY KEY,
    tournament_id INTEGER NOT NULL REFERENCES tournament(id) ON DELETE CASCADE,
    seed          INTEGER NOT NULL,
    entity        TEXT NOT NULL CHECK (entity IN ('media','character','franchise','faction','custom')),
    entity_id     INTEGER,
    custom_label  TEXT,
    group_label   TEXT
  );
  CREATE TABLE tournament_match (
    id            INTEGER PRIMARY KEY,
    tournament_id INTEGER NOT NULL REFERENCES tournament(id) ON DELETE CASCADE,
    stage         TEXT NOT NULL DEFAULT 'bracket',
    round         INTEGER NOT NULL,
    slot          INTEGER NOT NULL,
    a_id          INTEGER REFERENCES tournament_entrant(id) ON DELETE SET NULL,
    b_id          INTEGER REFERENCES tournament_entrant(id) ON DELETE SET NULL,
    winner_id     INTEGER REFERENCES tournament_entrant(id) ON DELETE SET NULL,
    tiebreak      TEXT,
    note          TEXT NOT NULL DEFAULT '',
    decided_at    TEXT,
    UNIQUE (tournament_id, stage, round, slot)
  );
  -- Every pick, undo and correction, so history survives undo.
  CREATE TABLE tournament_log (
    id            INTEGER PRIMARY KEY,
    tournament_id INTEGER NOT NULL REFERENCES tournament(id) ON DELETE CASCADE,
    match_id      INTEGER,
    action        TEXT NOT NULL CHECK (action IN ('pick','undo','correct','seed','complete','reopen')),
    winner_id     INTEGER,
    detail        TEXT NOT NULL DEFAULT '{}',
    at            TEXT NOT NULL
  );
  -- Character matchups: every factor is labelled documented / your rating / assumption / speculation.
  CREATE TABLE matchup (
    id              INTEGER PRIMARY KEY,
    uid             TEXT NOT NULL UNIQUE,
    title           TEXT NOT NULL,
    a_character_id  INTEGER REFERENCES character(id) ON DELETE SET NULL,
    b_character_id  INTEGER REFERENCES character(id) ON DELETE SET NULL,
    a_version       TEXT NOT NULL DEFAULT '',
    b_version       TEXT NOT NULL DEFAULT '',
    conditions      TEXT NOT NULL DEFAULT '',
    factors         TEXT NOT NULL DEFAULT '[]',
    conclusion      TEXT NOT NULL DEFAULT '',
    winner          TEXT CHECK (winner IN ('a','b','draw','undecided')),
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    deleted_at      TEXT
  );

  -- Entertainment Journal: chronological reflections. Private unless an excerpt is approved.
  CREATE TABLE journal_entry (
    id             INTEGER PRIMARY KEY,
    uid            TEXT NOT NULL UNIQUE,
    title          TEXT NOT NULL DEFAULT '',
    body           TEXT NOT NULL DEFAULT '',
    entry_date     TEXT,
    date_precision TEXT NOT NULL DEFAULT 'day' CHECK (date_precision IN ('day','month','year','approximate','unknown')),
    moods          TEXT NOT NULL DEFAULT '[]',
    favourite      INTEGER NOT NULL DEFAULT 0,
    share_excerpt  TEXT,
    share_approved_at TEXT,
    prompt_key     TEXT,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    deleted_at     TEXT
  );
  CREATE INDEX journal_entry_date ON journal_entry(entry_date);
  CREATE TABLE journal_link (
    entry_id   INTEGER NOT NULL REFERENCES journal_entry(id) ON DELETE CASCADE,
    subject    TEXT NOT NULL CHECK (subject IN ('media','franchise','character','moment','memory','wiki','review','award','ranking','tournament','draft')),
    subject_id INTEGER NOT NULL,
    PRIMARY KEY (entry_id, subject, subject_id)
  );
  CREATE INDEX journal_link_subject ON journal_link(subject, subject_id);
  CREATE TABLE journal_revision (
    id       INTEGER PRIMARY KEY,
    entry_id INTEGER NOT NULL REFERENCES journal_entry(id) ON DELETE CASCADE,
    title    TEXT NOT NULL,
    body     TEXT NOT NULL,
    saved_at TEXT NOT NULL
  );
  CREATE TABLE journal_attachment (
    id         INTEGER PRIMARY KEY,
    entry_id   INTEGER NOT NULL REFERENCES journal_entry(id) ON DELETE CASCADE,
    url        TEXT NOT NULL,
    caption    TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE TABLE journal_prompt_dismissal (
    prompt_key   TEXT PRIMARY KEY,
    dismissed_at TEXT NOT NULL
  );

  -- Entertainment Profile (one, yours). Sharing is off until you turn it on.
  CREATE TABLE profile (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    display_name TEXT NOT NULL DEFAULT '',
    bio          TEXT NOT NULL DEFAULT '',
    avatar_url   TEXT,
    banner_url   TEXT,
    accent       TEXT,
    sections     TEXT NOT NULL DEFAULT '[]',
    visibility   TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','unlisted','public')),
    allow_index  INTEGER NOT NULL DEFAULT 0,
    updated_at   TEXT NOT NULL
  );
  CREATE TABLE profile_item (
    id        INTEGER PRIMARY KEY,
    section   TEXT NOT NULL,
    entity    TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    position  INTEGER NOT NULL DEFAULT 0,
    UNIQUE (section, entity, entity_id)
  );
  -- Unlisted links: only a hash of the token is stored; revoking is immediate.
  CREATE TABLE profile_link (
    id             INTEGER PRIMARY KEY,
    token_hash     TEXT NOT NULL UNIQUE,
    label          TEXT NOT NULL DEFAULT '',
    created_at     TEXT NOT NULL,
    revoked_at     TEXT,
    last_viewed_at TEXT
  );

  -- Bridge reliability: a durable change log so edits to old records sync, plus delivery details.
  CREATE TABLE bridge_change (
    seq         INTEGER PRIMARY KEY AUTOINCREMENT,
    resource    TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    op          TEXT NOT NULL CHECK (op IN ('upsert','delete','reorder')),
    changed_at  TEXT NOT NULL
  );
  CREATE INDEX bridge_change_resource ON bridge_change(resource, seq);
  ALTER TABLE bridge_event ADD COLUMN scope TEXT;
  ALTER TABLE bridge_event ADD COLUMN ack TEXT;
  ALTER TABLE bridge_event ADD COLUMN next_attempt_at TEXT;
  ALTER TABLE bridge_connection ADD COLUMN allowed_host TEXT;
  ALTER TABLE bridge_connection ADD COLUMN retention TEXT NOT NULL DEFAULT 'keep' CHECK (retention IN ('keep','hide','delete'));
  ALTER TABLE bridge_connection ADD COLUMN last_sync_at TEXT;
  ALTER TABLE bridge_connection ADD COLUMN last_error TEXT;
  ALTER TABLE bridge_cursor ADD COLUMN snapshot_complete INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE bridge_record ADD COLUMN scope TEXT;
  ALTER TABLE bridge_record ADD COLUMN authorized INTEGER NOT NULL DEFAULT 1;

  -- Library health: checks you've reviewed and dismissed (nothing is deleted automatically).
  CREATE TABLE health_dismissal (
    check_key    TEXT NOT NULL,
    subject_id   TEXT NOT NULL,
    dismissed_at TEXT NOT NULL,
    note         TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (check_key, subject_id)
  );
  `,
  // 36 — Voice notes: what you said (transcript, optional audio), where you said it, and which of the
  // suggested updates you approved or dismissed. Additive only: no existing table changes.
  `
  CREATE TABLE voice_note (
    id                INTEGER PRIMARY KEY,
    uid               TEXT NOT NULL UNIQUE,
    mode              TEXT NOT NULL DEFAULT 'note' CHECK (mode IN ('note','review','recap')),
    transcript        TEXT NOT NULL DEFAULT '',
    transcript_source TEXT NOT NULL DEFAULT 'device' CHECK (transcript_source IN ('device','typed','edited')),
    summary           TEXT NOT NULL DEFAULT '',
    duration_ms       INTEGER,
    language          TEXT,
    context_path      TEXT,
    media_id          INTEGER REFERENCES media(id) ON DELETE SET NULL,
    spoiler           INTEGER NOT NULL DEFAULT 0,
    audio_url         TEXT,
    audio_mime        TEXT,
    audio_bytes       INTEGER,
    analysis          TEXT NOT NULL DEFAULT '{}',
    decisions         TEXT NOT NULL DEFAULT '{}',
    recorded_at       TEXT NOT NULL,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
  );
  CREATE INDEX voice_note_recorded ON voice_note(recorded_at);
  CREATE INDEX voice_note_media ON voice_note(media_id);
  CREATE TABLE voice_note_link (
    note_id  INTEGER NOT NULL REFERENCES voice_note(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    PRIMARY KEY (note_id, media_id)
  );
  CREATE INDEX voice_note_link_media ON voice_note_link(media_id);
  `,
];

/** Whether the database was created just now (no earlier data), per connection. */
export const freshDatabases = new WeakSet<DB>();

const MAX_AUTO_SNAPSHOTS = 5;

/** Snapshots taken before a schema update are kept forever: they are recovery points. */
const isPermanentSnapshot = (f: string) => f.includes("before-schema") || f.includes("-permanent-");

/**
 * A consistent copy of the whole database, written synchronously (VACUUM INTO).
 * Older automatic copies are pruned to the newest few, but only after the new copy exists,
 * and never the permanent pre-update ones. Manual copies are never touched.
 */
export function snapshotSync(db: DB, file: string, label: string): string | null {
  if (file === ":memory:") return null;
  const dir = ensureDir(path.join(path.dirname(path.resolve(file)), "backups"));
  const out = path.join(dir, `watch-${new Date().toISOString().replace(/[:.]/g, "-")}-auto-${label}.db`);
  try {
    db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
  } catch (e) {
    fs.rmSync(out, { force: true }); // never leave a half-written copy taking up space
    throw e;
  }
  // Only a verified copy counts; older copies are pruned only after this one has proved complete.
  verifySnapshot(db, out);
  const autos = fs.readdirSync(dir).filter((f) => f.includes("-auto-") && !isPermanentSnapshot(f)).sort();
  for (const old of autos.slice(0, Math.max(0, autos.length - MAX_AUTO_SNAPSHOTS))) fs.rmSync(path.join(dir, old), { force: true });
  return out;
}

const tableNames = (db: DB) =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]).map((r) => r.name);

/** Table, index, trigger and view definitions (the schema a restore would bring back). */
const schemaOf = (d: DB) =>
  (d.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`).all() as { type: string; name: string; tbl_name: string; sql: string | null }[])
    .map((r) => `${r.type}|${r.name}|${r.tbl_name}|${(r.sql ?? "").replace(/\s+/g, " ").trim()}`)
    .join("\n");

/**
 * Open a snapshot read-only and check it really is an exact copy: integrity ok, no foreign-key
 * violations, same schema version, the same schema (tables, columns, indexes, triggers), and
 * every table's content identical row by row in primary-key order (so ids and every value match,
 * not just counts). Throws (and deletes the copy) if not.
 */
export function verifySnapshot(db: DB, snapshot: string): void {
  let copy: DB | null = null;
  try {
    copy = new Database(snapshot, { readonly: true, fileMustExist: true });
    const integrity = copy.pragma("integrity_check", { simple: true });
    if (integrity !== "ok") throw new Error(`integrity check: ${integrity}`);
    const v = (d: DB) => (d.prepare(`SELECT version FROM schema_version`).get() as { version: number } | undefined)?.version;
    if (v(copy) !== v(db)) throw new Error(`schema version ${v(copy)} ≠ ${v(db)}`);
    const a = tableNames(db), b = tableNames(copy);
    if (a.join() !== b.join()) throw new Error("table list differs");
    if (schemaOf(db) !== schemaOf(copy)) throw new Error("schema (columns, indexes or triggers) differs");
    const fk = copy.pragma("foreign_key_check") as unknown[];
    if (fk.length) throw new Error(`${fk.length} foreign-key violations in the copy`);
    const da = tableDigests(db), dc = tableDigests(copy);
    for (const t of a) if (da.get(t) !== dc.get(t)) throw new Error(`table ${t}: contents differ (library ${da.get(t)?.split(":")[0]} rows, copy ${dc.get(t)?.split(":")[0]})`);
  } catch (e) {
    copy?.close();
    copy = null;
    fs.rmSync(snapshot, { force: true });
    throw new Error(`The backup copy failed verification (${(e as Error).message}).`);
  } finally {
    copy?.close();
  }
}

/** Row count and an exact content hash of every table (primary-key order). */
function tableDigests(db: DB): Map<string, string> {
  const out = new Map<string, string>();
  for (const name of tableNames(db)) {
    const cols = db.prepare(`PRAGMA table_info("${name}")`).all() as { name: string; pk: number }[];
    const pk = cols.filter((c) => c.pk > 0).sort((x, y) => x.pk - y.pk).map((c) => `"${c.name}"`);
    const order = pk.length ? pk.join(", ") : "rowid";
    const h = crypto.createHash("sha256");
    let rows = 0;
    for (const r of db.prepare(`SELECT * FROM "${name}" ORDER BY ${order}`).iterate()) {
      h.update(JSON.stringify(r, (_k, x) => (typeof x === "bigint" ? x.toString() : Buffer.isBuffer(x) ? x.toString("base64") : x)));
      h.update("\n");
      rows++;
    }
    out.set(name, `${rows}:${h.digest("hex")}`);
  }
  return out;
}

const indexesOf = (db: DB, table: string) =>
  db.prepare(`SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY name`).all(table) as { type: string; name: string; sql: string }[];

/** SQLite's documented 12-step table change, for one table. Caller: foreign keys off, in a transaction. */
function rebuildTable(db: DB, name: string, from: string, to: string) {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) as { sql: string } | undefined;
  if (!row) throw new Error(`No table ${name} to rebuild.`);
  if (row.sql.includes(to)) return; // already in the new form
  if (!row.sql.includes(from)) throw new Error(`Rebuild of ${name}: the expected definition wasn't found, so nothing was changed.`);
  const next = row.sql.replace(from, to);
  const tmp = `${name}__rebuild`;
  const createTmp = next.replace(/^CREATE TABLE\s+("?)[A-Za-z_]+\1/, `CREATE TABLE "${tmp}"`);
  if (createTmp === next) throw new Error(`Couldn't rename ${name} in its CREATE statement.`);
  const indexes = indexesOf(db, name);
  const cols = (db.prepare(`PRAGMA table_info("${name}")`).all() as { name: string }[]).map((c) => `"${c.name}"`).join(", ");
  db.exec(createTmp);
  db.exec(`INSERT INTO "${tmp}" (${cols}) SELECT ${cols} FROM "${name}"`);
  db.exec(`DROP TABLE "${name}"`);
  db.exec(`ALTER TABLE "${tmp}" RENAME TO "${name}"`);
  for (const ix of indexes) db.exec(ix.sql);
  const after = indexesOf(db, name).map((i) => `${i.type}:${i.name}`).join();
  if (after !== indexes.map((i) => `${i.type}:${i.name}`).join()) throw new Error(`Indexes on ${name} weren't all recreated.`);
}

/** Apply one migration. Throws (leaving the database exactly as it was) if anything fails. */
export function applyMigration(db: DB, m: Migration, toVersion: number) {
  const setVersion = () => db.prepare(`UPDATE schema_version SET version = ?`).run(toVersion);
  if (typeof m === "string") {
    db.transaction(() => {
      db.exec(m);
      setVersion();
    })();
    return;
  }
  const before = tableDigests(db);
  db.pragma("foreign_keys = OFF"); // only possible outside a transaction
  try {
    db.transaction(() => {
      for (const t of m.tables) rebuildTable(db, t.name, t.from, t.to);
      m.verify?.(db);
      const violations = db.pragma("foreign_key_check") as unknown[];
      if (violations.length) throw new Error(`${violations.length} foreign-key violations after rebuilding.`);
      const after = tableDigests(db);
      for (const [t, d] of before) if (after.get(t) !== d) throw new Error(`Table ${t} changed during the rebuild.`);
      if (after.size !== before.size) throw new Error("The set of tables changed during the rebuild.");
      const integrity = db.pragma("integrity_check", { simple: true });
      if (integrity !== "ok") throw new Error(`Integrity check after rebuild: ${integrity}`);
      setVersion();
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

/**
 * Bring a database up to date. Before changing an existing library it takes a copy and
 * verifies it; if the copy can't be made or verified, NOTHING is changed and opening fails
 * with an explanation (free some space, or take a backup, then restart).
 */
export function runMigrations(db: DB, file: string, migrations: readonly Migration[] = MIGRATIONS) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)`);
  const row = db.prepare(`SELECT version FROM schema_version`).get() as { version: number } | undefined;
  let current = row?.version ?? 0;
  if (!row) db.prepare(`INSERT INTO schema_version (version) VALUES (0)`).run();
  if (current > migrations.length) throw new Error(`This library is at schema ${current}, newer than this version of the app (${migrations.length}). Refusing to open it.`);
  if (current === 0) freshDatabases.add(db);
  else if (current < migrations.length && file !== ":memory:") {
    try {
      snapshotSync(db, file, `before-schema-${current + 1}`); // verified inside, before any pruning
    } catch (e) {
      throw new Error(
        `Not updating the library from schema ${current}: the safety copy couldn't be made or verified (${(e as Error).message}). ` +
          `Nothing was changed. Free some space in the data folder (or take a backup) and restart.`,
      );
    }
  }
  while (current < migrations.length) {
    applyMigration(db, migrations[current], current + 1);
    current++;
  }
}

function migrate(db: DB, file: string) {
  runMigrations(db, file);
}

const madeDirs = new Set<string>();

function ensureDir(dir: string): string {
  if (!madeDirs.has(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    madeDirs.add(dir);
  }
  return dir;
}

/** True when `dir` is on a different disk from the container's root: an attached volume. */
export function onSeparateDisk(dir: string): boolean {
  try {
    return fs.statSync(dir).dev !== fs.statSync("/").dev;
  } catch {
    return false;
  }
}

/** Where the library lives: DATA_DIR, else an attached volume (Railway's variable, or a disk mounted at /data), else ./data. */
function resolveDataDir(): string {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  if (process.env.RAILWAY_VOLUME_MOUNT_PATH) return process.env.RAILWAY_VOLUME_MOUNT_PATH;
  if (onSeparateDisk("/data")) return "/data";
  return path.join(process.cwd(), "data");
}

export function dataDir(): string {
  return ensureDir(path.resolve(resolveDataDir()));
}

/** A private folder under DATA_DIR (uploads, poster cache, backups). Created once. */
export function dataSubdir(name: string): string {
  return ensureDir(path.join(dataDir(), name));
}

const MAX_CACHED_STATEMENTS = 500;

/**
 * better-sqlite3 compiles SQL on every `prepare()`. Repository code prepares inline
 * (often inside loops), so memoize statements per connection by SQL text.
 */
function cachePreparedStatements(db: DB) {
  const prepare = db.prepare.bind(db);
  const cache = new Map<string, Database.Statement>();
  db.prepare = ((sql: string) => {
    let stmt = cache.get(sql);
    if (!stmt) {
      stmt = prepare(sql);
      if (cache.size < MAX_CACHED_STATEMENTS) cache.set(sql, stmt);
    }
    return stmt;
  }) as DB["prepare"];
}

export function openDatabase(file: string): DB {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrate(db, file);
  cachePreparedStatements(db);
  return db;
}

const g = globalThis as unknown as { __watchDb?: DB; __watchDbFile?: string };

const dbFile = () => process.env.DATABASE_FILE || path.join(dataDir(), "watch.db");

export function getDb(): DB {
  const file = dbFile();
  if (!g.__watchDb || g.__watchDbFile !== file) {
    g.__watchDb = openDatabase(file);
    g.__watchDbFile = file;
  }
  return g.__watchDb;
}

/** For tests: use a fresh database instance. */
export function setDbForTests(db: DB) {
  g.__watchDb = db;
  g.__watchDbFile = dbFile();
}

export const nowIso = () => new Date().toISOString();
