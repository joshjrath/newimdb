import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { positionsRevealed, roleRowsFor, rolesRevealed } from "../../spoiler/guard";
import type { SearchHit } from "../contracts";
import { shieldOn, visibleMask, type Positioned, type SpoilerLevel } from "../memory/visibility";
import { bridgeSearchRecords } from "./bridge";

/**
 * Global Search 2.0.
 *
 * `search_index` (FTS5, migration 32) is DERIVED from your records and can be thrown away and
 * rebuilt at any time; it is never a source of truth and is excluded from personal fingerprints.
 * Each kind keeps a fingerprint row (kind '__fp') so a stale kind is rebuilt lazily before a search;
 * write paths in the memory area also upsert their rows immediately.
 *
 * Spoilers and permissions are checked twice: candidates are filtered against live records before
 * ranking is cut (query time), and the final hits are re-resolved from the live tables (response
 * time), so a deleted or newly-hidden record never appears and hidden text is never in a snippet.
 */
export const SEARCH_KINDS = [
  "media", "character", "franchise", "lore", "episode", "season", "arc", "chapter", "review", "ranking", "moment", "wiki", "memory", "collection", "activity", "release",
  // Sprint 05
  "journal", "draft", "tournament", "matchup", "profile", "history", "bridge",
] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];
export const KIND_LABEL: Record<SearchKind, string> = {
  media: "Titles", character: "Characters", franchise: "Franchises", lore: "Lore", episode: "Episodes", season: "Seasons", arc: "Arcs", chapter: "Chapters & issues",
  review: "Reviews & notes", ranking: "Rankings", moment: "Moments", wiki: "Wiki", memory: "Memories", collection: "Collections", activity: "Activity", release: "Releases",
  journal: "Journal", draft: "Drafts", tournament: "Tournaments", matchup: "Matchups", profile: "Profile", history: "Time Machine", bridge: "Connected apps",
};
const WEIGHT: Record<SearchKind, number> = {
  media: 3, character: 2.2, franchise: 2.4, lore: 1.8, wiki: 1.8, moment: 1.7, memory: 1.6, collection: 1.5, ranking: 1.4, season: 1.2, arc: 1.3, episode: 1, chapter: 1, review: 1.1, activity: 0.8, release: 1.1,
  journal: 1.7, draft: 1.3, tournament: 1.4, matchup: 1.3, profile: 1, history: 0.7, bridge: 0.9,
};

/**
 * Where Sprint 05 hits link to (one place, so the integrator can align them with the pages the
 * Journal, Play and History areas ship).
 */
export const S5_SEARCH_HREFS = {
  journal: (id: number) => `/journal?entry=${id}`,
  draft: (id: number) => `/arena/drafts/${id}`,
  tournament: (id: number) => `/arena/tournaments/${id}`,
  matchup: (id: number) => `/arena/matchups/${id}`,
  profile: () => `/profile`,
  history: (id: number) => `/history?event=${id}`,
};

/** Time Machine event kinds, in words (kind → label). Unknown kinds show as "Change". */
export const HISTORY_KIND_LABEL: Record<string, string> = {
  rating_changed: "Rating changed", status_changed: "Status changed", started: "Started", completed: "Completed", review_edited: "Review edited",
  rewatch_logged: "Rewatch logged", favourite_added: "Favourite added", favourite_removed: "Favourite removed", character_rated: "Character rated",
  rank_changed: "Rank changed", award_finalized: "Award finalised", franchise_milestone: "Franchise milestone", journal_written: "Journal entry written",
  moment_recorded: "Moment recorded", challenge_completed: "Challenge completed",
};

