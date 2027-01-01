// Read-only inventory of a Specular Watch database, with fingerprints that let personal
// records be compared before and after a migration or a restore.
//
// Two kinds of fingerprint:
//   * tables:   SHA-256 of every row of every table, in primary-key order. Exact, but
//               sensitive to internal ids, so it only proves a byte-for-byte copy.
//   * personal: SHA-256 of each kind of personal record keyed by STABLE identifiers
//               (a title's uid, a season's kind/number, an episode's number, list and tag
//               names), never by autoincrement ids. These survive id renumbering, so they
//               are what a migration must keep identical. `perTitle` narrows a mismatch
//               down to the exact titles that changed.
//
// Nothing here writes to the database. Keep this file free of "@/" imports so the
// command-line scripts can load it with plain Node.
import crypto from "node:crypto";
import type Database from "better-sqlite3";

type DB = Database.Database;
type Row = Record<string, unknown>;

export const INVENTORY_FORMAT = "specular-watch-inventory";
export const INVENTORY_VERSION = 1;

/** Tables whose contents are caches, logs or derived data: listed, but not personal. */
export const VOLATILE_TABLES = new Set(["session", "audit_event", "release_cache", "recommendation", "anime_catalog", "app_flag", "release", "artwork_palette", "media_external_id"]);

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (Buffer.isBuffer(x) ? `base64:${x.toString("base64")}` : typeof x === "bigint" ? x.toString() : x));

function hasTable(db: DB, name: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name));
}
const q = (db: DB, sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as Row[];
const n = (db: DB, sql: string, ...args: unknown[]) => Number((db.prepare(sql).get(...args) as { n: number | bigint }).n ?? 0);

/** Fingerprint of a list of [key, value] records, sorted by key so row order never matters. */
function fingerprint(records: [string, unknown][]): { count: number; sha256: string } {
  const lines = records.map(([k, v]) => `${k}\t${canon(v)}`).sort();
  return { count: lines.length, sha256: sha(lines.join("\n")) };
}

export interface Inventory {
  format: typeof INVENTORY_FORMAT;
  version: number;
  generatedAt: string;
  database: { schemaVersion: number | null; sqliteVersion: string; pageSize: number; pageCount: number; bytes: number };
  tables: Record<string, { rows: number; sha256: string; volatile: boolean }>;
  summary: Record<string, number | Record<string, number>>;
  personal: Record<string, { count: number; sha256: string }>;
  perTitle: Record<string, string>;
  uploads: { referenced: string[] };
}

/** Every table: row count and an exact content hash in primary-key (or rowid) order. */
function tableFingerprints(db: DB): Inventory["tables"] {
  const out: Inventory["tables"] = {};
  const names = (q(db, `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`) as { name: string }[]).map((r) => r.name);
  for (const name of names) {
    const cols = q(db, `PRAGMA table_info("${name}")`) as { name: string; pk: number }[];
    const pk = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => `"${c.name}"`);
    const order = pk.length ? pk.join(", ") : cols.map((c) => `"${c.name}"`).join(", ");
    const h = crypto.createHash("sha256");
    let rows = 0;
    for (const r of db.prepare(`SELECT * FROM "${name}" ORDER BY ${order}`).iterate() as Iterable<Row>) {
      h.update(canon(r));
      h.update("\n");
      rows++;
    }
    out[name] = { rows, sha256: h.digest("hex"), volatile: VOLATILE_TABLES.has(name) };
  }
  return out;
}

/** A season/cour/special's identity that doesn't depend on its row id. */
const SEG_KEY = `s.kind || ':' || COALESCE(s.season_number, '') || ':' || COALESCE(s.cour_number, '') || ':' || CASE WHEN s.season_number IS NULL THEN COALESCE(s.label, '') || '#' || s.position ELSE '' END`;

