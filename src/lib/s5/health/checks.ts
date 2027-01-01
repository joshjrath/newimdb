import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { findDuplicates } from "../../repo/duplicates";
import { audit } from "../../repo/audit";
import { tableForKind } from "../../repo/ecoBackup";

/**
 * Library health (Sprint 05). READ-ONLY checks over the whole library. Every finding is a
 * recommendation you review: it can be opened, kept as it is (dismissed, remembered in
 * health_dismissal by a STABLE key — uids, never row ids, so a dismissal survives a restore), or, for
 * an orphaned personal record, reattached to a record you choose. Nothing here ever deletes, merges,
 * reclassifies or overwrites anything by itself.
 */
export const HEALTH_CHECKS = ["duplicates", "artwork", "metadata", "format", "franchise", "first-appearance", "episodes", "orphans", "imports"] as const;
export type HealthCheck = (typeof HEALTH_CHECKS)[number];
export const HEALTH_LABEL: Record<HealthCheck, string> = {
  duplicates: "Potential duplicates", artwork: "Missing artwork", metadata: "Incomplete metadata", format: "Format classification",
  franchise: "Unmapped franchise links", "first-appearance": "Missing first appearances", episodes: "Conflicting episode info",
  orphans: "Orphaned personal records", imports: "Import conflicts",
};

export interface HealthItem {
  check: HealthCheck;
  /** Stable subject key (uids / natural keys). */
  subject: string;
  title: string;
  detail: string;
  /** Where the finding comes from: your data, provider data, or derived by a check. */
  provenance: "user" | "provider" | "derived" | "unavailable";
  href?: string | null;
  /** Orphans only: what can be reattached, and to what kind of record. */
  reattach?: { table: OrphanTable; subjectKind: string; subjectId: number; criterion?: string | null; rowId?: number | null };
}

type M = { id: number; uid: string; title: string; type: MediaType; year: number | null };
const href = (m: M) => mediaHref(m);
const LIMIT = 200;

/** Personal tables that point at a record by (kind, id) and can be left without it. */
const ORPHAN_TABLES = [
  { table: "subject_rating", kind: "subject", id: "subject_id", label: "Rating" },
  { table: "subject_score", kind: "subject", id: "subject_id", label: "Criterion score" },
  { table: "rating_history", kind: "subject", id: "subject_id", label: "Rating history entry" },
  { table: "hall_of_fame", kind: "subject", id: "subject_id", label: "Hall of Fame entry" },
  { table: "award_nominee", kind: "subject", id: "subject_id", label: "Award nomination" },
  { table: "board_entry", kind: "entity", id: "entity_id", label: "Board entry" },
  { table: "memory_link", kind: "subject", id: "subject_id", label: "Memory link" },
  { table: "wiki_link", kind: "subject", id: "subject_id", label: "Wiki link" },
  { table: "journal_link", kind: "subject", id: "subject_id", label: "Journal link" },
  { table: "profile_item", kind: "entity", id: "entity_id", label: "Profile item" },
] as const;
export type OrphanTable = (typeof ORPHAN_TABLES)[number]["table"];
/** Orphans that can be reattached here (ratings and their history); others can be kept or opened. */
const REATTACHABLE = new Set<string>(["subject_rating", "subject_score", "rating_history"]);