/** Source of each kind: `sql` returns (ref, title, body) rows; `%W` is replaced by an optional filter on the id. */
interface Source { kind: SearchKind; refKey: string; sql: string; fp: string; requires?: string }
const SOURCES: Source[] = [
  { kind: "media", refKey: "m.id", sql: `SELECT m.id AS ref, m.title AS title, trim(COALESCE(m.original_title, '') || ' ' || COALESCE(m.year, '') || ' ' || COALESCE((SELECT group_concat(a.title, ' ') FROM media_alias a WHERE a.media_id = m.id), '') || ' ' || COALESCE((SELECT group_concat(c.name, ' ') FROM media_creator c WHERE c.media_id = m.id), '')) AS body FROM media m WHERE 1 %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') || ':' || (SELECT COUNT(*) || TOTAL(length(title)) FROM media_alias) FROM media` },
  { kind: "character", refKey: "c.id", sql: `SELECT c.id AS ref, c.name AS title, trim(COALESCE((SELECT group_concat(value, ' ') FROM json_each(c.aliases)), '') || ' ' || COALESCE(c.version_label, '') || ' ' || COALESCE(c.description, '')) AS body FROM character c WHERE 1 %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM character` },
  { kind: "franchise", refKey: "f.id", sql: `SELECT f.id AS ref, f.name AS title, COALESCE(f.description, '') AS body FROM franchise f WHERE 1 %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM franchise` },
  { kind: "lore", refKey: "l.id", sql: `SELECT l.id AS ref, l.name AS title, trim(l.kind || ' ' || COALESCE((SELECT group_concat(value, ' ') FROM json_each(l.aliases)), '') || ' ' || l.description) AS body FROM lore_entity l WHERE 1 %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM lore_entity` },
  { kind: "episode", refKey: "e.id", sql: `SELECT e.id AS ref, e.title AS title, COALESCE(e.overview, '') AS body FROM episode e WHERE e.title IS NOT NULL AND e.title <> '' %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(id), 0) || ':' || TOTAL(length(title)) || ':' || TOTAL(length(overview)) FROM episode` },
  { kind: "season", refKey: "s.id", sql: `SELECT s.id AS ref, COALESCE(s.label, 'Season ' || s.season_number) AS title, (SELECT title FROM media WHERE id = s.media_id) AS body FROM segment s WHERE 1 %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM segment` },
  { kind: "arc", refKey: "x.ref", sql: `SELECT * FROM (SELECT 'p' || p.id AS ref, p.name AS title, p.kind || ' ' || p.note AS body FROM story_part p UNION ALL SELECT 'a' || a.id AS ref, a.name AS title, 'arc' AS body FROM arc a) x WHERE 1 %W`, fp: `SELECT (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM story_part) || ':' || (SELECT COUNT(*) || ':' || COALESCE(MAX(id), 0) || ':' || TOTAL(length(name)) FROM arc)` },
  { kind: "chapter", refKey: "u.id", sql: `SELECT u.id AS ref, u.title AS title, u.kind || ' ' || u.number AS body FROM reading_unit u WHERE u.title IS NOT NULL AND u.title <> '' %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(id), 0) || ':' || TOTAL(length(title)) FROM reading_unit` },
  { kind: "review", refKey: "r.media_id", sql: `SELECT r.media_id AS ref, (SELECT title FROM media WHERE id = r.media_id) AS title, trim(COALESCE(r.body, '') || ' ' || COALESCE((SELECT group_concat(note, ' ') FROM watch_log w WHERE w.media_id = r.media_id AND note IS NOT NULL AND note <> ''), '')) AS body FROM review r WHERE ((r.body IS NOT NULL AND r.body <> '') OR EXISTS (SELECT 1 FROM watch_log w WHERE w.media_id = r.media_id AND note IS NOT NULL AND note <> '')) %W`, fp: `SELECT (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') || ':' || TOTAL(length(body)) FROM review) || ':' || (SELECT COUNT(*) || TOTAL(length(note)) FROM watch_log)` },
  { kind: "ranking", refKey: "b.id", sql: `SELECT b.id AS ref, b.name AS title, b.subject || ' ' || b.mode AS body FROM ranking_board b WHERE 1 %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM ranking_board` },
  { kind: "moment", refKey: "mo.id", sql: `SELECT mo.id AS ref, mo.title AS title, trim(mo.description || ' ' || COALESCE(mo.quote, '') || ' ' || COALESCE((SELECT group_concat(value, ' ') FROM json_each(mo.tags)), '') || ' ' || mo.note) AS body FROM moment mo WHERE 1 %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM moment` },
  { kind: "wiki", refKey: "w.id", sql: `SELECT w.id AS ref, w.title AS title, trim(w.body || ' ' || COALESCE((SELECT group_concat(value, ' ') FROM json_each(w.tags)), '')) AS body FROM wiki_note w WHERE 1 %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM wiki_note` },
  { kind: "memory", refKey: "y.id", sql: `SELECT y.id AS ref, y.title AS title, trim(y.body || ' ' || COALESCE(y.place, '') || ' ' || y.kind) AS body FROM memory y WHERE 1 %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM memory` },
  { kind: "collection", refKey: "x.ref", sql: `SELECT * FROM (SELECT 'l' || l.id AS ref, l.name AS title, COALESCE(l.description, '') || ' ' || COALESCE(l.note, '') AS body FROM list l UNION ALL SELECT 'm' || ml.id AS ref, ml.name AS title, 'moments ' || ml.note AS body FROM moment_list ml) x WHERE 1 %W`, fp: `SELECT (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM list) || ':' || (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM moment_list)` },
  { kind: "activity", refKey: "a.id", sql: `SELECT a.id AS ref, (SELECT title FROM media WHERE id = a.media_id) AS title, a.note AS body FROM activity_session a WHERE a.note IS NOT NULL AND a.note <> '' %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM activity_session` },
  // ---- Sprint 05 (tables from migration 35; skipped on older schemas) ----
  // Journal: private; deleted entries are never indexed. Title, body and moods.
  { kind: "journal", requires: "journal_entry", refKey: "j.id", sql: `SELECT j.id AS ref, CASE WHEN trim(j.title) <> '' THEN j.title ELSE substr(j.body, 1, 80) END AS title, trim(j.body || ' ' || COALESCE((SELECT group_concat(value, ' ') FROM json_each(j.moods)), '')) AS body FROM journal_entry j WHERE j.deleted_at IS NULL %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') || ':' || TOTAL(deleted_at IS NOT NULL) FROM journal_entry` },
  // Drafts and tournaments: names, participants, custom entries and the TITLES of picked works.
  // Character names are deliberately not indexed (a hidden character must not be findable here).
  { kind: "draft", requires: "draft", refKey: "d.id", sql: `SELECT d.id AS ref, d.name AS title, trim(d.pool || ' draft ' || COALESCE((SELECT group_concat(name, ' ') FROM draft_participant WHERE draft_id = d.id), '') || ' ' || COALESCE((SELECT group_concat(COALESCE(p.custom_label, CASE p.entity WHEN 'media' THEN (SELECT title FROM media WHERE id = p.entity_id) WHEN 'franchise' THEN (SELECT name FROM franchise WHERE id = p.entity_id) END), ' ') FROM draft_pick p WHERE p.draft_id = d.id), '')) AS body FROM draft d WHERE d.deleted_at IS NULL %W`, fp: `SELECT (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') || ':' || TOTAL(deleted_at IS NOT NULL) FROM draft) || ':' || (SELECT COUNT(*) || ':' || COALESCE(MAX(id), 0) FROM draft_pick)` },
  { kind: "tournament", requires: "tournament", refKey: "t.id", sql: `SELECT t.id AS ref, t.name AS title, trim(t.entrant_kind || ' tournament ' || t.status || ' ' || COALESCE((SELECT group_concat(COALESCE(e.custom_label, CASE e.entity WHEN 'media' THEN (SELECT title FROM media WHERE id = e.entity_id) WHEN 'franchise' THEN (SELECT name FROM franchise WHERE id = e.entity_id) END), ' ') FROM tournament_entrant e WHERE e.tournament_id = t.id), '')) AS body FROM tournament t WHERE t.deleted_at IS NULL %W`, fp: `SELECT (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') || ':' || TOTAL(deleted_at IS NOT NULL) FROM tournament) || ':' || (SELECT COUNT(*) || ':' || COALESCE(MAX(id), 0) FROM tournament_entrant)` },
  // Matchups: hidden entirely when either character is hidden (checked at resolve time).
  { kind: "matchup", requires: "matchup", refKey: "x.id", sql: `SELECT x.id AS ref, x.title AS title, trim(x.a_version || ' ' || x.b_version || ' ' || x.conditions || ' ' || x.conclusion) AS body FROM matchup x WHERE x.deleted_at IS NULL %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') || ':' || TOTAL(deleted_at IS NOT NULL) FROM matchup` },
  // Profile: your own display name and bio (owner-only search; never a public surface).
  { kind: "profile", requires: "profile", refKey: "p.id", sql: `SELECT p.id AS ref, CASE WHEN trim(p.display_name) <> '' THEN p.display_name ELSE 'Your Entertainment Profile' END AS title, trim(p.bio || ' profile') AS body FROM profile p WHERE 1 %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM profile` },
  // Time Machine: kind label + the title (or subject) it's about, and your note. Values aren't indexed.
  { kind: "history", requires: "history_event", refKey: "h.id", sql: `SELECT h.id AS ref, COALESCE((SELECT title FROM media WHERE id = h.media_id), CASE h.subject WHEN 'franchise' THEN (SELECT name FROM franchise WHERE id = h.subject_id) WHEN 'board' THEN (SELECT name FROM ranking_board WHERE id = h.subject_id) END, h.subject) AS title, trim(replace(h.kind, '_', ' ') || ' ' || h.note) AS body FROM history_event h WHERE 1 %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(id), 0) FROM history_event` },
  { kind: "release", refKey: "r.id", sql: `SELECT r.id AS ref, COALESCE(r.title, (SELECT title FROM media WHERE id = r.media_id)) AS title, trim(r.kind || ' ' || COALESCE(r.date, '') || ' ' || COALESCE((SELECT title FROM media WHERE id = r.media_id), '')) AS body FROM release_event r WHERE 1 %W`, fp: `SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM release_event` },
];
/** Bridge records come from the Bridge area's authorisation function, not from SQL (see ./bridge). */
const BRIDGE_SOURCE: Source = { kind: "bridge", refKey: "", sql: "", fp: "" };
const SOURCE = new Map<SearchKind, Source>([...SOURCES.map((s) => [s.kind, s] as const), ["bridge", BRIDGE_SOURCE]]);