export function buildInventory(db: DB, opts: { bytes?: number } = {}): Inventory {
  const schemaVersion = hasTable(db, "schema_version") ? Number((db.prepare(`SELECT version FROM schema_version`).get() as { version: number } | undefined)?.version ?? null) : null;
  const pageSize = Number(db.pragma("page_size", { simple: true }));
  const pageCount = Number(db.pragma("page_count", { simple: true }));
  const has = (t: string) => hasTable(db, t);

  const personal: Inventory["personal"] = {};
  const perTitleParts = new Map<string, string[]>();
  const addTitle = (uid: string, part: string, value: unknown) => {
    const list = perTitleParts.get(uid) ?? [];
    list.push(`${part}\t${canon(value)}`);
    perTitleParts.set(uid, list);
  };
  const domain = (name: string, rows: Row[], key: (r: Row) => string, titleOf?: (r: Row) => string | null) => {
    personal[name] = fingerprint(rows.map((r) => [key(r), r]));
    if (titleOf) for (const r of rows) { const uid = titleOf(r); if (uid) addTitle(uid, name, r); }
  };

  // Titles: identity, user choices and external ids (not refreshed metadata like IMDb ratings).
  const titles = q(db, `SELECT uid, type, title, original_title, year, poster_url, backdrop_url, tmdb_id, imdb_id, mal_id, tvmaze_id, anilist_id, letterboxd_url,
      locked_fields, type_locked, episode_view, watch_default, created_at FROM media`);
  domain("titles", titles, (r) => String(r.uid), (r) => String(r.uid));

  domain("reviews", q(db, `SELECT m.uid, r.rating, r.rating_label, r.body, r.watched_on, r.spoiler, r.status, r.featured, r.visibility, r.source, r.source_ref,
      r.last_watched_at, r.watched_in, r.status_manual_at, r.created_at FROM review r JOIN media m ON m.id = r.media_id`), (r) => String(r.uid), (r) => String(r.uid));

  domain("seasons", q(db, `SELECT m.uid, ${SEG_KEY} AS seg, s.kind, s.label, s.season_number, s.cour_number, s.provider, s.provider_ref,
      (SELECT COUNT(*) FROM episode e WHERE e.segment_id = s.id) AS episodes FROM segment s JOIN media m ON m.id = s.media_id`),
    (r) => `${r.uid}|${r.seg}`, (r) => String(r.uid));

  domain("episodeAssessments", q(db, `SELECT m.uid, ${SEG_KEY} AS seg, e.number, a.state, a.rating, a.filler, a.favorite, a.solo, a.watched_at
      FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id`),
    (r) => `${r.uid}|${r.seg}|${r.number}`, (r) => String(r.uid));

  domain("watchHistory", q(db, `SELECT m.uid, w.watched_on, w.rating, w.note, w.watched_in, w.source_ref, w.created_at FROM watch_log w JOIN media m ON m.id = w.media_id`),
    (r) => `${r.uid}|${r.watched_on}|${r.created_at}|${r.source_ref ?? ""}`, (r) => String(r.uid));

  domain("lists", q(db, `SELECT name, description, sort, sort_key, position, share_token, share_ratings, created_at FROM list`), (r) => `${r.name}|${r.created_at}`);
  domain("listItems", q(db, `SELECT l.name AS list, l.created_at AS list_created, m.uid, i.position, i.added_at FROM list_item i JOIN list l ON l.id = i.list_id JOIN media m ON m.id = i.media_id`),
    (r) => `${r.list}|${r.list_created}|${r.uid}`, (r) => String(r.uid));

  domain("rankings", q(db, `SELECT 'top:' || r.kind AS board, m.uid, r.position, NULL AS tier FROM ranking_item r JOIN media m ON m.id = r.media_id
      UNION ALL SELECT 'tier' AS board, m.uid, t.position, t.tier FROM tier_item t JOIN media m ON m.id = t.media_id`),
    (r) => `${r.board}|${r.uid}`, (r) => String(r.uid));
  if (has("ranking_board")) {
    domain("rankingBoards", q(db, `SELECT name, source, source_ref, mode, created_at FROM ranking_board`), (r) => `${r.name}|${r.created_at}`);
    domain("rankingBoardEntries", q(db, `SELECT b.name AS board, b.created_at AS board_created, m.uid, t.position, NULL AS tier FROM board_top t JOIN ranking_board b ON b.id = t.board_id JOIN media m ON m.id = t.media_id
        UNION ALL SELECT b.name, b.created_at, m.uid, t.position, t.tier FROM board_tier t JOIN ranking_board b ON b.id = t.board_id JOIN media m ON m.id = t.media_id`),
      (r) => `${r.board}|${r.board_created}|${r.uid}`, (r) => String(r.uid));
  }
  if (has("release_rank")) domain("releaseRanks", q(db, `SELECT r.year, m.uid, r.position FROM release_rank r JOIN media m ON m.id = r.media_id`), (r) => `${r.year}|${r.uid}`, (r) => String(r.uid));

  domain("tags", q(db, `SELECT name FROM tag`), (r) => String(r.name));
  domain("titleTags", q(db, `SELECT t.name AS tag, m.uid FROM media_tag x JOIN tag t ON t.id = x.tag_id JOIN media m ON m.id = x.media_id`), (r) => `${r.tag}|${r.uid}`, (r) => String(r.uid));
  domain("genres", q(db, `SELECT name, rules, created_at FROM genre`), (r) => String(r.name));
  domain("titleGenres", q(db, `SELECT g.name AS genre, m.uid, x.state FROM media_genre x JOIN genre g ON g.id = x.genre_id JOIN media m ON m.id = x.media_id`), (r) => `${r.genre}|${r.uid}`, (r) => String(r.uid));
  domain("arcs", q(db, `SELECT m.uid, a.name, a.first_ep, a.last_ep, a.created_at FROM arc a JOIN media m ON m.id = a.media_id`), (r) => `${r.uid}|${r.name}|${r.first_ep}`, (r) => String(r.uid));
  domain("people", q(db, `SELECT name, created_at FROM person`), (r) => `${r.name}|${r.created_at}`);
  domain("titlePeople", q(db, `SELECT p.name AS person, m.uid FROM media_person x JOIN person p ON p.id = x.person_id JOIN media m ON m.id = x.media_id`), (r) => `${r.person}|${r.uid}`, (r) => String(r.uid));
  domain("aliases", q(db, `SELECT m.uid, CASE WHEN a.segment_id IS NULL THEN NULL ELSE (SELECT ${SEG_KEY} FROM segment s WHERE s.id = a.segment_id) END AS seg, a.imdb_id, a.tmdb_id, a.title, a.year, a.created_at
      FROM media_alias a JOIN media m ON m.id = a.media_id`), (r) => `${r.uid}|${r.imdb_id ?? ""}|${r.tmdb_id ?? ""}|${r.title ?? ""}|${r.created_at}`, (r) => String(r.uid));
  domain("importRecords", q(db, `SELECT i.source, i.external_id, m.uid, i.content_hash, i.decision, i.imported_at, length(i.payload) AS payload_bytes FROM import_record i LEFT JOIN media m ON m.id = i.media_id`),
    (r) => `${r.source}|${r.external_id}`, (r) => (r.uid ? String(r.uid) : null));
  domain("anticipation", q(db, `SELECT m.uid, a.added_at, a.release_date, a.digital_date, a.planned_in, a.priority, a.note, a.skipped_at FROM anticipation a JOIN media m ON m.id = a.media_id`),
    (r) => String(r.uid), (r) => String(r.uid));
  if (has("merge_log")) domain("mergeHistory", q(db, `SELECT at, kind, kept_uid, removed_uid, removed_title, snapshot, conflicts FROM merge_log`), (r) => `${r.at}|${r.removed_uid}`);
  if (has("job_setting")) domain("jobSettings", q(db, `SELECT key, enabled FROM job_setting`), (r) => String(r.key));
  domain("dismissedRecommendations", q(db, `SELECT key, title, dismissed_at FROM recommendation_dismissed`), (r) => String(r.key));

  const perTitle: Record<string, string> = {};
  for (const [uid, parts] of [...perTitleParts.entries()].sort(([a], [b]) => a.localeCompare(b))) perTitle[uid] = sha(parts.sort().join("\n"));

  const byType = Object.fromEntries((q(db, `SELECT type, COUNT(*) n FROM media GROUP BY type ORDER BY type`) as { type: string; n: number }[]).map((r) => [r.type, Number(r.n)]));
  const byStatus = Object.fromEntries((q(db, `SELECT COALESCE(status, 'none') s, COUNT(*) n FROM review GROUP BY s ORDER BY s`) as { s: string; n: number }[]).map((r) => [r.s, Number(r.n)]));
  const rankKinds = Object.fromEntries((q(db, `SELECT kind, COUNT(*) n FROM ranking_item GROUP BY kind ORDER BY kind`) as { kind: string; n: number }[]).map((r) => [r.kind, Number(r.n)]));
  const importsBySource = Object.fromEntries((q(db, `SELECT source, COUNT(*) n FROM import_record GROUP BY source ORDER BY source`) as { source: string; n: number }[]).map((r) => [r.source, Number(r.n)]));

  const summary: Inventory["summary"] = {
    titles: n(db, `SELECT COUNT(*) n FROM media`),
    titlesByType: byType,
    reviewsByStatus: byStatus,
    titlesRated: n(db, `SELECT COUNT(*) n FROM review WHERE rating IS NOT NULL`),
    writtenReviews: n(db, `SELECT COUNT(*) n FROM review WHERE TRIM(COALESCE(body, '')) <> ''`),
    titlesWithWatchDate: n(db, `SELECT COUNT(*) n FROM review WHERE watched_on IS NOT NULL OR last_watched_at IS NOT NULL`),
    seasons: n(db, `SELECT COUNT(*) n FROM segment`),
    episodes: n(db, `SELECT COUNT(*) n FROM episode`),
    episodesWatched: n(db, `SELECT COUNT(*) n FROM episode_assessment WHERE state = 'watched'`),
    episodesSkipped: n(db, `SELECT COUNT(*) n FROM episode_assessment WHERE state = 'skipped'`),
    episodesRated: n(db, `SELECT COUNT(*) n FROM episode_assessment WHERE rating IS NOT NULL`),
    episodesFavorite: n(db, `SELECT COUNT(*) n FROM episode_assessment WHERE favorite = 1`),
    episodesFiller: n(db, `SELECT COUNT(*) n FROM episode_assessment WHERE filler = 1`),
    episodesSoloOrTogether: n(db, `SELECT COUNT(*) n FROM episode_assessment WHERE solo IS NOT NULL AND solo != 0`),
    episodesWithWatchDate: n(db, `SELECT COUNT(*) n FROM episode_assessment WHERE watched_at IS NOT NULL`),
    watchHistoryEntries: n(db, `SELECT COUNT(*) n FROM watch_log`),
    titlesRewatched: n(db, `SELECT COUNT(DISTINCT media_id) n FROM watch_log`),
    watchLocationsRecorded: n(db, `SELECT (SELECT COUNT(*) FROM review WHERE watched_in IS NOT NULL) + (SELECT COUNT(*) FROM watch_log WHERE watched_in IS NOT NULL) n`),
    lists: n(db, `SELECT COUNT(*) n FROM list`),
    listMemberships: n(db, `SELECT COUNT(*) n FROM list_item`),
    rankingEntriesByKind: rankKinds,
    tierEntries: n(db, `SELECT COUNT(*) n FROM tier_item`),
    rankingBoards: has("ranking_board") ? n(db, `SELECT COUNT(*) n FROM ranking_board`) : 0,
    rankingBoardEntries: has("ranking_board") ? n(db, `SELECT (SELECT COUNT(*) FROM board_top) + (SELECT COUNT(*) FROM board_tier) n`) : 0,
    releaseRankEntries: has("release_rank") ? n(db, `SELECT COUNT(*) n FROM release_rank`) : 0,
    tags: n(db, `SELECT COUNT(*) n FROM tag`),
    tagAssignments: n(db, `SELECT COUNT(*) n FROM media_tag`),
    genres: n(db, `SELECT COUNT(*) n FROM genre`),
    genreAssignments: n(db, `SELECT COUNT(*) n FROM media_genre`),
    arcs: n(db, `SELECT COUNT(*) n FROM arc`),
    people: n(db, `SELECT COUNT(*) n FROM person`),
    companionLinks: n(db, `SELECT COUNT(*) n FROM media_person`),
    aliases: n(db, `SELECT COUNT(*) n FROM media_alias`),
    importRecordsBySource: importsBySource,
    releaseWatchlist: n(db, `SELECT COUNT(*) n FROM anticipation`),
    dismissedRecommendations: n(db, `SELECT COUNT(*) n FROM recommendation_dismissed`),
    titlesWithTmdbId: n(db, `SELECT COUNT(*) n FROM media WHERE tmdb_id IS NOT NULL`),
    titlesWithImdbId: n(db, `SELECT COUNT(*) n FROM media WHERE imdb_id IS NOT NULL AND imdb_id <> ''`),
    titlesWithMalId: n(db, `SELECT COUNT(*) n FROM media WHERE mal_id IS NOT NULL`),
    titlesWithAnilistId: n(db, `SELECT COUNT(*) n FROM media WHERE anilist_id IS NOT NULL`),
    titlesWithTvmazeId: n(db, `SELECT COUNT(*) n FROM media WHERE tvmaze_id IS NOT NULL`),
    titlesWithUploadedPoster: n(db, `SELECT COUNT(*) n FROM media WHERE poster_url LIKE '/api/uploads/%' OR backdrop_url LIKE '/api/uploads/%'`),
  };

  const referenced = [
    ...new Set(
      (q(db, `SELECT poster_url u FROM media WHERE poster_url LIKE '/api/uploads/%' UNION SELECT backdrop_url FROM media WHERE backdrop_url LIKE '/api/uploads/%'`) as { u: string }[]).map((r) =>
        r.u.slice("/api/uploads/".length),
      ),
    ),
  ].sort();

  return {
    format: INVENTORY_FORMAT,
    version: INVENTORY_VERSION,
    generatedAt: new Date().toISOString(),
    database: { schemaVersion, sqliteVersion: String((db.prepare(`SELECT sqlite_version() v`).get() as { v: string }).v), pageSize, pageCount, bytes: opts.bytes ?? pageSize * pageCount },
    tables: tableFingerprints(db),
    summary,
    personal,
    perTitle,
    uploads: { referenced },
  };
}

