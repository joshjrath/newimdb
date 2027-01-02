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
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { matchupFactorsOut, tournamentDetailOut } from "./jsonRefs.ts";

type DB = Database.Database;
type Row = Record<string, unknown>;

export const INVENTORY_FORMAT = "specular-watch-inventory";
export const INVENTORY_VERSION = 3;

/** Tables whose contents are caches, logs or derived data: listed, but not personal. */
// Provider ids (media_external_id) are NOT volatile: they identify your titles.
export const VOLATILE_TABLES = new Set(["session", "audit_event", "release_cache", "recommendation", "anime_catalog", "app_flag", "release", "artwork_palette", "availability", "provider_cache", "undo_entry", "notification", "assistant_proposal", "job_run",
  // Sprint 04: derived search index (FTS5 shadow tables), one-time auth challenges, replay nonces.
  // All rebuildable or short-lived; none is personal history. (Sprint 05: offline replay receipts,
  // sync_receipt, are NOT volatile any more: they are backed up, so a restored library never lets a
  // device re-apply an op it already sent. See docs/sprint05/BACKUP_RESTORE_REPORT.md.)
  "search_index", "search_index_data", "search_index_idx", "search_index_content", "search_index_docsize", "search_index_config",
  "webauthn_challenge", "bridge_nonce",
  // Device push subscriptions: per-device secrets, re-created by turning notifications on again.
  "push_subscription"]);

/**
 * Domains that existed in inventory format 1. `perTitle` is built from these only, so an
 * inventory made by older code can still be compared title by title.
 */
const LEGACY_DOMAINS = new Set(["titles", "reviews", "seasons", "episodeAssessments", "watchHistory", "listItems", "rankings", "rankingBoardEntries", "releaseRanks", "titleTags", "titleGenres", "arcs", "titlePeople", "aliases", "importRecords", "anticipation"]);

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
  /** Per title, per domain (format 2): narrows a difference to the exact kind of record. */
  perTitleDomains?: Record<string, Record<string, string>>;
  uploads: {
    referenced: string[];
    /** Inventory format 3, when built with `uploadsDir`: SHA-256 of each referenced file (null = missing). */
    checksums?: Record<string, string | null>;
    /** Referenced files that aren't on disk (only when built with `uploadsDir`). */
    missing?: string[];
    /** Where each referenced upload is used ("table.column"), so a missing file can be traced. */
    usedBy?: Record<string, string[]>;
  };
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

