import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import { TYPE_LABEL, type MediaType } from "../../domain/types";
import { characterVisibility } from "../../s4/depth/reveal";
import { franchiseInsights } from "../intel/franchise";

/**
 * Universe Explorer, your side of a franchise (Sprint 05): what YOU did in it, your favourite
 * characters, memories, journal entries, adaptation comparisons, awards, drafts and tournaments.
 * Read-only, built from your records. Hidden characters are counted, never named.
 */
export interface FranchisePersonal {
  timeline: { day: string; title: string; href: string; what: string; type: MediaType }[];
  /** Days with any recorded activity, first and last (null when nothing is dated). */
  span: { first: string | null; last: string | null; activeDays: number };
  favouriteCharacters: { id: number; name: string; rating: number | null; favorite: boolean }[];
  hiddenFavourites: number;
  memories: { id: number; title: string; href: string; day: string | null }[];
  journal: { id: number; title: string; href: string; day: string | null }[];
  adaptations: { a: { id: number; title: string; type: MediaType; href: string; rating: number | null }; b: { id: number; title: string; type: MediaType; href: string; rating: number | null }; relation: string }[];
  awards: { ceremony: string; category: string; status: string; subject: string; href: string }[];
  arena: { kind: "tournament" | "draft"; id: number; name: string; href: string; status: string }[];
}

const has = (db: DB, t: string) => Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t));
const FINISH_WORD: Record<string, string> = { movie: "Watched", tv: "Watched", anime: "Watched", game: "Played", book: "Read", manga: "Read", comic: "Read" };