const hasIndex = (db: DB) => Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'search_index'`).get());
const hasTable = (db: DB, t: string) => Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t));
/** Sources whose tables exist in this database (Sprint 05 kinds are skipped on older schemas). */
const activeSources = (db: DB) => [...SOURCES.filter((s) => !s.requires || hasTable(db, s.requires)), BRIDGE_SOURCE];
const fpOf = (db: DB, s: Source) => {
  if (s === BRIDGE_SOURCE) {
    const rows = bridgeSearchRecords(db);
    return `${rows.length}:${rows.map((r) => `${r.ref}|${r.title.length}|${r.body.length}`).join(",").length}:${rows.map((r) => r.ref).join(",").slice(-200)}`;
  }
  return String((db.prepare(s.fp).pluck().get() as string | number | null) ?? "");
};

function fillKind(db: DB, s: Source, id?: string | number) {
  const ins = db.prepare(`INSERT INTO search_index (kind, ref, title, body) VALUES (?,?,?,?)`);
  if (s === BRIDGE_SOURCE) {
    for (const r of bridgeSearchRecords(db)) if ((id == null || r.ref === String(id)) && (r.title || r.body)) ins.run("bridge", r.ref, r.title, r.body);
    return;
  }
  if (s.requires && !hasTable(db, s.requires)) return;
  const rows = db.prepare(s.sql.replace("%W", id == null ? "" : `AND ${s.refKey} = ?`)).all(...(id == null ? [] : [id])) as { ref: string | number; title: string | null; body: string | null }[];
  for (const r of rows) if (r.title || r.body) ins.run(s.kind, String(r.ref), r.title ?? "", r.body ?? "");
}
function setFp(db: DB, kind: SearchKind, fp: string) {
  db.prepare(`DELETE FROM search_index WHERE kind = '__fp' AND ref = ?`).run(kind);
  db.prepare(`INSERT INTO search_index (kind, ref, title, body) VALUES ('__fp', ?, ?, '')`).run(kind, fp);
}

/** Throw the index away and build it again from your records. Idempotent. */
export function rebuildSearchIndex(db: DB = getDb()): { rows: number; kinds: number } {
  if (!hasIndex(db)) return { rows: 0, kinds: 0 };
  db.transaction(() => {
    db.prepare(`DELETE FROM search_index`).run();
    for (const s of activeSources(db)) {
      fillKind(db, s);
      setFp(db, s.kind, fpOf(db, s));
    }
  })();
  return { rows: (db.prepare(`SELECT COUNT(*) FROM search_index WHERE kind <> '__fp'`).pluck().get() as number), kinds: activeSources(db).length };
}

const lastCheck = new WeakMap<DB, string>();
/** Rebuild only the kinds whose records changed since they were indexed. Cheap when nothing changed. */
export function ensureSearchIndex(db: DB = getDb()): { rebuilt: SearchKind[] } {
  if (!hasIndex(db)) return { rebuilt: [] };
  // Skip even the fingerprint queries when this connection hasn't written anything since the last check.
  const stamp = `${db.prepare(`SELECT total_changes()`).pluck().get()}:${db.pragma("data_version", { simple: true })}`;
  if (lastCheck.get(db) === stamp) {
    // Bridge records live behind another area's authorisation (a permission can be revoked
    // without any write here), so that kind is re-checked on every search.
    const fp = fpOf(db, BRIDGE_SOURCE);
    const stored = db.prepare(`SELECT title FROM search_index WHERE kind = '__fp' AND ref = 'bridge'`).pluck().get() as string | undefined;
    if (stored === fp) return { rebuilt: [] };
    db.transaction(() => {
      db.prepare(`DELETE FROM search_index WHERE kind = 'bridge'`).run();
      fillKind(db, BRIDGE_SOURCE);
      setFp(db, "bridge", fp);
    })();
    lastCheck.set(db, `${db.prepare(`SELECT total_changes()`).pluck().get()}:${db.pragma("data_version", { simple: true })}`);
    return { rebuilt: ["bridge"] };
  }
  const stored = new Map((db.prepare(`SELECT ref, title FROM search_index WHERE kind = '__fp'`).all() as { ref: string; title: string }[]).map((r) => [r.ref, r.title]));
  const rebuilt: SearchKind[] = [];
  db.transaction(() => {
    for (const s of activeSources(db)) {
      const fp = fpOf(db, s);
      if (stored.get(s.kind) === fp) continue;
      db.prepare(`DELETE FROM search_index WHERE kind = ?`).run(s.kind);
      fillKind(db, s);
      setFp(db, s.kind, fp);
      rebuilt.push(s.kind);
    }
  })();
  lastCheck.set(db, `${db.prepare(`SELECT total_changes()`).pluck().get()}:${db.pragma("data_version", { simple: true })}`);
  return { rebuilt };
}

/** Incremental upsert of one record (called by write paths). Keeps that kind's fingerprint current. */
export function indexSubject(db: DB, kind: SearchKind, id: string | number) {
  const s = SOURCE.get(kind);
  if (!s || !hasIndex(db) || (s.requires && !hasTable(db, s.requires))) return;
  const stored = db.prepare(`SELECT title FROM search_index WHERE kind = '__fp' AND ref = ?`).pluck().get(kind) as string | undefined;
  db.prepare(`DELETE FROM search_index WHERE kind = ? AND ref = ?`).run(kind, String(id));
  fillKind(db, s, id);
  // Only advance the fingerprint if the kind was current before this write (otherwise leave it stale
  // so the next search rebuilds the whole kind).
  if (stored !== undefined) setFp(db, kind, fpOf(db, s));
}
export function removeFromIndex(db: DB, kind: SearchKind, id: string | number) {
  if (!hasIndex(db)) return;
  db.prepare(`DELETE FROM search_index WHERE kind = ? AND ref = ?`).run(kind, String(id));
  // Leave the fingerprint: an undo restores the row, and the changed count triggers a reindex.
}

// ---- query ------------------------------------------------------------------------------------

/** Turn free text into a safe FTS5 query: every word must match (prefix), no operators from input. */
export function ftsQuery(q: string): string | null {
  const words = q
    .normalize("NFKC")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0)
    .slice(0, 8);
  if (!words.length) return null;
  return words.map((w) => `"${w.replace(/"/g, "")}"*`).join(" AND ");
}