export function buildInventory(db: DB, opts: { bytes?: number; uploadsDir?: string } = {}): Inventory {
  const schemaVersion = hasTable(db, "schema_version") ? Number((db.prepare(`SELECT version FROM schema_version`).get() as { version: number } | undefined)?.version ?? null) : null;
  const pageSize = Number(db.pragma("page_size", { simple: true }));
  const pageCount = Number(db.pragma("page_count", { simple: true }));
  const has = (t: string) => hasTable(db, t);

  const personal: Inventory["personal"] = {};
  const perTitleParts = new Map<string, string[]>();
  const perTitleByDomain = new Map<string, Map<string, string[]>>();
  const addTitle = (uid: string, part: string, value: unknown) => {
    const line = `${part}\t${canon(value)}`;
    if (LEGACY_DOMAINS.has(part)) {
      const list = perTitleParts.get(uid) ?? [];
      list.push(line);
      perTitleParts.set(uid, list);
    }
    const doms = perTitleByDomain.get(uid) ?? new Map<string, string[]>();
    const l2 = doms.get(part) ?? [];
    l2.push(line);
    doms.set(part, l2);
    perTitleByDomain.set(uid, doms);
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
  if (has("merge_log")) domain("mergeHistory", q(db, `SELECT at, kind, kept_uid, removed_uid, removed_title, snapshot, conflicts, resolved_at FROM merge_log`), (r) => `${r.at}|${r.removed_uid}`);
  if (has("job_setting")) domain("jobSettings", q(db, `SELECT key, enabled FROM job_setting`), (r) => String(r.key));
  if (has("media_external_id"))
    domain("externalIds", q(db, `SELECT m.uid, x.provider, x.external_id, x.created_at FROM media_external_id x JOIN media m ON m.id = x.media_id`), (r) => `${r.uid}|${r.provider}|${r.external_id}`, (r) => String(r.uid));
  // Values you typed into locked metadata fields are yours (a refresh never overwrites them).
  {
    const cols: Record<string, string> = { title: "title", originalTitle: "original_title", year: "year", releaseDate: "release_date", overview: "overview", posterUrl: "poster_url", backdropUrl: "backdrop_url", runtimeMin: "runtime_min", genres: "genres" };
    const rows: Row[] = [];
    for (const r of q(db, `SELECT * FROM media WHERE locked_fields IS NOT NULL AND locked_fields NOT IN ('', '[]')`)) {
      let locked: string[] = [];
      try { locked = JSON.parse(String(r.locked_fields)); } catch {}
      for (const f of locked) if (cols[f] && cols[f] in r) rows.push({ uid: r.uid, field: f, value: r[cols[f]] });
    }
    domain("lockedFieldValues", rows, (r) => `${r.uid}|${r.field}`, (r) => String(r.uid));
  }

  // ---- Sprint 02: every new kind of personal record (each only where its table exists) ----
  const M = (alias: string) => `(SELECT uid FROM media WHERE id = ${alias}.media_id)`;
  // A stable reference for an arena/board entity (by subject), never an internal id.
  const ENT = (col: string) => `CASE x.subject
          WHEN 'media' THEN (SELECT uid FROM media WHERE id = x.${col})
          WHEN 'character' THEN (SELECT uid FROM character WHERE id = x.${col})
          WHEN 'franchise' THEN (SELECT uid FROM franchise WHERE id = x.${col})
          WHEN 'segment' THEN (SELECT m.uid || '|' || s.position FROM segment s JOIN media m ON m.id = s.media_id WHERE s.id = x.${col})
          WHEN 'episode' THEN (SELECT m.uid || '|' || s.position || '|' || e.number FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE e.id = x.${col})
          WHEN 'arc' THEN (SELECT m.uid || '|' || a.name || '|' || a.first_ep FROM arc a JOIN media m ON m.id = a.media_id WHERE a.id = x.${col})
          WHEN 'unit' THEN (SELECT m.uid || '|' || u.kind || '|' || COALESCE(u.continuity, '') || '|' || u.number FROM reading_unit u JOIN media m ON m.id = u.media_id WHERE u.id = x.${col})
        END`;
  const UNIT_KEY = (alias: string) => `(SELECT mm.uid FROM media mm WHERE mm.id = ${alias}.media_id) || '|' || ${alias}.kind || '|' || COALESCE(${alias}.continuity, '') || '|' || ${alias}.number`;
  const optional: [string, string, string, ((r: Row) => string), boolean][] = [
    ["media_detail", "titleDetails", `SELECT ${M("d")} AS uid, subtitle, series_name, series_position, publication_status, total_chapters, total_volumes, page_count, multiplayer, coop, completion_level, completion_label, order_note FROM media_detail d`, (r) => String(r.uid), true],
    ["media_creator", "creators", `SELECT ${M("c")} AS uid, name, role, position FROM media_creator c`, (r) => `${r.uid}|${r.role}|${r.name}`, true],
    ["edition", "editions", `SELECT e.uid AS edition, ${M("e")} AS uid, label, format, platform, publisher, isbn, released_on, page_count, duration_min, note, created_at FROM edition e`, (r) => String(r.edition), true],
    ["service", "services", `SELECT uid AS service, name, category, cost_cents, currency, billing, renews_on, status, access, shared_with, region, color, note, created_at FROM service`, (r) => String(r.service), false],
    ["media_access", "access", `SELECT a.uid AS access_uid, ${M("a")} AS uid, (SELECT uid FROM edition WHERE id = a.edition_id) AS edition, (SELECT uid FROM service WHERE id = a.service_id) AS service, access, platform, since, until, note, created_at FROM media_access a`, (r) => String(r.access_uid), true],
    ["run", "runs", `SELECT r.uid AS run, ${M("r")} AS uid, (SELECT uid FROM edition WHERE id = r.edition_id) AS edition, number, label, started_on, finished_on, outcome, percent, position, position_unit, note, created_at FROM run r`, (r) => String(r.run), true],
    ["activity_session", "sessions", `SELECT s.uid AS session, ${M("s")} AS uid, (SELECT uid FROM run WHERE id = s.run_id) AS run, kind, started_at, ended_at, duration_min, from_pos, to_pos, unit, note, (SELECT uid FROM space WHERE id = s.space_id) AS space, also_personal, source, created_at FROM activity_session s`, (r) => String(r.session), true],
    ["milestone", "milestones", `SELECT x.uid AS milestone, ${M("x")} AS uid, kind, title, position, done_at, percent, spoiler, note, source, created_at FROM milestone x`, (r) => String(r.milestone), true],
    ["reading_unit", "readingUnits", `SELECT ${UNIT_KEY("u")} AS unit, ${M("u")} AS uid, (SELECT p.kind || '|' || COALESCE(p.continuity, '') || '|' || p.number FROM reading_unit p WHERE p.id = u.parent_id) AS parent, sort_key, title, released_on, cover_url, pages, order_certain, created_at FROM reading_unit u`, (r) => String(r.unit), true],
    ["reading_mark", "readingMarks", `SELECT ${UNIT_KEY("u")} AS unit, ${M("u")} AS uid, k.state, k.rating, k.favorite, k.read_at FROM reading_mark k JOIN reading_unit u ON u.id = k.unit_id`, (r) => String(r.unit), true],
    ["collected_issue", "collectedIssues", `SELECT ${UNIT_KEY("c")} AS collected, ${UNIT_KEY("i")} AS issue, ${M("c")} AS uid, x.position FROM collected_issue x JOIN reading_unit c ON c.id = x.collected_id JOIN reading_unit i ON i.id = x.issue_id`, (r) => `${r.collected}>${r.issue}`, true],
    ["rating_criterion", "ratingCriteria", `SELECT key, label, kinds, weight, position, hidden, builtin FROM rating_criterion`, (r) => String(r.key), false],
    ["criterion_score", "criterionScores", `SELECT ${M("c")} AS uid, criterion, score, note FROM criterion_score c`, (r) => `${r.uid}|${r.criterion}`, true],
    ["character", "characters", `SELECT uid AS character, name, image_url, description, provider, external_id, rating, favorite, note, created_at FROM character`, (r) => String(r.character), false],
    ["character_role", "characterRoles", `SELECT (SELECT uid FROM character WHERE id = r.character_id) AS character, ${M("r")} AS uid, role, first_appearance, first_sort, source FROM character_role r`, (r) => `${r.character}|${r.uid}`, true],
    ["franchise", "franchises", `SELECT uid AS franchise, name, kind, description, poster_url, rating, note, created_at FROM franchise`, (r) => String(r.franchise), false],
    ["franchise_member", "franchiseMembers", `SELECT (SELECT uid FROM franchise WHERE id = f.franchise_id) AS franchise, ${M("f")} AS uid, order_position, order_source, continuity, note, source, added_at FROM franchise_member f`, (r) => `${r.franchise}|${r.uid}`, true],
    ["media_relation", "relations", `SELECT (SELECT uid FROM media WHERE id = r.from_media_id) AS uid, (SELECT uid FROM media WHERE id = r.to_media_id) AS to_uid, relation, source, provider, hidden, note, created_at FROM media_relation r`, (r) => `${r.uid}|${r.to_uid}|${r.relation}|${r.source}`, true],
    ["queue_item", "queue", `SELECT q.uid AS item, ${M("q")} AS uid, (SELECT uid FROM space WHERE id = q.space_id) AS space, lane, position, note, added_at FROM queue_item q`, (r) => String(r.item), true],
    ["plan_event", "plans", `SELECT p.uid AS plan, (SELECT uid FROM media WHERE id = p.media_id) AS uid, title, kind, starts_on, start_time, duration_min, target, note, (SELECT uid FROM space WHERE id = p.space_id) AS space, done_at, created_at FROM plan_event p`, (r) => String(r.plan), true],
    ["release_event", "releaseEvents", `SELECT e.uid AS event, ${M("e")} AS uid, kind, title, date, precision, status, previous_date, source, provider_ref, note, created_at FROM release_event e`, (r) => String(r.event), true],
    ["space", "spaces", `SELECT uid AS space, name, color, note, archived, created_at FROM space`, (r) => String(r.space), false],
    ["space_member", "spaceMembers", `SELECT (SELECT uid FROM space WHERE id = x.space_id) AS space, (SELECT name FROM person WHERE id = x.person_id) AS person FROM space_member x`, (r) => `${r.space}|${r.person}`, false],
    ["space_item", "spaceItems", `SELECT (SELECT uid FROM space WHERE id = x.space_id) AS space, ${M("x")} AS uid, list, position, added_at FROM space_item x`, (r) => `${r.space}|${r.uid}`, true],
    ["shared_episode", "sharedEpisodes", `SELECT (SELECT uid FROM space WHERE id = x.space_id) AS space, m.uid, ${SEG_KEY} AS seg, e.number, x.marked_at FROM shared_episode x JOIN episode e ON e.id = x.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id`, (r) => `${r.space}|${r.uid}|${r.seg}|${r.number}`, true],
    ["shared_unit", "sharedUnits", `SELECT (SELECT uid FROM space WHERE id = x.space_id) AS space, ${UNIT_KEY("u")} AS unit, ${M("u")} AS uid, x.marked_at FROM shared_unit x JOIN reading_unit u ON u.id = x.unit_id`, (r) => `${r.space}|${r.unit}`, true],
    ["shared_rating", "sharedRatings", `SELECT (SELECT uid FROM space WHERE id = x.space_id) AS space, ${M("x")} AS uid, rater, rating, note FROM shared_rating x`, (r) => `${r.space}|${r.uid}|${r.rater}`, true],
    ["saved_filter", "savedFilters", `SELECT name, scope, query, position, created_at FROM saved_filter`, (r) => `${r.name}|${r.created_at}`, false],
    ["goal", "goals", `SELECT metric, period, period_key, target, created_at FROM goal`, (r) => `${r.metric}|${r.period}|${r.period_key}`, false],
    ["app_setting", "settings", `SELECT key, value FROM app_setting WHERE key NOT LIKE 'backup.%'`, (r) => String(r.key), false],
    ["arena_match", "arenaMatches", `SELECT uid AS match, subject, scope, result, created_at, undone_at,
        ${ENT("left_id")} AS left_ref, ${ENT("right_id")} AS right_ref FROM arena_match x`, (r) => String(r.match), false],
    ["rec_feedback", "recommendationFeedback", `SELECT uid AS feedback, subject_key, title, kind, mode, features, created_at, undone_at FROM rec_feedback`, (r) => String(r.feedback), false],
    ["taste_adjustment", "tasteAdjustments", `SELECT uid AS adjustment, dimension, value, stance, note, created_at FROM taste_adjustment`, (r) => String(r.adjustment), false],
    ["duration_estimate", "durationEstimates", `SELECT ${M("d")} AS uid, minutes, scope, note FROM duration_estimate d`, (r) => String(r.uid), true],
    ["currency_rate", "currencyRates", `SELECT currency, base, rate FROM currency_rate`, (r) => String(r.currency), false],
    ["together_slot", "togetherSlots", `SELECT (SELECT uid FROM space WHERE id = t.space_id) AS space, weekday, start_min, end_min, note, created_at FROM together_slot t`, (r) => `${r.space}|${r.weekday}|${r.start_min}|${r.end_min}`, false],
    ["activity_edit", "historyCorrections", `SELECT at, source, source_id, field, before, after, reverted_at FROM activity_edit`, (r) => `${r.at}|${r.source}|${r.source_id}|${r.field}`, false],
    ["board_entry", "boardEntries", `SELECT b.name AS board, b.created_at AS board_created, x.entity, x.tier, x.position, x.added_at,
        CASE x.entity
          WHEN 'character' THEN (SELECT uid FROM character WHERE id = x.entity_id)
          WHEN 'franchise' THEN (SELECT uid FROM franchise WHERE id = x.entity_id)
          WHEN 'run' THEN (SELECT uid FROM run WHERE id = x.entity_id)
          WHEN 'segment' THEN (SELECT m.uid || '|' || ${SEG_KEY} FROM segment s JOIN media m ON m.id = s.media_id WHERE s.id = x.entity_id)
          WHEN 'episode' THEN (SELECT m.uid || '|' || ${SEG_KEY} || '|' || e.number FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE e.id = x.entity_id)
          WHEN 'arc' THEN (SELECT m.uid || '|' || a.name || '|' || a.first_ep FROM arc a JOIN media m ON m.id = a.media_id WHERE a.id = x.entity_id)
          WHEN 'unit' THEN (SELECT ${UNIT_KEY("u")} FROM reading_unit u WHERE u.id = x.entity_id)
        END AS ref
      FROM board_entry x JOIN ranking_board b ON b.id = x.board_id`, (r) => `${r.board}|${r.board_created}|${r.entity}|${r.ref}`, false],
  ];
  for (const [table, name, sql, key, perTitle] of optional) if (has(table)) domain(name, q(db, sql), key, perTitle ? (r) => (r.uid ? String(r.uid) : null) : undefined);
  // ---- Sprint 04: every new kind of personal record, by stable reference (never an internal id) ----
  const EPK = (id: string) => `(SELECT m.uid || '|' || ${SEG_KEY} || '|' || e.number FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE e.id = ${id})`;
  const UNK = (id: string) => `(SELECT ${UNIT_KEY("u")} FROM reading_unit u WHERE u.id = ${id})`;
  const SGK = (id: string) => `(SELECT m.uid || '|' || ${SEG_KEY} FROM segment s JOIN media m ON m.id = s.media_id WHERE s.id = ${id})`;
  const UID = (table: string, id: string) => `(SELECT uid FROM ${table} WHERE id = ${id})`;
  const MU = (id: string) => UID("media", id);
  /** Any subject (subject, subject_id) → a stable reference. */
  const SUBJ = (kind: string, id: string) => `CASE ${kind}
          WHEN 'media' THEN ${MU(id)} WHEN 'character' THEN ${UID("character", id)} WHEN 'franchise' THEN ${UID("franchise", id)}
          WHEN 'run' THEN ${UID("run", id)} WHEN 'segment' THEN ${SGK(id)} WHEN 'episode' THEN ${EPK(id)} WHEN 'unit' THEN ${UNK(id)}
          WHEN 'arc' THEN (SELECT m.uid || '|' || a.name || '|' || a.first_ep FROM arc a JOIN media m ON m.id = a.media_id WHERE a.id = ${id})
          WHEN 'story_part' THEN ${UID("story_part", id)} WHEN 'lore' THEN ${UID("lore_entity", id)} WHEN 'moment' THEN ${UID("moment", id)}
          WHEN 'game_item' THEN ${UID("game_item", id)} WHEN 'theme_song' THEN ${UID("theme_song", id)} WHEN 'memory' THEN ${UID("memory", id)}
          WHEN 'wiki' THEN ${UID("wiki_note", id)} WHEN 'plan' THEN ${UID("plan_event", id)} WHEN 'session' THEN ${UID("activity_session", id)}
          WHEN 'space' THEN ${UID("space", id)} WHEN 'person' THEN (SELECT name FROM person WHERE id = ${id})
          ELSE 'id:' || ${id} END`;
  const S4: [string, string, string, ((r: Row) => string), boolean][] = [
    ["story_part", "storyParts", `SELECT x.uid AS part, ${M("x")} AS uid, ${UID("franchise", "x.franchise_id")} AS franchise, ${UID("story_part", "x.parent_id")} AS parent, kind, name, position, canon, continuity, source, certainty, note, created_at FROM story_part x`, (r) => String(r.part), true],
    ["story_part_range", "storyPartRanges", `SELECT ${UID("story_part", "x.part_id")} AS part, (SELECT ${M("p")} FROM story_part p WHERE p.id = x.part_id) AS uid, ${EPK("x.from_episode_id")} AS from_ep, ${EPK("x.to_episode_id")} AS to_ep, ${UNK("x.from_unit_id")} AS from_unit, ${UNK("x.to_unit_id")} AS to_unit, position FROM story_part_range x`, (r) => `${r.part}|${r.position}|${r.from_ep ?? r.from_unit}`, true],
    ["viewing_order", "viewingOrders", `SELECT x.uid AS vorder, ${M("x")} AS uid, ${UID("franchise", "x.franchise_id")} AS franchise, name, kind, source, certainty, note, created_at FROM viewing_order x`, (r) => String(r.vorder), true],
    ["viewing_order_item", "viewingOrderItems", `SELECT ${UID("viewing_order", "x.order_id")} AS vorder, position, ${M("x")} AS uid, ${SGK("x.segment_id")} AS seg, ${EPK("x.episode_id")} AS ep, ${UID("story_part", "x.part_id")} AS part, ${UNK("x.unit_id")} AS unit, note FROM viewing_order_item x`, (r) => `${r.vorder}|${r.position}`, true],
    ["episode_meta", "episodeClassifications", `SELECT ${EPK("x.episode_id")} AS ep, canon, source, source_name, certainty, broadcast_on FROM episode_meta x`, (r) => String(r.ep), false],
    ["episode_review", "episodeReviews", `SELECT ${EPK("x.episode_id")} AS ep, body, note, spoiler, created_at FROM episode_review x`, (r) => String(r.ep), false],
    ["episode_rewatch", "episodeRewatches", `SELECT x.uid AS rewatch, ${EPK("x.episode_id")} AS ep, watched_on, rating, note, created_at FROM episode_rewatch x`, (r) => String(r.rewatch), false],
    ["adaptation_map", "adaptationMappings", `SELECT x.uid AS mapping, ${M("x")} AS uid, ${EPK("x.episode_id")} AS ep, ${UID("story_part", "x.part_id")} AS part, ${MU("x.source_media_id")} AS source_uid, ${UNK("x.from_unit_id")} AS from_unit, ${UNK("x.to_unit_id")} AS to_unit, from_label, to_label, precision, source, anime_original, note, created_at FROM adaptation_map x`, (r) => String(r.mapping), true],
    ["credit", "credits", `SELECT ${M("x")} AS uid, ${UID("character", "x.character_id")} AS character, person, role, language, source, position, favorite FROM credit x`, (r) => `${r.uid}|${r.role}|${r.person}|${r.character ?? ""}|${r.language ?? ""}|${r.position}`, true],
    ["theme_song", "themeSongs", `SELECT x.uid AS theme, ${M("x")} AS uid, ${SGK("x.segment_id")} AS seg, kind, number, title, artist, episodes, rating, favorite, note, source, created_at FROM theme_song x`, (r) => String(r.theme), true],
    ["media_pref", "languagePreferences", `SELECT ${M("x")} AS uid, audio, languages, note FROM media_pref x`, (r) => String(r.uid), true],
    ["character_relation", "characterRelations", `SELECT ${UID("character", "x.character_id")} AS character, ${UID("character", "x.other_id")} AS other, relation, ${MU("x.media_id")} AS uid, ${EPK("x.reveal_episode_id")} AS reveal_ep, ${UNK("x.reveal_unit_id")} AS reveal_unit, note, created_at FROM character_relation x`, (r) => `${r.character}|${r.other}|${r.relation}|${r.created_at}`, false],
    ["lore_entity", "loreEntities", `SELECT x.uid AS lore, ${UID("franchise", "x.franchise_id")} AS franchise, kind, name, aliases, description, image_url, ${MU("x.reveal_media_id")} AS reveal_uid, ${EPK("x.reveal_episode_id")} AS reveal_ep, ${UNK("x.reveal_unit_id")} AS reveal_unit, note, created_at FROM lore_entity x`, (r) => String(r.lore), false],
    ["lore_link", "loreLinks", `SELECT ${UID("lore_entity", "x.entity_id")} AS lore, subject, ${SUBJ("x.subject", "x.subject_id")} AS ref, relation, ${EPK("x.reveal_episode_id")} AS reveal_ep, ${UNK("x.reveal_unit_id")} AS reveal_unit, note, created_at FROM lore_link x`, (r) => `${r.lore}|${r.subject}|${r.ref}|${r.relation}`, false],
    ["subject_rating", "subjectRatings", `SELECT subject, ${SUBJ("x.subject", "x.subject_id")} AS ref, rating, review, favorite, created_at FROM subject_rating x`, (r) => `${r.subject}|${r.ref}`, false],
    ["subject_score", "subjectScores", `SELECT subject, ${SUBJ("x.subject", "x.subject_id")} AS ref, criterion, score, note FROM subject_score x`, (r) => `${r.subject}|${r.ref}|${r.criterion}`, false],
    ["rating_template", "ratingTemplates", `SELECT uid AS template, name, subject, kinds, criteria, is_default, created_at FROM rating_template`, (r) => String(r.template), false],
    ["rating_history", "ratingHistory", `SELECT subject, ${SUBJ("x.subject", "x.subject_id")} AS ref, criterion, score, context, recorded_at, note FROM rating_history x`, (r) => `${r.subject}|${r.ref}|${r.criterion ?? ""}|${r.recorded_at}`, false],
    ["game_item", "gameItems", `SELECT x.uid AS item, ${M("x")} AS uid, ${UID("run", "x.run_id")} AS run, ${UID("game_item", "x.parent_id")} AS parent, kind, title, position, optional, state, done_at, spoiler, note, source, created_at FROM game_item x`, (r) => String(r.item), true],
    ["run_detail", "playthroughDetails", `SELECT ${UID("run", "x.run_id")} AS run, (SELECT ${M("r")} FROM run r WHERE r.id = x.run_id) AS uid, difficulty, mode, main_status, optional_percent, achievements_done, achievements_total, ending, platform, mods FROM run_detail x`, (r) => String(r.run), true],
    ["moment", "moments", `SELECT x.uid AS moment, ${M("x")} AS uid, ${SGK("x.segment_id")} AS seg, ${EPK("x.episode_id")} AS ep, ${UNK("x.unit_id")} AS unit, ${UID("story_part", "x.part_id")} AS part, ${UID("game_item", "x.game_item_id")} AS item, position_label, timestamp_sec, kind, title, description, quote, rating, favorite, spoiler, tags, link_url, note, created_at FROM moment x`, (r) => String(r.moment), true],
    ["moment_character", "momentCharacters", `SELECT ${UID("moment", "x.moment_id")} AS moment, ${UID("character", "x.character_id")} AS character FROM moment_character x`, (r) => `${r.moment}|${r.character}`, false],
    ["moment_list", "momentCollections", `SELECT uid AS list, name, note, created_at FROM moment_list`, (r) => String(r.list), false],
    ["moment_list_item", "momentCollectionItems", `SELECT ${UID("moment_list", "x.list_id")} AS list, ${UID("moment", "x.moment_id")} AS moment, position FROM moment_list_item x`, (r) => `${r.list}|${r.moment}`, false],
    ["memory", "memories", `SELECT uid AS memory, title, body, kind, date_precision, on_day, to_day, place, favorite, share_ash, created_at FROM memory`, (r) => String(r.memory), false],
    ["memory_link", "memoryLinks", `SELECT ${UID("memory", "x.memory_id")} AS memory, subject, ${SUBJ("x.subject", "x.subject_id")} AS ref FROM memory_link x`, (r) => `${r.memory}|${r.subject}|${r.ref}`, false],
    ["wiki_note", "wikiNotes", `SELECT uid AS note, slug, title, body, kind, verification, subject, CASE WHEN x.subject IS NULL THEN NULL ELSE ${SUBJ("x.subject", "x.subject_id")} END AS ref, ${MU("x.reveal_media_id")} AS reveal_uid, ${EPK("x.reveal_episode_id")} AS reveal_ep, ${UNK("x.reveal_unit_id")} AS reveal_unit, tags, business_relevant, created_at FROM wiki_note x`, (r) => String(r.note), false],
    ["wiki_link", "wikiLinks", `SELECT ${UID("wiki_note", "x.note_id")} AS note, subject, ${SUBJ("x.subject", "x.subject_id")} AS ref FROM wiki_link x`, (r) => `${r.note}|${r.subject}|${r.ref}`, false],
    ["wiki_revision", "wikiRevisions", `SELECT ${UID("wiki_note", "x.note_id")} AS note, title, body, saved_at FROM wiki_revision x`, (r) => `${r.note}|${r.saved_at}`, false],
    ["hall_of_fame", "hallOfFame", `SELECT uid AS entry, category, subject, ${SUBJ("x.subject", "x.subject_id")} AS ref, position, note, inducted_on, created_at FROM hall_of_fame x`, (r) => String(r.entry), false],
    ["award_ceremony", "awardCeremonies", `SELECT uid AS ceremony, name, year, from_day, to_day, status, note, finalized_at, created_at FROM award_ceremony`, (r) => String(r.ceremony), false],
    ["award_category", "awardCategories", `SELECT ${UID("award_ceremony", "x.ceremony_id")} AS ceremony, name, subject, kinds, position, note FROM award_category x`, (r) => `${r.ceremony}|${r.name}|${r.position}`, false],
    ["award_nominee", "awardNominees", `SELECT (SELECT w.uid || '|' || c.name || '|' || c.position FROM award_category c JOIN award_ceremony w ON w.id = c.ceremony_id WHERE c.id = x.category_id) AS category, subject, ${SUBJ("x.subject", "x.subject_id")} AS ref, status, position, note, created_at FROM award_nominee x`, (r) => `${r.category}|${r.subject}|${r.ref}`, false],
    ["review_dismissal", "metadataReviewDismissals", `SELECT key, dismissed_at FROM review_dismissal`, (r) => String(r.key), false],
    ["import_batch", "importBatches", `SELECT uid AS batch, source, label, status, summary, created_at, applied_at, rolled_back_at FROM import_batch`, (r) => String(r.batch), false],
    ["passkey", "passkeys", `SELECT credential_id, public_key, name, created_at, revoked_at FROM passkey`, (r) => String(r.credential_id), false],
    ["bridge_connection", "connectedApps", `SELECT uid AS connection, app, label, base_url, status, protocol_version, created_at, revoked_at FROM bridge_connection`, (r) => String(r.connection), false],
    ["bridge_scope", "connectedAppScopes", `SELECT ${UID("bridge_connection", "x.connection_id")} AS connection, scope, direction, granted_at, revoked_at FROM bridge_scope x`, (r) => `${r.connection}|${r.scope}|${r.direction}`, false],
    ["bridge_event", "syncHistory", `SELECT event_id, ${UID("bridge_connection", "x.connection_id")} AS connection, direction, type, resource, resource_id, origin_app, lineage, payload_hash, created_at FROM bridge_event x WHERE type <> 'feed.pull'`, (r) => String(r.event_id), false],
    ["bridge_record", "importedAppRecords", `SELECT origin_app, origin_id, kind, data, version, received_at, deleted_at FROM bridge_record`, (r) => `${r.origin_app}|${r.origin_id}|${r.kind}`, false],
  ];
  for (const [table, name, sql, key, perTitle] of S4) if (has(table)) domain(name, q(db, sql), key, perTitle ? (r) => (r.uid ? String(r.uid) : null) : undefined);
  // Arena matches and board entries on subjects added in Sprint 04 (the older domains don't describe them).
  if (has("story_part")) {
    domain("arenaMatchesS4", q(db, `SELECT uid AS match, subject, scope, result, created_at, undone_at, ${SUBJ("x.subject", "x.left_id")} AS left_ref, ${SUBJ("x.subject", "x.right_id")} AS right_ref FROM arena_match x WHERE subject IN ('story_part','moment','game_item','lore')`), (r) => String(r.match));
    domain("boardEntriesS4", q(db, `SELECT b.name AS board, b.created_at AS board_created, x.entity, x.tier, x.position, x.added_at, ${SUBJ("x.entity", "x.entity_id")} AS ref FROM board_entry x JOIN ranking_board b ON b.id = x.board_id WHERE x.entity IN ('story_part','moment','game_item','lore')`), (r) => `${r.board}|${r.board_created}|${r.entity}|${r.ref}`);
  }
  // Sprint 04 columns on older tables: only rows that use them, so an older library compares equal.
  const hasCol = (t: string, c: string) => has(t) && q(db, `PRAGMA table_info(${t})`).some((x) => x.name === c);
  if (hasCol("character", "aliases"))
    domain("characterVersions", q(db, `SELECT uid AS character, aliases, version_label, ${UID("character", "x.version_of")} AS version_of, ${UID("franchise", "x.franchise_id")} AS franchise FROM character x WHERE aliases <> '[]' OR version_label IS NOT NULL OR version_of IS NOT NULL OR franchise_id IS NOT NULL`), (r) => String(r.character));
  if (hasCol("character_role", "first_certainty"))
    domain("characterFirstAppearances", q(db, `SELECT ${UID("character", "x.character_id")} AS character, ${M("x")} AS uid, ${SGK("x.first_segment_id")} AS seg, ${EPK("x.first_episode_id")} AS ep, ${UNK("x.first_unit_id")} AS unit, first_certainty, continuity FROM character_role x WHERE first_segment_id IS NOT NULL OR first_episode_id IS NOT NULL OR first_unit_id IS NOT NULL OR first_certainty <> 'unknown' OR continuity <> 'main'`), (r) => `${r.character}|${r.uid}`, (r) => String(r.uid));
  if (hasCol("rating_criterion", "description"))
    domain("criterionDescriptions", q(db, `SELECT key, description FROM rating_criterion WHERE description <> ''`), (r) => String(r.key));
  if (hasCol("media_detail", "subtype"))
    domain("titleSubtypes", q(db, `SELECT ${M("d")} AS uid, subtype, track_template FROM media_detail d WHERE subtype IS NOT NULL OR track_template IS NOT NULL`), (r) => String(r.uid), (r) => String(r.uid));
  if (hasCol("media_access", "wishlist"))
    domain("collectionOwnership", q(db, `SELECT uid AS access_uid, ${M("a")} AS uid, condition, price_cents, currency, acquired_on, wishlist, collector, shelf FROM media_access a WHERE condition IS NOT NULL OR price_cents IS NOT NULL OR currency IS NOT NULL OR acquired_on IS NOT NULL OR wishlist <> 0 OR collector <> 0 OR shelf IS NOT NULL`), (r) => String(r.access_uid), (r) => String(r.uid));
  if (hasCol("goal", "kind"))
    domain("challenges", q(db, `SELECT metric, period, period_key, title, kind, CASE WHEN ref LIKE 'list:%' THEN COALESCE((SELECT 'list:' || l.name || '|' || l.created_at FROM list l WHERE l.id = CAST(substr(goal.ref, 6) AS INTEGER)), ref) || CASE WHEN ref LIKE '%:all' THEN ':all' ELSE '' END ELSE ref END AS ref, starts_on, ends_on, completed_at, archived_at, note, created_at FROM goal WHERE title IS NOT NULL OR kind <> 'metric' OR ref IS NOT NULL OR starts_on IS NOT NULL OR ends_on IS NOT NULL OR completed_at IS NOT NULL OR archived_at IS NOT NULL OR note <> ''`), (r) => `${r.metric}|${r.period}|${r.period_key}|${r.created_at}`);
  if (hasCol("import_record", "batch_id"))
    domain("importRecordBatches", q(db, `SELECT source, external_id, ${UID("import_batch", "i.batch_id")} AS batch, fields FROM import_record i WHERE batch_id IS NOT NULL OR fields IS NOT NULL`), (r) => `${r.source}|${r.external_id}`);

  // ---- Sprint 05: every new kind of personal record, by stable reference ----
  const S5SUBJ = (kind: string, id: string) => `CASE ${kind}
          WHEN 'journal' THEN ${UID("journal_entry", id)} WHEN 'draft' THEN ${UID("draft", id)} WHEN 'tournament' THEN ${UID("tournament", id)}
          WHEN 'matchup' THEN ${UID("matchup", id)} WHEN 'faction' THEN ${UID("lore_entity", id)} WHEN 'award' THEN ${UID("award_ceremony", id)}
          WHEN 'board' THEN (SELECT name || '|' || created_at FROM ranking_board WHERE id = ${id}) WHEN 'ranking' THEN (SELECT name || '|' || created_at FROM ranking_board WHERE id = ${id})
          WHEN 'challenge' THEN (SELECT metric || '|' || period || '|' || period_key FROM goal WHERE id = ${id}) WHEN 'goal' THEN (SELECT metric || '|' || period || '|' || period_key FROM goal WHERE id = ${id})
          WHEN 'review' THEN ${MU(id)} WHEN 'genre' THEN (SELECT name FROM genre WHERE id = ${id}) WHEN 'list' THEN (SELECT name || '|' || created_at FROM list WHERE id = ${id})
          WHEN 'custom' THEN NULL
          ELSE ${SUBJ(kind, id)} END`;
  const ENTRANT = (id: string) => `(SELECT t.uid || '|' || e.seed FROM tournament_entrant e JOIN tournament t ON t.id = e.tournament_id WHERE e.id = ${id})`;
  const hasColS5 = (t: string, c: string) => has(t) && q(db, `PRAGMA table_info(${t})`).some((x) => x.name === c);
  const S5: [string, string, string, ((r: Row) => string), boolean][] = [
    ["history_event", "historyEvents", `SELECT uid AS event, occurred_at, recorded_at, kind, subject, CASE WHEN x.subject_id IS NULL THEN NULL ELSE ${S5SUBJ("x.subject", "x.subject_id")} END AS ref, ${M("x")} AS uid, before_json, after_json, source, note FROM history_event x`, (r) => String(r.event), true],
    ["taste_snapshot", "tasteSnapshots", `SELECT period_key, taken_at, data FROM taste_snapshot`, (r) => String(r.period_key), false],
    ["external_rating", "externalRatings", `SELECT ${M("x")} AS uid, provider, value, scale_max, votes, retrieved_at, provenance FROM external_rating x`, (r) => `${r.uid}|${r.provider}`, true],
    ["rating_reflection", "ratingReflections", `SELECT x.uid AS reflection, ${M("x")} AS uid, body, tags, created_at, updated_at, deleted_at FROM rating_reflection x`, (r) => String(r.reflection), true],
    ["draft", "drafts", `SELECT uid AS draft, name, pool, rules, rounds, order_mode, budget, status, ${UID("draft", "x.copied_from")} AS copied_from, created_at, updated_at, deleted_at FROM draft x`, (r) => String(r.draft), false],
    ["draft_participant", "draftParticipants", `SELECT ${UID("draft", "x.draft_id")} AS draft, name, position, is_owner FROM draft_participant x`, (r) => `${r.draft}|${r.position}`, false],
    ["draft_pick", "draftPicks", `SELECT ${UID("draft", "x.draft_id")} AS draft, pick_no, (SELECT position FROM draft_participant WHERE id = x.participant_id) AS seat, entity, ${S5SUBJ("x.entity", "x.entity_id")} AS ref, custom_label, slot, cost, created_at FROM draft_pick x`, (r) => `${r.draft}|${r.pick_no}`, false],
    ["tournament", "tournaments", `SELECT uid AS tournament, name, entrant_kind, format, seeding, status, ${UID("draft", "x.draft_id")} AS draft, rules, ${ENTRANT("x.champion_id")} AS champion, created_at, updated_at, completed_at, deleted_at FROM tournament x`, (r) => String(r.tournament), false],
    ["tournament_entrant", "tournamentEntrants", `SELECT ${UID("tournament", "x.tournament_id")} AS tournament, seed, entity, ${S5SUBJ("x.entity", "x.entity_id")} AS ref, custom_label, group_label FROM tournament_entrant x`, (r) => `${r.tournament}|${r.seed}`, false],
    ["tournament_match", "tournamentMatches", `SELECT ${UID("tournament", "x.tournament_id")} AS tournament, stage, round, slot, ${ENTRANT("x.a_id")} AS a, ${ENTRANT("x.b_id")} AS b, ${ENTRANT("x.winner_id")} AS winner, tiebreak, note, decided_at FROM tournament_match x`, (r) => `${r.tournament}|${r.stage}|${r.round}|${r.slot}`, false],
    ["tournament_log", "tournamentLog", `SELECT ${UID("tournament", "x.tournament_id")} AS tournament, (SELECT t.uid || '|' || m.stage || '|' || m.round || '|' || m.slot FROM tournament_match m JOIN tournament t ON t.id = m.tournament_id WHERE m.id = x.match_id) AS match, action, ${ENTRANT("x.winner_id")} AS winner, detail, at, x.tournament_id AS tid FROM tournament_log x`, (r) => `${r.tournament}|${r.at}|${r.action}|${r.match ?? ""}`, false],
    ["matchup", "matchups", `SELECT uid AS matchup, title, ${UID("character", "x.a_character_id")} AS a_character, ${UID("character", "x.b_character_id")} AS b_character, a_version, b_version, conditions, factors, conclusion, winner, created_at, updated_at, deleted_at FROM matchup x`, (r) => String(r.matchup), false],
    ["journal_entry", "journalEntries", `SELECT uid AS entry, title, body, entry_date, date_precision, moods, favourite, share_excerpt, share_approved_at, prompt_key, created_at, updated_at, deleted_at FROM journal_entry`, (r) => String(r.entry), false],
    ["journal_link", "journalLinks", `SELECT ${UID("journal_entry", "x.entry_id")} AS entry, subject, ${S5SUBJ("x.subject", "x.subject_id")} AS ref FROM journal_link x`, (r) => `${r.entry}|${r.subject}|${r.ref}`, false],
    ["journal_revision", "journalRevisions", `SELECT ${UID("journal_entry", "x.entry_id")} AS entry, title, body, saved_at FROM journal_revision x`, (r) => `${r.entry}|${r.saved_at}`, false],
    ["journal_attachment", "journalAttachments", `SELECT ${UID("journal_entry", "x.entry_id")} AS entry, url, caption, created_at FROM journal_attachment x`, (r) => `${r.entry}|${r.url}|${r.created_at}`, false],
    ["journal_prompt_dismissal", "journalPromptDismissals", `SELECT prompt_key, dismissed_at FROM journal_prompt_dismissal`, (r) => String(r.prompt_key), false],
    ["profile", "profile", `SELECT id, display_name, bio, avatar_url, banner_url, accent, sections, visibility, allow_index, updated_at FROM profile`, (r) => String(r.id), false],
    ["profile_item", "profileItems", `SELECT section, entity, ${S5SUBJ("x.entity", "x.entity_id")} AS ref, position FROM profile_item x`, (r) => `${r.section}|${r.entity}|${r.ref}`, false],
    ["profile_link", "profileLinks", `SELECT token_hash, label, created_at, revoked_at, last_viewed_at FROM profile_link`, (r) => String(r.token_hash), false],
    ["bridge_change", "bridgeChanges", `SELECT seq, resource, resource_id, op, changed_at FROM bridge_change`, (r) => String(r.seq), false],
    ["health_dismissal", "healthDismissals", `SELECT check_key, subject_id, dismissed_at, note FROM health_dismissal`, (r) => `${r.check_key}|${r.subject_id}`, false],
    // Receipts exist since Sprint 04; the resolution columns and the title link arrive in v35 (NULL before), so an older library compares equal.
    // v36: voice notes (transcript, optional audio, your approve/dismiss decisions) and the titles each mentions.
    ["voice_note", "voiceNotes", `SELECT uid AS note, mode, transcript, transcript_source, summary, duration_ms, language, context_path, ${M("x")} AS uid, spoiler, audio_url, audio_mime, audio_bytes, analysis, decisions, recorded_at, created_at, updated_at FROM voice_note x`, (r) => String(r.note), true],
    ["voice_note_link", "voiceNoteLinks", `SELECT ${UID("voice_note", "x.note_id")} AS note, ${M("x")} AS uid FROM voice_note_link x`, (r) => `${r.note}|${r.uid}`, true],
    ["sync_receipt", "syncReceipts", `SELECT op_id, device_id, action, args_hash, status, result, received_at, ${hasColS5("sync_receipt", "resolved_at") ? "resolved_at, resolution" : "NULL AS resolved_at, NULL AS resolution"}, ${hasColS5("sync_receipt", "media_id") ? M("x") : "NULL"} AS uid FROM sync_receipt x`, (r) => String(r.op_id), false],
  ];
  // Ids inside JSON (tournament log details, matchup story positions) are compared by stable reference.
  const S5_JSON: Record<string, (r: Row) => Row> = {
    tournamentLog: ({ tid, ...r }) => ({ ...r, detail: tournamentDetailOut(db, Number(tid), r.detail) }),
    matchups: (r) => ({ ...r, factors: matchupFactorsOut(db, r.factors) }),
  };
  for (const [table, name, sql, key, perTitle] of S5) if (has(table)) domain(name, S5_JSON[name] ? q(db, sql).map(S5_JSON[name]) : q(db, sql), key, perTitle ? (r) => (r.uid ? String(r.uid) : null) : undefined);
  // Recently deleted, still recoverable (undo snapshots). Listed as personal so a migration or a
  // full-backup restore proves they survived; a logical (JSON) backup can't carry them (they restore by
  // row id), which BACKUP_RESTORE_REPORT.md documents.
  if (has("undo_entry"))
    domain("recoverableDeletes", q(db, `SELECT token, label, created_at, restored_at, snapshot FROM undo_entry`).map((r) => ({ token: r.token, label: r.label, created_at: r.created_at, restored_at: r.restored_at, snapshot_sha256: sha(String(r.snapshot)) })), (r) => String(r.token));
  // Sprint 05 columns on bridge tables: only rows that use them (or carry delivery state), so an older library compares equal.
  if (hasCol("bridge_connection", "retention"))
    domain("connectedAppsS5", q(db, `SELECT uid AS connection, allowed_host, retention, last_sync_at, last_error FROM bridge_connection WHERE allowed_host IS NOT NULL OR retention <> 'keep' OR last_sync_at IS NOT NULL OR last_error IS NOT NULL`), (r) => String(r.connection));
  if (hasCol("bridge_cursor", "snapshot_complete"))
    domain("syncCursors", q(db, `SELECT ${UID("bridge_connection", "x.connection_id")} AS connection, stream, cursor, updated_at, snapshot_complete FROM bridge_cursor x`), (r) => `${r.connection}|${r.stream}`);
  if (hasCol("bridge_event", "ack"))
    domain("syncDelivery", q(db, `SELECT event_id, status, error, attempts, processed_at, scope, ack, next_attempt_at FROM bridge_event WHERE type <> 'feed.pull'`), (r) => String(r.event_id));
  if (hasCol("bridge_record", "authorized"))
    domain("importedAppRecordsS5", q(db, `SELECT origin_app, origin_id, kind, scope, authorized FROM bridge_record WHERE scope IS NOT NULL OR authorized <> 1`), (r) => `${r.origin_app}|${r.origin_id}|${r.kind}`);

  // New columns on old tables: only rows that use them, so an older library compares equal.
  if (has("list") && q(db, `PRAGMA table_info(list)`).some((c) => c.name === "kind"))
    domain("collectionDetails", q(db, `SELECT name, created_at, kind, rules, cover_url, favorite, note FROM list WHERE kind <> 'manual' OR rules IS NOT NULL OR cover_url IS NOT NULL OR favorite <> 0 OR note <> ''`), (r) => `${r.name}|${r.created_at}`);
  if (has("list_item") && q(db, `PRAGMA table_info(list_item)`).some((c) => c.name === "note"))
    domain("collectionItemNotes", q(db, `SELECT l.name AS list, l.created_at AS list_created, m.uid, i.note FROM list_item i JOIN list l ON l.id = i.list_id JOIN media m ON m.id = i.media_id WHERE i.note <> ''`), (r) => `${r.list}|${r.list_created}|${r.uid}`, (r) => String(r.uid));
  if (q(db, `PRAGMA table_info(arc)`).some((c) => c.name === "scope"))
    domain("arcScopes", q(db, `SELECT m.uid, a.name, a.first_ep, a.scope FROM arc a JOIN media m ON m.id = a.media_id WHERE a.scope <> 'episode'`), (r) => `${r.uid}|${r.name}|${r.first_ep}`, (r) => String(r.uid));
  if (has("ranking_board") && q(db, `PRAGMA table_info(ranking_board)`).some((c) => c.name === "subject"))
    domain("boardSubjects", q(db, `SELECT name, created_at, subject FROM ranking_board WHERE subject <> 'media'`), (r) => `${r.name}|${r.created_at}`);
  domain("dismissedRecommendations", q(db, `SELECT key, title, dismissed_at FROM recommendation_dismissed`), (r) => String(r.key));

  const perTitle: Record<string, string> = {};
  for (const [uid, parts] of [...perTitleParts.entries()].sort(([a], [b]) => a.localeCompare(b))) perTitle[uid] = sha(parts.sort().join("\n"));
  const perTitleDomains: Record<string, Record<string, string>> = {};
  for (const [uid, doms] of [...perTitleByDomain.entries()].sort(([a], [b]) => a.localeCompare(b)))
    perTitleDomains[uid] = Object.fromEntries([...doms.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, lines]) => [d, sha(lines.sort().join("\n"))]));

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
    ...(has("activity_session")
      ? {
          sessions: n(db, `SELECT COUNT(*) n FROM activity_session`),
          runs: n(db, `SELECT COUNT(*) n FROM run`),
          editions: n(db, `SELECT COUNT(*) n FROM edition`),
          readingUnits: n(db, `SELECT COUNT(*) n FROM reading_unit`),
          readingUnitsRead: n(db, `SELECT COUNT(*) n FROM reading_mark WHERE state = 'read'`),
          milestones: n(db, `SELECT COUNT(*) n FROM milestone`),
          criterionScores: n(db, `SELECT COUNT(*) n FROM criterion_score`),
          characters: n(db, `SELECT COUNT(*) n FROM character`),
          franchises: n(db, `SELECT COUNT(*) n FROM franchise`),
          relations: n(db, `SELECT COUNT(*) n FROM media_relation`),
          queueItems: n(db, `SELECT COUNT(*) n FROM queue_item`),
          plans: n(db, `SELECT COUNT(*) n FROM plan_event`),
          releaseEvents: n(db, `SELECT COUNT(*) n FROM release_event`),
          spaces: n(db, `SELECT COUNT(*) n FROM space`),
          services: n(db, `SELECT COUNT(*) n FROM service`),
        }
      : {}),
    externalIds: has("media_external_id") ? n(db, `SELECT COUNT(*) n FROM media_external_id`) : 0,
    titlesWithUploadedPoster: n(db, `SELECT COUNT(*) n FROM media WHERE poster_url LIKE '/api/uploads/%' OR backdrop_url LIKE '/api/uploads/%'`),
  };

  // Every uploaded file any record points at. Sprint 05: found by scanning EVERY url/image column of
  // every non-volatile table (posters, backdrops, character and lore images, franchise posters,
  // reading-unit and collection covers, moment links, journal attachments, profile avatar and banner…),
  // so a new column can't be forgotten.
  const usedBy: Record<string, string[]> = {};
  for (const t of q(db, `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`) as { name: string }[]) {
    if (VOLATILE_TABLES.has(t.name)) continue;
    const cols = (q(db, `PRAGMA table_info("${t.name}")`) as { name: string; type: string }[]).filter((c) => /(^|_)(url|image|avatar|banner|cover|poster|backdrop|attachment)(_|$)/i.test(c.name) && !/int|real/i.test(c.type));
    for (const c of cols)
      for (const r of q(db, `SELECT DISTINCT "${c.name}" AS u FROM "${t.name}" WHERE "${c.name}" LIKE '/api/uploads/%'`) as { u: string }[]) {
        const name = r.u.slice("/api/uploads/".length).split(/[?#]/)[0];
        (usedBy[name] ??= []).includes(`${t.name}.${c.name}`) || usedBy[name].push(`${t.name}.${c.name}`);
      }
  }
  const referenced = Object.keys(usedBy).sort();
  let checksums: Record<string, string | null> | undefined;
  let missing: string[] | undefined;
  if (opts.uploadsDir) {
    checksums = {};
    missing = [];
    for (const f of referenced) {
      const p = path.resolve(opts.uploadsDir, f);
      const inside = p.startsWith(path.resolve(opts.uploadsDir) + path.sep);
      if (!inside || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
        checksums[f] = null;
        missing.push(f);
      } else checksums[f] = crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
    }
  }

  return {
    format: INVENTORY_FORMAT,
    version: INVENTORY_VERSION,
    generatedAt: new Date().toISOString(),
    database: { schemaVersion, sqliteVersion: String((db.prepare(`SELECT sqlite_version() v`).get() as { v: string }).v), pageSize, pageCount, bytes: opts.bytes ?? pageSize * pageCount },
    tables: tableFingerprints(db),
    summary,
    personal,
    perTitle,
    perTitleDomains,
    uploads: { referenced, ...(checksums ? { checksums, missing } : {}), usedBy: Object.fromEntries(referenced.map((f) => [f, usedBy[f].sort()])) },
  };
}

export interface InventoryDiff {
  identical: boolean;
  personalIdentical: boolean;
  personal: { domain: string; before: number | null; after: number | null }[];
  /** Kinds of record the older database couldn't hold at all (new schema), now present. Not a loss. */
  personalNew: { domain: string; after: number }[];
  tables: { table: string; before: number | null; after: number | null; volatile: boolean }[];
  titlesMissing: string[];
  titlesAdded: string[];
  titlesChanged: string[];
  /** For changed titles (format 2 inventories): which kinds of record changed. */
  titleDomainsChanged: Record<string, string[]>;
  /** Uploaded files referenced before but not after, missing after, or with a different checksum (when both inventories have checksums). */
  uploads: { unreferenced: string[]; missingAfter: string[]; checksumChanged: string[] };
}

/**
 * Compare two inventories. `personalIdentical` is the bar a migration or restore must
 * meet: every personal fingerprint equal. Counts alone are never treated as proof.
 * A domain the "before" inventory doesn't have at all came from a newer schema; it is
 * listed in `personalNew`, never silently ignored, and never counted as a loss.
 */
export function compareInventories(before: Inventory, after: Inventory): InventoryDiff {
  const personal: InventoryDiff["personal"] = [];
  const personalNew: InventoryDiff["personalNew"] = [];
  const newDomains = new Set<string>();
  for (const d of new Set([...Object.keys(before.personal), ...Object.keys(after.personal)])) {
    const a = before.personal[d], b = after.personal[d];
    if (!a) {
      newDomains.add(d);
      if (b && b.count > 0) personalNew.push({ domain: d, after: b.count });
      continue;
    }
    if (!b && a.count === 0) continue;
    if (a.sha256 !== b?.sha256) personal.push({ domain: d, before: a.count, after: b?.count ?? null });
  }
  const tables: InventoryDiff["tables"] = [];
  for (const t of new Set([...Object.keys(before.tables), ...Object.keys(after.tables)])) {
    const a = before.tables[t], b = after.tables[t];
    if ((!a && b?.rows === 0) || (!b && a?.rows === 0)) continue;
    if (a?.sha256 !== b?.sha256) tables.push({ table: t, before: a?.rows ?? null, after: b?.rows ?? null, volatile: Boolean(a?.volatile ?? b?.volatile) });
  }
  let titlesMissing: string[], titlesAdded: string[], titlesChanged: string[];
  const titleDomainsChanged: Record<string, string[]> = {};
  const bd = before.perTitleDomains, ad = after.perTitleDomains;
  if (bd && ad) {
    // Compare only kinds of record both databases can hold.
    const shared = (doms: Record<string, string>) => Object.entries(doms).filter(([d]) => !newDomains.has(d));
    const present = (doms: Record<string, string> | undefined) => Boolean(doms && shared(doms).length);
    titlesMissing = Object.keys(bd).filter((u) => present(bd[u]) && !present(ad[u]));
    titlesAdded = Object.keys(ad).filter((u) => present(ad[u]) && !present(bd[u]));
    titlesChanged = [];
    for (const u of Object.keys(bd)) {
      if (!ad[u]) continue;
      const changed = [...new Set([...shared(bd[u]).map(([d]) => d), ...shared(ad[u]).map(([d]) => d)])].filter((d) => bd[u][d] !== ad[u][d]);
      if (changed.length) {
        titlesChanged.push(u);
        titleDomainsChanged[u] = changed.sort();
      }
    }
  } else {
    // An inventory made by older code: compare the format-1 per-title fingerprints.
    const bt = before.perTitle, at = after.perTitle;
    titlesMissing = Object.keys(bt).filter((u) => !(u in at));
    titlesAdded = Object.keys(at).filter((u) => !(u in bt));
    titlesChanged = Object.keys(bt).filter((u) => u in at && bt[u] !== at[u]);
  }
  const bu = before.uploads ?? { referenced: [] }, au = after.uploads ?? { referenced: [] };
  const uploads = {
    unreferenced: bu.referenced.filter((f) => !au.referenced.includes(f)),
    missingAfter: (au.missing ?? []).filter((f) => !(bu.missing ?? []).includes(f)),
    checksumChanged: bu.checksums && au.checksums ? Object.keys(bu.checksums).filter((f) => bu.checksums![f] && f in au.checksums! && au.checksums![f] && au.checksums![f] !== bu.checksums![f]) : [],
  };
  const uploadsOk = !uploads.unreferenced.length && !uploads.missingAfter.length && !uploads.checksumChanged.length;
  return {
    identical: personal.length === 0 && tables.length === 0 && uploadsOk,
    personalIdentical: personal.length === 0 && !titlesMissing.length && !titlesChanged.length && !titlesAdded.length && uploadsOk,
    personal,
    personalNew,
    tables,
    titlesMissing,
    titlesAdded,
    titlesChanged,
    titleDomainsChanged,
    uploads,
  };
}