export interface InventoryDiff {
  identical: boolean;
  personalIdentical: boolean;
  personal: { domain: string; before: number | null; after: number | null }[];
  tables: { table: string; before: number | null; after: number | null; volatile: boolean }[];
  titlesMissing: string[];
  titlesAdded: string[];
  titlesChanged: string[];
}

/**
 * Compare two inventories. `personalIdentical` is the bar a migration or restore must
 * meet: every personal fingerprint equal. Counts alone are never treated as proof.
 */
export function compareInventories(before: Inventory, after: Inventory): InventoryDiff {
  const personal: InventoryDiff["personal"] = [];
  for (const d of new Set([...Object.keys(before.personal), ...Object.keys(after.personal)])) {
    const a = before.personal[d], b = after.personal[d];
    // A kind of record added by a newer schema, still empty, is not a difference.
    if ((!a && b?.count === 0) || (!b && a?.count === 0)) continue;
    if (a?.sha256 !== b?.sha256) personal.push({ domain: d, before: a?.count ?? null, after: b?.count ?? null });
  }
  const tables: InventoryDiff["tables"] = [];
  for (const t of new Set([...Object.keys(before.tables), ...Object.keys(after.tables)])) {
    const a = before.tables[t], b = after.tables[t];
    if ((!a && b?.rows === 0) || (!b && a?.rows === 0)) continue;
    if (a?.sha256 !== b?.sha256) tables.push({ table: t, before: a?.rows ?? null, after: b?.rows ?? null, volatile: Boolean(a?.volatile ?? b?.volatile) });
  }
  const bt = before.perTitle, at = after.perTitle;
  const titlesMissing = Object.keys(bt).filter((u) => !(u in at));
  const titlesAdded = Object.keys(at).filter((u) => !(u in bt));
  const titlesChanged = Object.keys(bt).filter((u) => u in at && bt[u] !== at[u]);
  return {
    identical: personal.length === 0 && tables.length === 0,
    personalIdentical: personal.length === 0 && !titlesMissing.length && !titlesChanged.length && !titlesAdded.length,
    personal,
    tables,
    titlesMissing,
    titlesAdded,
    titlesChanged,
  };
}