interface Candidate { kind: SearchKind; ref: string; rank: number; title: string; body: string }

/** Resolve candidates against LIVE records: returns card + visibility, or null when the record is gone. */
function resolve(db: DB, items: Candidate[], shield: boolean): (SearchHit & { visible: boolean; body: string })[] {
  const out: (SearchHit & { visible: boolean; body: string })[] = [];
  const positioned: Positioned[] = [];
  const pending: { hit: SearchHit & { visible: boolean; body: string }; pIdx: number | null; charId?: number }[] = [];
  const mediaOf = db.prepare(`SELECT id, title, type, poster_url FROM media WHERE id = ?`);
  type M = { id: number; title: string; type: MediaType; poster_url: string | null };
  const card = (c: Candidate, title: string, subtitle: string | null, href: string | null, image: string | null = null, mediaType: MediaType | null = null) =>
    ({ subject: "media" as const, id: 0, kind: c.kind, title, subtitle, href, imageUrl: image, mediaType, score: -c.rank * WEIGHT[c.kind], snippet: null, visible: true, body: c.body });
  for (const c of items) {
    const n = Number(c.ref.replace(/^[a-z]/, ""));
    let hit: (SearchHit & { visible: boolean; body: string }) | null = null;
    let pos: Positioned | null = null;
    let charId: number | undefined;
    switch (c.kind) {
      case "media": case "review": {
        const m = mediaOf.get(n) as M | undefined;
        if (m) hit = { ...card(c, m.title, c.kind === "review" ? "Your review & notes" : m.type, mediaHref(m), m.poster_url, m.type), id: m.id };
        break;
      }
      case "character": {
        const r = db.prepare(`SELECT id, name, image_url FROM character WHERE id = ?`).get(n) as { id: number; name: string; image_url: string | null } | undefined;
        if (r) (hit = { ...card(c, r.name, "Character", `/characters?c=${r.id}`, r.image_url), subject: "character", id: r.id }), (charId = r.id);
        break;
      }
      case "franchise": {
        const r = db.prepare(`SELECT id, name, poster_url FROM franchise WHERE id = ?`).get(n) as { id: number; name: string; poster_url: string | null } | undefined;
        if (r) hit = { ...card(c, r.name, "Franchise", `/franchises/${r.id}`, r.poster_url), subject: "franchise", id: r.id };
        break;
      }
      case "lore": {
        const r = db.prepare(`SELECT id, name, kind, image_url, reveal_media_id, reveal_episode_id, reveal_unit_id FROM lore_entity WHERE id = ?`).get(n) as { id: number; name: string; kind: string; image_url: string | null; reveal_media_id: number | null; reveal_episode_id: number | null; reveal_unit_id: number | null } | undefined;
        if (r) {
          hit = { ...card(c, r.name, r.kind, `/lore/${r.id}`, r.image_url), subject: "lore", id: r.id };
          if (r.reveal_media_id) pos = { mediaId: r.reveal_media_id, episodeId: r.reveal_episode_id, unitId: r.reveal_unit_id };
        }
        break;
      }
      case "episode": {
        const r = db.prepare(`SELECT e.id, e.number, s.season_number, s.label, s.media_id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ?`).get(n) as { id: number; number: number; season_number: number | null; label: string | null; media_id: number } | undefined;
        const m = r && (mediaOf.get(r.media_id) as M | undefined);
        if (r && m) {
          hit = { ...card(c, c.title, `${m.title} · ${r.season_number != null ? `S${r.season_number}` : r.label ?? ""} E${r.number}`, mediaHref(m), m.poster_url, m.type), subject: "episode", id: r.id };
          pos = { mediaId: m.id, episodeId: r.id };
        }
        break;
      }
      case "season": {
        const r = db.prepare(`SELECT id, media_id FROM segment WHERE id = ?`).get(n) as { id: number; media_id: number } | undefined;
        const m = r && (mediaOf.get(r.media_id) as M | undefined);
        if (r && m) hit = { ...card(c, c.title, m.title, `${mediaHref(m)}?segment=${r.id}`, m.poster_url, m.type), subject: "segment", id: r.id };
        break;
      }
      case "arc": {
        if (c.ref.startsWith("p")) {
          const r = db.prepare(`SELECT p.id, p.name, p.media_id, (SELECT from_episode_id FROM story_part_range WHERE part_id = p.id ORDER BY position LIMIT 1) AS ep, (SELECT from_unit_id FROM story_part_range WHERE part_id = p.id ORDER BY position LIMIT 1) AS unit FROM story_part p WHERE p.id = ?`).get(n) as { id: number; name: string; media_id: number | null; ep: number | null; unit: number | null } | undefined;
          const m = r?.media_id ? (mediaOf.get(r.media_id) as M | undefined) : undefined;
          if (r) {
            hit = { ...card(c, r.name, m ? `Arc · ${m.title}` : "Arc", m ? mediaHref(m) : null, m?.poster_url ?? null, m?.type ?? null), subject: "story_part", id: r.id };
            pos = r.media_id ? { mediaId: r.media_id, episodeId: r.ep, unitId: r.unit } : null;
          }
        } else {
          const r = db.prepare(`SELECT id, name, media_id, first_ep FROM arc WHERE id = ?`).get(n) as { id: number; name: string; media_id: number; first_ep: number } | undefined;
          const m = r && (mediaOf.get(r.media_id) as M | undefined);
          if (r && m) {
            hit = { ...card(c, r.name, `Arc · ${m.title}`, mediaHref(m), m.poster_url, m.type), subject: "arc", id: r.id };
            if (!positionsRevealed([{ mediaId: m.id, sort: r.first_ep }], { shield }, db)[0]) hit.visible = false;
          }
        }
        break;
      }
      case "chapter": {
        const r = db.prepare(`SELECT id, media_id, kind, number FROM reading_unit WHERE id = ?`).get(n) as { id: number; media_id: number; kind: string; number: number } | undefined;
        const m = r && (mediaOf.get(r.media_id) as M | undefined);
        if (r && m) {
          hit = { ...card(c, c.title, `${m.title} · ${r.kind} ${r.number}`, mediaHref(m), m.poster_url, m.type), subject: "unit", id: r.id };
          pos = { mediaId: m.id, unitId: r.id };
        }
        break;
      }
      case "ranking": {
        const r = db.prepare(`SELECT id, name FROM ranking_board WHERE id = ?`).get(n) as { id: number; name: string } | undefined;
        if (r) hit = { ...card(c, r.name, "Ranking", `/rankings?board=${r.id}`), id: r.id };
        break;
      }
      case "moment": {
        const r = db.prepare(`SELECT id, title, media_id, episode_id, unit_id, spoiler FROM moment WHERE id = ?`).get(n) as { id: number; title: string; media_id: number; episode_id: number | null; unit_id: number | null; spoiler: SpoilerLevel } | undefined;
        const m = r && (mediaOf.get(r.media_id) as M | undefined);
        if (r && m) {
          hit = { ...card(c, r.title, m.title, `/moments?m=${r.id}`, m.poster_url, m.type), subject: "moment", id: r.id };
          pos = { mediaId: r.media_id, episodeId: r.episode_id, unitId: r.unit_id, spoiler: r.spoiler };
        }
        break;
      }
      case "wiki": {
        const r = db.prepare(`SELECT id, slug, title, kind, reveal_media_id, reveal_episode_id, reveal_unit_id FROM wiki_note WHERE id = ?`).get(n) as { id: number; slug: string; title: string; kind: string; reveal_media_id: number | null; reveal_episode_id: number | null; reveal_unit_id: number | null } | undefined;
        if (r) {
          hit = { ...card(c, r.title, r.kind, `/wiki/${encodeURIComponent(r.slug)}`), subject: "wiki", id: r.id };
          if (r.reveal_media_id) pos = { mediaId: r.reveal_media_id, episodeId: r.reveal_episode_id, unitId: r.reveal_unit_id };
        }
        break;
      }
      case "memory": {
        const r = db.prepare(`SELECT id, title, on_day, date_precision FROM memory WHERE id = ?`).get(n) as { id: number; title: string; on_day: string | null; date_precision: string } | undefined;
        if (r) hit = { ...card(c, r.title, r.on_day ? `${r.date_precision === "year" ? r.on_day.slice(0, 4) : r.date_precision === "month" ? r.on_day.slice(0, 7) : r.on_day}` : "Undated", `/memories?m=${r.id}`), subject: "memory", id: r.id };
        break;
      }
      case "collection": {
        if (c.ref.startsWith("l")) {
          const r = db.prepare(`SELECT id, name, cover_url FROM list WHERE id = ?`).get(n) as { id: number; name: string; cover_url: string | null } | undefined;
          if (r) hit = { ...card(c, r.name, "Collection", `/lists/${r.id}`, r.cover_url), id: r.id };
        } else {
          const r = db.prepare(`SELECT id, name FROM moment_list WHERE id = ?`).get(n) as { id: number; name: string } | undefined;
          if (r) hit = { ...card(c, r.name, "Moment collection", `/moments?list=${r.id}`), id: r.id };
        }
        break;
      }
      case "activity": {
        const r = db.prepare(`SELECT id, media_id, started_at FROM activity_session WHERE id = ?`).get(n) as { id: number; media_id: number; started_at: string } | undefined;
        const m = r && (mediaOf.get(r.media_id) as M | undefined);
        if (r && m) hit = { ...card(c, m.title, `Session · ${r.started_at.slice(0, 10)}`, `/diary`, m.poster_url, m.type), id: r.id };
        break;
      }
      // ---- Sprint 05 ----
      case "journal": {
        const r = db.prepare(`SELECT id, title, entry_date, date_precision FROM journal_entry WHERE id = ? AND deleted_at IS NULL`).get(n) as { id: number; title: string; entry_date: string | null; date_precision: string } | undefined;
        if (r) hit = { ...card(c, c.title, `Journal · ${r.entry_date ? (r.date_precision === "year" ? r.entry_date.slice(0, 4) : r.date_precision === "month" ? r.entry_date.slice(0, 7) : r.entry_date) : "undated"}`, S5_SEARCH_HREFS.journal(r.id)), id: r.id };
        break;
      }
      case "draft": {
        const r = db.prepare(`SELECT id, name, status FROM draft WHERE id = ? AND deleted_at IS NULL`).get(n) as { id: number; name: string; status: string } | undefined;
        if (r) hit = { ...card(c, r.name, `Draft · ${r.status}`, S5_SEARCH_HREFS.draft(r.id)), id: r.id };
        break;
      }
      case "tournament": {
        const r = db.prepare(`SELECT id, name, status FROM tournament WHERE id = ? AND deleted_at IS NULL`).get(n) as { id: number; name: string; status: string } | undefined;
        if (r) hit = { ...card(c, r.name, `Tournament · ${r.status}`, S5_SEARCH_HREFS.tournament(r.id)), id: r.id };
        break;
      }
      case "matchup": {
        const r = db.prepare(`SELECT id, title, a_character_id, b_character_id FROM matchup WHERE id = ? AND deleted_at IS NULL`).get(n) as { id: number; title: string; a_character_id: number | null; b_character_id: number | null } | undefined;
        if (r) {
          hit = { ...card(c, r.title, "Matchup", S5_SEARCH_HREFS.matchup(r.id)), id: r.id };
          const ids = [r.a_character_id, r.b_character_id].filter((x): x is number => x != null);
          if (ids.length) {
            const v = characterVisibility(db, ids, shield);
            if (ids.some((x) => !v.get(x))) hit.visible = false;
          }
        }
        break;
      }
      case "profile": {
        const r = db.prepare(`SELECT id FROM profile WHERE id = ?`).get(n) as { id: number } | undefined;
        if (r) hit = { ...card(c, c.title, "Your Entertainment Profile", S5_SEARCH_HREFS.profile()), id: r.id };
        break;
      }
      case "history": {
        const r = db.prepare(`SELECT id, kind, subject, subject_id, media_id, occurred_at, source FROM history_event WHERE id = ?`).get(n) as { id: number; kind: string; subject: string; subject_id: number | null; media_id: number | null; occurred_at: string; source: string } | undefined;
        if (r) {
          const m = r.media_id ? (mediaOf.get(r.media_id) as M | undefined) : undefined;
          const label = HISTORY_KIND_LABEL[r.kind] ?? "Change";
          hit = { ...card(c, c.title, `${label} · ${r.occurred_at.slice(0, 10)}${r.source !== "recorded" ? ` (${r.source})` : ""}`, S5_SEARCH_HREFS.history(r.id), m?.poster_url ?? null, m?.type ?? null), id: r.id };
          // Events about a character or a moment follow that record's spoiler rule.
          if (r.subject === "character" && r.subject_id != null) {
            if (!characterVisibility(db, [r.subject_id], shield).get(r.subject_id)) hit.visible = false;
          } else if (r.subject === "moment" && r.subject_id != null) {
            const mo = db.prepare(`SELECT media_id, episode_id, unit_id, spoiler FROM moment WHERE id = ?`).get(r.subject_id) as { media_id: number; episode_id: number | null; unit_id: number | null; spoiler: SpoilerLevel } | undefined;
            if (mo) pos = { mediaId: mo.media_id, episodeId: mo.episode_id, unitId: mo.unit_id, spoiler: mo.spoiler };
          }
        }
        break;
      }
      case "bridge": {
        // Re-checked against the Bridge area's authorisation at response time (revoked → gone).
        const r = bridgeSearchRecords(db).find((x) => x.ref === c.ref);
        if (r) hit = { ...card(c, r.title, r.subtitle, r.href), id: Number(r.ref) || 0 };
        break;
      }
      case "release": {
        const r = db.prepare(`SELECT id, media_id, date FROM release_event WHERE id = ?`).get(n) as { id: number; media_id: number; date: string | null } | undefined;
        const m = r && (mediaOf.get(r.media_id) as M | undefined);
        if (r && m) hit = { ...card(c, c.title, `Release · ${r.date ?? "date unknown"}`, `/calendar`, m.poster_url, m.type), id: r.id };
        break;
      }
    }
    if (!hit) continue;
    let pIdx: number | null = null;
    if (pos) pIdx = positioned.push(pos) - 1;
    pending.push({ hit, pIdx, charId });
  }
  const mask = visibleMask(positioned, db, { shield });
  const charVis = characterVisibility(db, pending.map((p) => p.charId).filter((x): x is number => x != null), shield);
  for (const p of pending) {
    if (p.pIdx != null && !mask[p.pIdx]) p.hit.visible = false;
    if (p.charId != null && !charVis.get(p.charId)) p.hit.visible = false;
    out.push(p.hit);
  }
  return out;
}

