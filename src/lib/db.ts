import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

/**
 * SQLite storage. One file, WAL mode, foreign keys on.
 * Owner data (reviews, ratings, ordering) lives in tables separate from
 * third-party metadata so a metadata refresh can never erase personal data.
 */

export type DB = Database.Database;

/** Forward-only. NEVER edit one that has shipped: add a new one (see 10). */
/** Forward-only schema steps. Exported read-only so tests can build older databases. */
export const MIGRATIONS: readonly string[] = [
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
];

/** Whether the database was created just now (no earlier data), per connection. */
export const freshDatabases = new WeakSet<DB>();

const MAX_AUTO_SNAPSHOTS = 5;

/**
 * A consistent copy of the whole database, written synchronously (VACUUM INTO).
 * Automatic copies are pruned to the newest few; manual ones are never touched.
 */
export function snapshotSync(db: DB, file: string, label: string): string | null {
  if (file === ":memory:") return null;
  const dir = ensureDir(path.join(path.dirname(path.resolve(file)), "backups"));
  const out = path.join(dir, `watch-${new Date().toISOString().replace(/[:.]/g, "-")}-auto-${label}.db`);
  // Make room first (oldest automatic copies go), so a full disk doesn't stop the copy.
  const autos = fs.readdirSync(dir).filter((f) => f.includes("-auto-")).sort();
  for (const old of autos.slice(0, Math.max(0, autos.length - (MAX_AUTO_SNAPSHOTS - 1)))) fs.rmSync(path.join(dir, old), { force: true });
  try {
    db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
  } catch (e) {
    fs.rmSync(out, { force: true }); // never leave a half-written copy taking up space
    throw e;
  }
  return out;
}

function migrate(db: DB, file: string) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)`);
  const row = db.prepare(`SELECT version FROM schema_version`).get() as { version: number } | undefined;
  let current = row?.version ?? 0;
  if (!row) db.prepare(`INSERT INTO schema_version (version) VALUES (0)`).run();
  if (current === 0) freshDatabases.add(db);
  // An update that changes the schema first copies the database, so nothing can be lost.
  else if (current < MIGRATIONS.length) {
    // If the copy can't be made (e.g. the volume is full), the update still goes ahead:
    // migrations only ever add, and a failed copy must never stop your library opening.
    try {
      snapshotSync(db, file, `before-schema-${current + 1}`);
    } catch (e) {
      console.error(`[db] couldn't save a backup before updating (continuing): ${(e as Error).message}`);
    }
  }
  while (current < MIGRATIONS.length) {
    const sql = MIGRATIONS[current];
    db.transaction(() => {
      db.exec(sql);
      db.prepare(`UPDATE schema_version SET version = ?`).run(current + 1);
    })();
    current++;
  }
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