const hasTable = (db: DB, t: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(t);

function detect(db: DB, only?: HealthCheck): HealthItem[] {
  const out: HealthItem[] = [];
  const want = (c: HealthCheck) => !only || only === c;

  if (want("duplicates"))
    for (const g of findDuplicates(db)) {
      const all = [g.keep, ...g.remove];
      const uids = all.map((r) => (db.prepare(`SELECT uid FROM media WHERE id = ?`).get(r.id) as { uid: string } | undefined)?.uid ?? `#${r.id}`).sort();
      out.push({ check: "duplicates", subject: `dup:${uids.join("+")}`, title: g.keep.title, detail: `${all.length} records · ${g.certain ? "same IMDb/TMDB id or Letterboxd link" : "same title and year (suggestion only)"} · review below: a merge is previewed first and keeps every record`, provenance: g.certain ? "provider" : "derived", href: "#duplicates" });
    }

  if (want("artwork")) {
    for (const m of db.prepare(`SELECT id, uid, title, type, year FROM media WHERE poster_url IS NULL OR poster_url = '' ORDER BY title LIMIT ${LIMIT}`).all() as M[])
      out.push({ check: "artwork", subject: `media:${m.uid}`, title: m.title, detail: `${m.type} · no poster or cover`, provenance: "unavailable", href: `/studio/${m.id}` });
    if (hasTable(db, "franchise"))
      for (const f of db.prepare(`SELECT uid, name FROM franchise WHERE poster_url IS NULL OR poster_url = '' ORDER BY name LIMIT 50`).all() as { uid: string; name: string }[])
        out.push({ check: "artwork", subject: `franchise:${f.uid}`, title: f.name, detail: "franchise · no artwork", provenance: "unavailable", href: null });
  }

  if (want("metadata"))
    for (const m of db.prepare(`SELECT id, uid, title, type, year, (overview IS NULL OR overview = '') AS no_over, (type = 'movie' AND runtime_min IS NULL) AS no_rt, locked_fields FROM media WHERE year IS NULL OR overview IS NULL OR overview = '' OR (type = 'movie' AND runtime_min IS NULL) ORDER BY title LIMIT ${LIMIT}`).all() as (M & { no_over: number; no_rt: number; locked_fields: string })[]) {
      const missing = [m.year == null && "year", m.no_over && "overview", m.no_rt && "runtime"].filter(Boolean) as string[];
      let locked: string[] = [];
      try { locked = JSON.parse(m.locked_fields || "[]"); } catch { /* */ }
      out.push({ check: "metadata", subject: `media:${m.uid}:${missing.join(",")}`, title: m.title, detail: `missing ${missing.join(", ")}${locked.length ? ` · your corrections protected: ${locked.join(", ")}` : ""}`, provenance: "unavailable", href: `/studio/${m.id}` });
    }

  if (want("format")) {
    // Suggestions only, never applied; a type you locked yourself is never questioned.
    const rows = db.prepare(`SELECT m.id, m.uid, m.title, m.type, m.year, m.mal_id, m.anilist_id,
        (SELECT COUNT(*) FROM segment s JOIN episode e ON e.segment_id = s.id WHERE s.media_id = m.id) AS eps
      FROM media m WHERE m.type_locked = 0`).all() as (M & { mal_id: number | null; anilist_id: number | null; eps: number })[];
    for (const m of rows) {
      let why: string | null = null;
      if (m.type === "movie" && m.eps > 1) why = `filed as a movie but has ${m.eps} episodes — maybe a series`;
      else if (m.type === "tv" && (m.mal_id != null || m.anilist_id != null)) why = "filed as TV but has a MyAnimeList/AniList id — maybe anime";
      if (why) out.push({ check: "format", subject: `media:${m.uid}:${m.type}`, title: m.title, detail: why, provenance: "derived", href: `/studio/${m.id}` });
      if (out.filter((o) => o.check === "format").length >= LIMIT) break;
    }
    if (hasTable(db, "reading_unit"))
      for (const m of db.prepare(`SELECT m.id, m.uid, m.title, m.type, m.year FROM media m WHERE m.type = 'book' AND m.type_locked = 0 AND (m.mal_id IS NOT NULL OR m.anilist_id IS NOT NULL) LIMIT 50`).all() as M[])
        out.push({ check: "format", subject: `media:${m.uid}:book`, title: m.title, detail: "filed as a book but has a MyAnimeList/AniList id — maybe manga", provenance: "derived", href: `/studio/${m.id}` });
  }

  if (want("franchise") && hasTable(db, "franchise_member"))
    for (const r of db.prepare(`SELECT a.id AS aid, a.uid AS au, a.title AS at, a.type AS aty, a.year AS ay, b.id AS bid, b.uid AS bu, b.title AS bt, f.name AS fname
        FROM media_relation x JOIN media a ON a.id = x.from_media_id JOIN media b ON b.id = x.to_media_id
        JOIN franchise_member fm ON fm.media_id = a.id JOIN franchise f ON f.id = fm.franchise_id
        WHERE x.hidden = 0 AND NOT EXISTS (SELECT 1 FROM franchise_member o WHERE o.media_id = b.id)
        UNION
        SELECT b.id, b.uid, b.title, b.type, b.year, a.id, a.uid, a.title, f.name
        FROM media_relation x JOIN media a ON a.id = x.from_media_id JOIN media b ON b.id = x.to_media_id
        JOIN franchise_member fm ON fm.media_id = b.id JOIN franchise f ON f.id = fm.franchise_id
        WHERE x.hidden = 0 AND NOT EXISTS (SELECT 1 FROM franchise_member o WHERE o.media_id = a.id) LIMIT ${LIMIT}`).all() as { aid: number; au: string; at: string; aty: MediaType; ay: number | null; bid: number; bu: string; bt: string; fname: string }[])
      out.push({ check: "franchise", subject: `${r.au}|${r.bu}`, title: `${r.bt}`, detail: `related to ${r.at} (in ${r.fname}) but not in any franchise`, provenance: "derived", href: `/studio/${r.bid}` });

  if (want("first-appearance") && hasTable(db, "character_role"))
    for (const r of db.prepare(`SELECT m.id, m.uid, m.title, m.type, m.year, COUNT(*) AS n, group_concat(c.name, ', ') AS names FROM character_role cr JOIN character c ON c.id = cr.character_id JOIN media m ON m.id = cr.media_id
        WHERE cr.first_sort IS NULL AND cr.first_episode_id IS NULL AND cr.first_unit_id IS NULL AND cr.first_segment_id IS NULL AND (cr.first_appearance IS NULL OR cr.first_appearance = '') GROUP BY m.id ORDER BY m.title LIMIT ${LIMIT}`).all() as (M & { n: number; names: string })[])
      out.push({ check: "first-appearance", subject: `media:${r.uid}:${r.n}`, title: r.title, detail: `${r.n} character${r.n === 1 ? "" : "s"} with no first appearance (${r.n > 5 ? `${r.n} characters` : r.names}) — they stay hidden on unfinished titles until you add one`, provenance: "unavailable", href: href(r) });

  if (want("episodes"))
    for (const s of db.prepare(`SELECT s.id, s.position, m.id AS mid, m.uid, m.title, m.type, m.year, COALESCE(s.label, 'Season ' || s.season_number) AS label, COUNT(e.id) AS n, MIN(e.number) AS lo, MAX(e.number) AS hi, COUNT(DISTINCT e.number) AS d
        FROM segment s JOIN media m ON m.id = s.media_id JOIN episode e ON e.segment_id = s.id GROUP BY s.id HAVING d <> n OR (hi - lo + 1) <> d LIMIT ${LIMIT}`).all() as { id: number; position: number; mid: number; uid: string; title: string; type: MediaType; year: number | null; label: string; n: number; lo: number; hi: number; d: number }[]) {
      const nums = db.prepare(`SELECT number FROM episode WHERE segment_id = ? ORDER BY number`).pluck().all(s.id) as number[];
      const have = new Set(nums);
      const gaps: number[] = [];
      for (let i = s.lo; i <= s.hi && gaps.length < 12; i++) if (!have.has(i)) gaps.push(i);
      const dups = [...new Set(nums.filter((x, i) => nums.indexOf(x) !== i))];
      out.push({ check: "episodes", subject: `media:${s.uid}:seg${s.position}:${s.n}:${s.hi}`, title: `${s.title} · ${s.label}`, detail: [gaps.length && `missing numbers ${gaps.join(", ")}`, dups.length && `repeated numbers ${dups.join(", ")}`].filter(Boolean).join(" · ") + " — your episode ratings are never removed", provenance: "provider", href: `${href({ id: s.mid, uid: s.uid, title: s.title, type: s.type, year: s.year })}?segment=${s.id}` });
    }

  if (want("orphans"))
    for (const o of ORPHAN_TABLES) {
      if (!hasTable(db, o.table)) continue;
      const kinds = db.prepare(`SELECT DISTINCT ${o.kind} AS k FROM ${o.table}`).pluck().all() as string[];
      for (const k of kinds) {
        const target = tableForKind(k);
        if (!target || !hasTable(db, target)) continue;
        const extra = o.table === "subject_score" ? ", x.criterion" : o.table === "rating_history" ? ", x.id AS row_id, x.criterion" : "";
        const rows = db.prepare(`SELECT x.${o.id} AS sid${extra}, x.rowid AS rid FROM ${o.table} x WHERE x.${o.kind} = ? AND NOT EXISTS (SELECT 1 FROM ${target} t WHERE t.id = x.${o.id}) LIMIT ${LIMIT}`).all(k) as { sid: number; criterion?: string | null; row_id?: number; rid: number }[];
        for (const r of rows) {
          const subject = `${o.table}:${k}:${r.sid}${r.criterion ? `:${r.criterion}` : ""}${r.row_id ? `:${r.row_id}` : ""}`;
          const value = o.table === "subject_rating" ? (db.prepare(`SELECT rating, review FROM subject_rating WHERE subject = ? AND subject_id = ?`).get(k, r.sid) as { rating: number | null; review: string } | undefined) : undefined;
          out.push({
            check: "orphans", subject, title: `${o.label} on a ${k.replace("_", " ")} that no longer exists`,
            detail: `${value ? `${value.rating != null ? `★${value.rating}` : "unrated"}${value.review ? ` · “${value.review.slice(0, 80)}”` : ""} · ` : ""}kept safely; reattach it to the right record or keep it as it is`,
            provenance: "user",
            ...(REATTACHABLE.has(o.table) ? { reattach: { table: o.table, subjectKind: k, subjectId: r.sid, criterion: r.criterion ?? null, rowId: r.row_id ?? null } } : {}),
          });
        }
      }
    }

  if (want("imports") && hasTable(db, "import_record"))
    for (const r of db.prepare(`SELECT i.source, i.external_id, m.id, m.uid, m.title, m.type, m.year, json_array_length(json_extract(i.payload, '$.conflictsKeptYours')) AS n, i.payload
        FROM import_record i JOIN media m ON m.id = i.media_id WHERE i.payload IS NOT NULL AND json_valid(i.payload) AND json_array_length(json_extract(i.payload, '$.conflictsKeptYours')) > 0 ORDER BY i.imported_at DESC LIMIT ${LIMIT}`).all() as (M & { source: string; external_id: string; n: number; payload: string })[]) {
      let fields: string[] = [];
      try { fields = (JSON.parse(r.payload).conflictsKeptYours as { field: string; yours: unknown; incoming: unknown }[]).map((c) => `${c.field}: yours ${JSON.stringify(c.yours)} · file ${JSON.stringify(c.incoming)}`); } catch { /* */ }
      out.push({ check: "imports", subject: `import:${r.source}:${r.external_id}`, title: r.title, detail: `${r.source.replace("import:", "")} import differed and your values were kept — ${fields.join("; ")}`, provenance: "user", href: href(r) });
    }
  return out;
}

export function healthReport(opts: { check?: HealthCheck; limit?: number; offset?: number; includeDismissed?: boolean } = {}, db: DB = getDb()) {
  const dismissed = hasTable(db, "health_dismissal") ? new Set((db.prepare(`SELECT check_key || char(31) || subject_id AS k FROM health_dismissal`).pluck().all() as string[])) : new Set<string>();
  const all = detect(db);
  const open = all.filter((i) => !dismissed.has(`${i.check}\u001f${i.subject}`));
  const counts = Object.fromEntries(HEALTH_CHECKS.map((c) => [c, open.filter((i) => i.check === c).length])) as Record<HealthCheck, number>;
  const list = (opts.includeDismissed ? all : open).filter((i) => !opts.check || i.check === opts.check);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  return { items: list.slice(offset, offset + limit), total: list.length, counts, dismissed: dismissed.size };
}

export function dismissHealth(check: HealthCheck, subject: string, note = "", db: DB = getDb()) {
  db.prepare(`INSERT INTO health_dismissal (check_key, subject_id, dismissed_at, note) VALUES (?, ?, ?, ?) ON CONFLICT(check_key, subject_id) DO UPDATE SET note = excluded.note`).run(check, subject, nowIso(), note.slice(0, 500));
  return { dismissed: true };
}
export function undismissHealth(check: HealthCheck, subject: string, db: DB = getDb()) {
  return { restored: db.prepare(`DELETE FROM health_dismissal WHERE check_key = ? AND subject_id = ?`).run(check, subject).changes > 0 };
}

/** Records of a kind that an orphan could be reattached to (name + the title it belongs to). */
export function reattachCandidates(kind: string, q = "", db: DB = getDb()) {
  const like = `%${q.trim()}%`;
  if (kind === "game_item") return db.prepare(`SELECT g.id, g.title AS name, g.kind AS detail, m.title AS parent FROM game_item g JOIN media m ON m.id = g.media_id WHERE g.title LIKE ? OR m.title LIKE ? ORDER BY m.title, g.position LIMIT 100`).all(like, like);
  if (kind === "character") return db.prepare(`SELECT id, name, NULL AS detail, NULL AS parent FROM character WHERE name LIKE ? ORDER BY name LIMIT 100`).all(like);
  if (kind === "moment") return db.prepare(`SELECT x.id, x.title AS name, x.kind AS detail, m.title AS parent FROM moment x JOIN media m ON m.id = x.media_id WHERE x.title LIKE ? OR m.title LIKE ? ORDER BY m.title LIMIT 100`).all(like, like);
  if (kind === "story_part") return db.prepare(`SELECT x.id, x.name, x.kind AS detail, m.title AS parent FROM story_part x LEFT JOIN media m ON m.id = x.media_id WHERE x.name LIKE ? OR m.title LIKE ? ORDER BY m.title LIMIT 100`).all(like, like);
  if (kind === "franchise") return db.prepare(`SELECT id, name, kind AS detail, NULL AS parent FROM franchise WHERE name LIKE ? ORDER BY name LIMIT 100`).all(like);
  if (kind === "theme_song") return db.prepare(`SELECT x.id, x.title AS name, x.kind AS detail, m.title AS parent FROM theme_song x JOIN media m ON m.id = x.media_id WHERE x.title LIKE ? OR m.title LIKE ? LIMIT 100`).all(like, like);
  if (kind === "lore") return db.prepare(`SELECT id, name, kind AS detail, NULL AS parent FROM lore_entity WHERE name LIKE ? LIMIT 100`).all(like);
  return [];
}

/**
 * Reattach ONE orphaned rating (or score / rating-history entry) to a record you chose. Requires
 * approve: true; the row must still be orphaned, the target must exist, and the target must not
 * already have its own value there (yours is never overwritten). Moves the row; deletes nothing.
 */
export function reattachOrphan(a: { table: OrphanTable; subjectKind: string; subjectId: number; toId: number; criterion?: string | null; rowId?: number | null; approve: boolean }, db: DB = getDb()) {
  if (!a.approve) throw new RepoError("invalid", "Reattaching needs your explicit approval.");
  if (!REATTACHABLE.has(a.table)) throw new RepoError("invalid", "Only ratings, scores and rating history can be reattached here.");
  const target = tableForKind(a.subjectKind);
  if (!target) throw new RepoError("invalid", "Unknown kind of record.");
  return db.transaction(() => {
    if (db.prepare(`SELECT 1 FROM ${target} WHERE id = ?`).get(a.subjectId)) throw new RepoError("conflict", "That record isn't orphaned any more.");
    if (!db.prepare(`SELECT 1 FROM ${target} WHERE id = ?`).get(a.toId)) throw new RepoError("not_found", "The record you chose doesn't exist.");
    let changes = 0;
    if (a.table === "subject_rating") {
      if (db.prepare(`SELECT 1 FROM subject_rating WHERE subject = ? AND subject_id = ?`).get(a.subjectKind, a.toId)) throw new RepoError("conflict", "That record already has its own rating; nothing was changed.");
      changes = db.prepare(`UPDATE subject_rating SET subject_id = ? WHERE subject = ? AND subject_id = ?`).run(a.toId, a.subjectKind, a.subjectId).changes;
    } else if (a.table === "subject_score") {
      if (db.prepare(`SELECT 1 FROM subject_score WHERE subject = ? AND subject_id = ? AND criterion = ?`).get(a.subjectKind, a.toId, a.criterion ?? "")) throw new RepoError("conflict", "That record already has its own score for this criterion; nothing was changed.");
      changes = db.prepare(`UPDATE subject_score SET subject_id = ? WHERE subject = ? AND subject_id = ? AND criterion = ?`).run(a.toId, a.subjectKind, a.subjectId, a.criterion ?? "").changes;
    } else {
      changes = db.prepare(`UPDATE rating_history SET subject_id = ? WHERE id = ? AND subject = ? AND subject_id = ?`).run(a.toId, a.rowId ?? -1, a.subjectKind, a.subjectId).changes;
    }
    if (!changes) throw new RepoError("not_found", "That orphaned record wasn't found.");
    audit(db, "health_reattach", a.table, a.toId, { kind: a.subjectKind, from: a.subjectId, to: a.toId, criterion: a.criterion ?? null });
    return { reattached: changes, undo: { action: "data.health.reattach", args: { table: a.table, subjectKind: a.subjectKind, subjectId: a.toId, toId: a.subjectId, criterion: a.criterion ?? null, rowId: a.rowId ?? null, approve: true, undo: true } } };
  })();
}

/** Undo of a reattach: moves the row back to the old (missing) id. Same safety checks, minus "must be orphaned". */
export function undoReattach(a: { table: OrphanTable; subjectKind: string; subjectId: number; toId: number; criterion?: string | null; rowId?: number | null }, db: DB = getDb()) {
  const target = tableForKind(a.subjectKind);
  if (!target || !REATTACHABLE.has(a.table)) throw new RepoError("invalid", "Unknown kind of record.");
  return db.transaction(() => {
    // An undo only ever puts a row back on its old, missing record (never onto another real one).
    if (db.prepare(`SELECT 1 FROM ${target} WHERE id = ?`).get(a.toId)) throw new RepoError("conflict", "That isn't an undo of a reattach; nothing was changed.");
    const c =
      a.table === "subject_rating" ? db.prepare(`UPDATE OR ABORT subject_rating SET subject_id = ? WHERE subject = ? AND subject_id = ?`).run(a.toId, a.subjectKind, a.subjectId).changes
      : a.table === "subject_score" ? db.prepare(`UPDATE OR ABORT subject_score SET subject_id = ? WHERE subject = ? AND subject_id = ? AND criterion = ?`).run(a.toId, a.subjectKind, a.subjectId, a.criterion ?? "").changes
      : db.prepare(`UPDATE rating_history SET subject_id = ? WHERE id = ? AND subject = ? AND subject_id = ?`).run(a.toId, a.rowId ?? -1, a.subjectKind, a.subjectId).changes;
    return { restored: c };
  })();
}