/**
 * A character is findable when at least one of its appearances is within your progress (structured
 * first appearance first, then the numeric one). Protagonists get no exemption. A character with no
 * title links at all isn't tied to any story and is shown.
 */
export function characterVisibility(db: DB, ids: number[], shield: boolean): Map<number, boolean> {
  const out = new Map<number, boolean>();
  if (!ids.length) return out;
  const uniq = [...new Set(ids)];
  const rows = db.prepare(`SELECT character_id, media_id FROM character_role WHERE character_id IN (${uniq.map(() => "?").join(",")})`).all(...uniq) as { character_id: number; media_id: number }[];
  for (const id of uniq) out.set(id, !rows.some((r) => r.character_id === id) || !shield);
  if (!shield) return out;
  // The guard's single rule on every role row (structured first appearance, else the legacy number).
  const roles = roleRowsFor(rows.map((r) => ({ characterId: r.character_id, mediaId: r.media_id })), db);
  const ok = rolesRevealed(rows.map((r) => roles.get(`${r.character_id}:${r.media_id}`)!), { shield: true }, db);
  rows.forEach((r, k) => ok[k] && out.set(r.character_id, true));
  return out;
}

function snippet(text: string, words: string[]): string | null {
  if (!text) return null;
  const lower = text.toLowerCase();
  let at = -1;
  for (const w of words) {
    const i = lower.indexOf(w.toLowerCase());
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return text.length > 140 ? text.slice(0, 140) + "…" : text;
  const start = Math.max(0, at - 50);
  return (start > 0 ? "…" : "") + text.slice(start, start + 140) + (start + 140 < text.length ? "…" : "");
}

export interface SearchResult {
  q: string;
  hits: SearchHit[];
  counts: Partial<Record<SearchKind, number>>;
  /** How many matches were withheld by the Spoiler Shield (a number only; nothing about them). */
  withheld: number;
  ms: number;
}

export function search(q: string, opts: { kinds?: SearchKind[]; limit?: number } = {}, db: DB = getDb()): SearchResult {
  const t0 = performance.now();
  const fts = ftsQuery(q);
  if (!fts || !hasIndex(db)) return { q, hits: [], counts: {}, withheld: 0, ms: 0 };
  ensureSearchIndex(db);
  const kinds = opts.kinds?.length ? opts.kinds.filter((k) => SOURCE.has(k)) : [...SEARCH_KINDS];
  const limit = Math.min(Math.max(opts.limit ?? 40, 1), 100);
  const rows = db
    .prepare(`SELECT kind, ref, rank, title, body FROM search_index WHERE search_index MATCH ? AND kind IN (${kinds.map(() => "?").join(",")}) ORDER BY rank LIMIT 600`)
    .all(fts, ...kinds) as Candidate[];
  const shield = shieldOn(db);
  // Query time: drop anything not (or no longer) visible before ranking is cut.
  const resolved = resolve(db, rows, shield);
  const visible = resolved.filter((h) => h.visible);
  visible.sort((a, b) => b.score - a.score);
  const counts: Partial<Record<SearchKind, number>> = {};
  for (const h of visible) counts[h.kind as SearchKind] = (counts[h.kind as SearchKind] ?? 0) + 1;
  const words = q.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // Response time: only visible hits, and snippets only from their own (visible) text.
  const hits: SearchHit[] = visible.slice(0, limit).map(({ visible: _v, body, ...h }) => ({ ...h, snippet: snippet(body, words) }));
  return { q, hits, counts, withheld: resolved.length - visible.length, ms: Math.round(performance.now() - t0) };
}