export function franchisePersonal(franchiseId: number, db: DB = getDb()): FranchisePersonal {
  const members = db.prepare(`SELECT m.id, m.title, m.type, r.rating FROM franchise_member fm JOIN media m ON m.id = fm.media_id LEFT JOIN review r ON r.media_id = m.id WHERE fm.franchise_id = ?`).all(franchiseId) as { id: number; title: string; type: MediaType; rating: number | null }[];
  const ids = members.map((m) => m.id);
  const J = JSON.stringify(ids);
  const byId = new Map(members.map((m) => [m.id, m]));
  const href = (id: number) => {
    const m = byId.get(id)!;
    return mediaHref({ id: m.id, type: m.type, title: m.title });
  };

  // ---- personal activity timeline: per title per day, what you recorded ------------------------
  const days = new Map<string, { day: string; mediaId: number; eps: number; units: number; films: number; sessions: number }>();
  const add = (day: string | null, mediaId: number, k: "eps" | "units" | "films" | "sessions", n = 1) => {
    if (!day) return;
    const d = day.slice(0, 10);
    const key = `${d}:${mediaId}`;
    const cur = days.get(key) ?? { day: d, mediaId, eps: 0, units: 0, films: 0, sessions: 0 };
    cur[k] += n;
    days.set(key, cur);
  };
  if (ids.length) {
    for (const r of db.prepare(`SELECT s.media_id AS mid, substr(a.watched_at, 1, 10) AS d, COUNT(*) AS n FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id WHERE a.state = 'watched' AND a.watched_at IS NOT NULL AND s.media_id IN (SELECT value FROM json_each(?)) GROUP BY 1, 2`).all(J) as { mid: number; d: string; n: number }[]) add(r.d, r.mid, "eps", r.n);
    for (const r of db.prepare(`SELECT u.media_id AS mid, substr(k.read_at, 1, 10) AS d, COUNT(*) AS n FROM reading_mark k JOIN reading_unit u ON u.id = k.unit_id WHERE k.state = 'read' AND k.read_at IS NOT NULL AND u.media_id IN (SELECT value FROM json_each(?)) GROUP BY 1, 2`).all(J) as { mid: number; d: string; n: number }[]) add(r.d, r.mid, "units", r.n);
    for (const r of db.prepare(`SELECT media_id AS mid, watched_on AS d FROM watch_log WHERE media_id IN (SELECT value FROM json_each(?))`).all(J) as { mid: number; d: string }[]) add(r.d, r.mid, "films");
    for (const r of db.prepare(`SELECT media_id AS mid, substr(COALESCE(started_at, ended_at), 1, 10) AS d FROM activity_session WHERE media_id IN (SELECT value FROM json_each(?))`).all(J) as { mid: number; d: string | null }[]) add(r.d, r.mid, "sessions");
  }
  const all = [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
  const timeline = all.slice(0, 14).map((e) => {
    const m = byId.get(e.mediaId)!;
    const parts = [
      e.films ? `${FINISH_WORD[m.type] ?? "Logged"}${e.films > 1 ? ` ×${e.films}` : ""}` : "",
      e.eps ? `${e.eps} episode${e.eps === 1 ? "" : "s"}` : "",
      e.units ? `${e.units} ${m.type === "comic" ? "issue" : "chapter"}${e.units === 1 ? "" : "s"}` : "",
      e.sessions ? `${e.sessions} session${e.sessions === 1 ? "" : "s"}` : "",
    ].filter(Boolean);
    return { day: e.day, title: m.title, href: href(m.id), what: parts.join(" · ") || TYPE_LABEL[m.type], type: m.type };
  });
  const dayset = new Set(all.map((e) => e.day));
  const sorted = [...dayset].sort();
  const span = { first: sorted[0] ?? null, last: sorted[sorted.length - 1] ?? null, activeDays: dayset.size };

  // ---- favourite characters (visible ones named; hidden ones counted) -------------------------
  const favs = ids.length
    ? (db.prepare(`SELECT DISTINCT c.id, c.name, c.rating, c.favorite FROM character c JOIN character_role cr ON cr.character_id = c.id WHERE cr.media_id IN (SELECT value FROM json_each(?)) AND (c.favorite = 1 OR c.rating >= 4) ORDER BY c.favorite DESC, c.rating DESC, c.name COLLATE NOCASE LIMIT 40`).all(J) as { id: number; name: string; rating: number | null; favorite: number }[])
    : [];
  const vis = characterVisibility(favs.map((f) => f.id), db);
  const shownFavs = favs.filter((f) => vis.get(f.id)?.visible);

  // ---- memories and journal (linked to the franchise or to one of its titles) -----------------
  const memories = (db
    .prepare(`SELECT DISTINCT y.id, y.title, y.on_day FROM memory y JOIN memory_link l ON l.memory_id = y.id WHERE (l.subject = 'franchise' AND l.subject_id = ?) OR (l.subject = 'media' AND l.subject_id IN (SELECT value FROM json_each(?))) ORDER BY COALESCE(y.on_day, y.created_at) DESC LIMIT 8`)
    .all(franchiseId, J) as { id: number; title: string; on_day: string | null }[]).map((r) => ({ id: r.id, title: r.title, href: `/memories?m=${r.id}`, day: r.on_day }));
  const journal = has(db, "journal_link")
    ? (db
        .prepare(`SELECT DISTINCT j.id, j.title, j.body, j.entry_date FROM journal_entry j JOIN journal_link l ON l.entry_id = j.id WHERE j.deleted_at IS NULL AND ((l.subject = 'franchise' AND l.subject_id = ?) OR (l.subject = 'media' AND l.subject_id IN (SELECT value FROM json_each(?)))) ORDER BY COALESCE(j.entry_date, j.created_at) DESC LIMIT 8`)
        .all(franchiseId, J) as { id: number; title: string; body: string; entry_date: string | null }[]).map((r) => ({ id: r.id, title: r.title.trim() || r.body.trim().slice(0, 60) || "Untitled entry", href: `/journal/${r.id}`, day: r.entry_date }))
    : [];

  // ---- adaptation comparisons: adaptation/source pairs inside the universe, with your ratings ---
  const seenPair = new Set<string>();
  const adaptations = (ids.length
    ? (db.prepare(`SELECT from_media_id AS a, to_media_id AS b, relation FROM media_relation WHERE relation IN ('adaptation','source') AND hidden = 0 AND from_media_id IN (SELECT value FROM json_each(?)) AND to_media_id IN (SELECT value FROM json_each(?))`).all(J, J) as { a: number; b: number; relation: string }[])
    : []
  ).flatMap((r) => {
    const k = [r.a, r.b].sort((x, y) => x - y).join(":");
    if (seenPair.has(k)) return [];
    seenPair.add(k);
    const card = (id: number) => ({ id, title: byId.get(id)!.title, type: byId.get(id)!.type, href: href(id), rating: byId.get(id)!.rating });
    return [{ a: card(r.a), b: card(r.b), relation: r.relation }];
  });

  // ---- awards: nominations of the franchise or its titles ------------------------------------
  const awards = (db
    .prepare(`SELECT c.name AS ceremony, k.name AS category, n.status, n.subject, n.subject_id AS sid, c.id AS cid FROM award_nominee n JOIN award_category k ON k.id = n.category_id JOIN award_ceremony c ON c.id = k.ceremony_id WHERE (n.subject = 'franchise' AND n.subject_id = ?) OR (n.subject = 'media' AND n.subject_id IN (SELECT value FROM json_each(?))) ORDER BY n.status = 'winner' DESC, c.year DESC LIMIT 10`)
    .all(franchiseId, J) as { ceremony: string; category: string; status: string; subject: string; sid: number; cid: number }[]).map((r) => ({
    ceremony: r.ceremony, category: r.category, status: r.status, subject: r.subject === "media" && byId.has(r.sid) ? byId.get(r.sid)!.title : "The franchise", href: `/awards/${r.cid}`,
  }));

  // ---- drafts and tournaments that include the franchise or its titles ------------------------
  const arena: FranchisePersonal["arena"] = [];
  if (has(db, "tournament_entrant"))
    for (const r of db.prepare(`SELECT DISTINCT t.id, t.name, t.status FROM tournament t JOIN tournament_entrant e ON e.tournament_id = t.id WHERE t.deleted_at IS NULL AND ((e.entity = 'franchise' AND e.entity_id = ?) OR (e.entity = 'media' AND e.entity_id IN (SELECT value FROM json_each(?)))) ORDER BY t.updated_at DESC LIMIT 6`).all(franchiseId, J) as { id: number; name: string; status: string }[])
      arena.push({ kind: "tournament", id: r.id, name: r.name, href: `/arena/tournaments/${r.id}`, status: r.status });
  if (has(db, "draft_pick"))
    for (const r of db.prepare(`SELECT DISTINCT d.id, d.name, d.status FROM draft d JOIN draft_pick p ON p.draft_id = d.id WHERE d.deleted_at IS NULL AND ((p.entity = 'franchise' AND p.entity_id = ?) OR (p.entity = 'media' AND p.entity_id IN (SELECT value FROM json_each(?)))) ORDER BY d.updated_at DESC LIMIT 6`).all(franchiseId, J) as { id: number; name: string; status: string }[])
      arena.push({ kind: "draft", id: r.id, name: r.name, href: `/arena/drafts/${r.id}`, status: r.status });

  return {
    timeline, span,
    favouriteCharacters: shownFavs.slice(0, 16).map((f) => ({ id: f.id, name: f.name, rating: f.rating, favorite: Number(f.favorite) === 1 })),
    hiddenFavourites: favs.length - shownFavs.length,
    memories, journal, adaptations, awards, arena,
  };
}

/**
 * INTEGRATION POINT (History/Intel area): `franchiseInsights(franchiseId)`, summarised for the
 * "You and this universe" header. Wired by default; replaceable (or switched off with null).
 */
export interface FranchiseInsight { label: string; value: string; href?: string | null }
/** Default provider: the History/Intel area's `franchiseInsights` (src/lib/s5/intel/franchise.ts). */
export function defaultFranchiseInsights(franchiseId: number, db: DB): FranchiseInsight[] {
  const x = franchiseInsights(franchiseId, db);
  if (x.state === "empty") return [];
  const out: FranchiseInsight[] = [];
  if (x.avg != null) out.push({ label: "Your average here", value: `${x.avg}★` });
  if (x.trajectory.trend !== "not enough data") out.push({ label: "Along the series", value: x.trajectory.trend === "rising" ? "Rising" : x.trajectory.trend === "declining" ? "Declining" : "Steady" });
  const best = x.byFormat.filter((f) => f.avg != null).sort((a, b) => b.avg! - a.avg!)[0];
  if (best && x.byFormat.filter((f) => f.avg != null).length >= 2) out.push({ label: "Best format for you", value: `${best.label} · ${best.avg}★` });
  const next = x.mayEnjoy[0];
  if (next?.forecast?.stars != null) out.push({ label: "You may enjoy next (forecast)", value: `${next.title} · ~${next.forecast.stars}★`, href: next.href });
  if (x.unexplored.length) out.push({ label: "Not yet explored", value: `${x.unexplored.length} title${x.unexplored.length === 1 ? "" : "s"}` });
  return out;
}
let insightsProvider: ((franchiseId: number, db: DB) => FranchiseInsight[]) | null = defaultFranchiseInsights;
export function registerFranchiseInsights(fn: ((franchiseId: number, db: DB) => FranchiseInsight[]) | null) {
  insightsProvider = fn;
}
export function franchiseInsightsSlot(franchiseId: number, db: DB = getDb()): FranchiseInsight[] {
  if (!insightsProvider) return [];
  try {
    return insightsProvider(franchiseId, db).slice(0, 8);
  } catch {
    return [];
  }
}
