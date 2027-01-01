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
