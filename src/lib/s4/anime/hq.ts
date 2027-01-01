import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { listShowSections, listWatching } from "../../repo/media";
import { recommend } from "../../intel/recs";
import { all } from "../../repo/eco/util";
import { adaptationProgress } from "./adaptation";

/**
 * Anime HQ: one screen for everything anime, from your own records. Every section is bounded
 * (a handful of cards each) so the page stays light with thousands of titles. Episode titles
 * are never shown for episodes you haven't watched (only numbers).
 */
export interface HqCard {
  id: number;
  title: string;
  type: MediaType;
  posterUrl: string | null;
  href: string;
  line: string;
  /** 0–100 where known. */
  percent?: number | null;
  badge?: string | null;
}
export type DateLabel = "official" | "estimated" | "unconfirmed" | "delayed" | "released";
export const DATE_LABEL_TEXT: Record<DateLabel, string> = { official: "Official date", estimated: "Estimated", unconfirmed: "Unconfirmed", delayed: "Delayed", released: "Released" };
export function dateLabel(precision: string, status: string): DateLabel {
  if (status === "released") return "released";
  if (status === "delayed") return "delayed";
  if (status === "tba" || precision === "unknown") return "unconfirmed";
  if (precision !== "day") return "estimated";
  return "official";
}
export interface HqRelease { id: number; mediaId: number; title: string; href: string; kind: string; label: string | null; date: string | null; precision: string; dateLabel: DateLabel }
export interface AnimeHq {
  counts: { total: number; watching: number; completed: number; planned: number; onHold: number; dropped: number; episodesWatched: number };
  watching: HqCard[];
  airing: HqCard[];
  upcoming: HqRelease[];
  sequels: HqCard[];
  planned: HqCard[];
  backlog: HqCard[];
  franchises: { id: number; name: string; done: number; total: number; href: string }[];
  favorites: HqCard[];
  recent: { episodeId: number; mediaId: number; title: string; href: string; label: string; episodeTitle: string | null; at: string; rating: number | null }[];
  adaptations: { anime: HqCard; source: HqCard; line: string }[];
  recs: { state: string; basis: string; items: { key: string; title: string; href?: string; posterUrl?: string | null; reason: string; origin: string }[] };
}

const card = (r: { id: number; title: string; type: MediaType; poster_url: string | null }, line: string, extra: Partial<HqCard> = {}): HqCard => ({ id: r.id, title: r.title, type: r.type, posterUrl: r.poster_url, href: mediaHref(r), line, ...extra });

export function animeHq(db: DB = getDb(), today = new Date().toISOString().slice(0, 10)): AnimeHq {
  const c = db.prepare(
    `SELECT COUNT(*) total, SUM(r.status = 'watching') watching, SUM(r.status = 'completed') completed, SUM(r.status = 'plan') planned, SUM(r.status = 'on_hold') on_hold, SUM(r.status = 'dropped') dropped
       FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.type = 'anime'`,
  ).get() as Record<string, number | null>;
  const epw = Number((db.prepare(`SELECT COUNT(*) n FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE m.type = 'anime' AND a.state = 'watched'`).get() as { n: number }).n);

  const watching = listWatching("anime", db).slice(0, 12).map((m) => {
    const p = m.pointer;
    const next = p.nextEpisode ? `Next: ${p.segment?.label ?? ""} · Ep ${p.nextEpisode.number}` : p.caughtUp ? "Caught up" : "—";
    return card({ id: m.id, title: m.title, type: m.type, poster_url: m.posterUrl }, next, { percent: m.progress?.percent ?? null });
  });
  const sections = listShowSections("anime", db);
  const airing = sections.airing.slice(0, 12).map((m) => card({ id: m.id, title: m.title, type: m.type, poster_url: m.posterUrl }, `${m.airing.segment.label} · ${m.airing.aired}/${m.airing.total} aired${m.airing.nextAirDate ? ` · next ${m.airing.nextAirDate}` : ""}`));

  const upcoming = all<{ id: number; media_id: number; title: string; type: MediaType; kind: string; label: string | null; date: string | null; precision: string; status: string }>(
    db,
    `SELECT e.id, e.media_id, m.title, m.type, e.kind, e.title AS label, e.date, e.precision, e.status FROM release_event e JOIN media m ON m.id = e.media_id
      WHERE m.type = 'anime' AND e.status NOT IN ('cancelled','released') AND (e.date IS NULL OR e.date >= ?) ORDER BY e.date IS NULL, e.date LIMIT 12`,
    today,
  ).map((r) => ({ id: r.id, mediaId: r.media_id, title: r.title, href: mediaHref({ id: r.media_id, type: r.type, title: r.title }), kind: r.kind, label: r.label, date: r.date, precision: r.precision, dateLabel: dateLabel(r.precision, r.status) }));

  // Sequels: a title you finished has a recorded sequel that you haven't finished.
  const sequels = all<{ id: number; title: string; type: MediaType; poster_url: string | null; after: string; status: string | null }>(
    db,
    `SELECT DISTINCT m.id, m.title, m.type, m.poster_url, p.title AS after, rv.status FROM media_relation r
       JOIN media p ON p.id = CASE WHEN r.relation = 'sequel' THEN r.from_media_id ELSE r.to_media_id END
       JOIN media m ON m.id = CASE WHEN r.relation = 'sequel' THEN r.to_media_id ELSE r.from_media_id END
       JOIN review pr ON pr.media_id = p.id AND pr.status = 'completed'
       LEFT JOIN review rv ON rv.media_id = m.id
      WHERE r.relation IN ('sequel','prequel') AND r.hidden = 0 AND m.type = 'anime' AND COALESCE(rv.status, '') NOT IN ('completed','dropped','watching') LIMIT 12`,
  ).map((r) => card(r, `Sequel to ${r.after}`, { badge: r.status === "plan" ? "Planned" : null }));

  const planned = all<{ id: number; title: string; type: MediaType; poster_url: string | null; created_at: string }>(db, `SELECT m.id, m.title, m.type, m.poster_url, m.created_at FROM media m JOIN review r ON r.media_id = m.id WHERE m.type = 'anime' AND r.status = 'plan' ORDER BY m.created_at DESC LIMIT 12`).map((r) => card(r, `Added ${r.created_at.slice(0, 10)}`));
  // Backlog: on hold, or planned for more than six months.
  const backlog = all<{ id: number; title: string; type: MediaType; poster_url: string | null; status: string; created_at: string }>(
    db,
    `SELECT m.id, m.title, m.type, m.poster_url, r.status, m.created_at FROM media m JOIN review r ON r.media_id = m.id WHERE m.type = 'anime' AND (r.status = 'on_hold' OR (r.status = 'plan' AND m.created_at < date(?, '-180 days'))) ORDER BY r.status = 'on_hold' DESC, m.created_at LIMIT 12`,
    today,
  ).map((r) => card(r, r.status === "on_hold" ? "On hold" : `Planned since ${r.created_at.slice(0, 10)}`));

  const franchises = all<{ id: number; name: string; done: number; total: number }>(
    db,
    `SELECT f.id, f.name, SUM(COALESCE(r.status, '') = 'completed') done, COUNT(*) total FROM franchise f JOIN franchise_member fm ON fm.franchise_id = f.id JOIN media m ON m.id = fm.media_id LEFT JOIN review r ON r.media_id = m.id
      WHERE f.id IN (SELECT fm2.franchise_id FROM franchise_member fm2 JOIN media m2 ON m2.id = fm2.media_id WHERE m2.type = 'anime') GROUP BY f.id ORDER BY (1.0 * SUM(COALESCE(r.status, '') = 'completed') / COUNT(*)) DESC, f.name LIMIT 10`,
  ).map((f) => ({ ...f, done: Number(f.done), href: `/franchises/${f.id}` }));

  const favorites = all<{ id: number; title: string; type: MediaType; poster_url: string | null; rating: number | null; favs: number }>(
    db,
    `SELECT m.id, m.title, m.type, m.poster_url, r.rating, (SELECT COUNT(*) FROM segment s JOIN episode e ON e.segment_id = s.id JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = m.id AND a.favorite = 1) favs
       FROM media m JOIN review r ON r.media_id = m.id WHERE m.type = 'anime' AND (r.rating >= 4.5 OR r.featured = 1) ORDER BY r.rating DESC, m.title LIMIT 12`,
  ).map((r) => card(r, `You rated it ${r.rating ?? "—"}★${r.favs ? ` · ${r.favs} favourite episode${r.favs === 1 ? "" : "s"}` : ""}`));

  const recent = all<{ eid: number; mid: number; title: string; type: MediaType; label: string; number: number; etitle: string | null; at: string; rating: number | null }>(
    db,
    `SELECT e.id eid, m.id mid, m.title, m.type, s.label, e.number, e.title etitle, a.watched_at at, a.rating FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id
      WHERE m.type = 'anime' AND a.state = 'watched' AND a.watched_at IS NOT NULL ORDER BY a.watched_at DESC LIMIT 10`,
  ).map((r) => ({ episodeId: r.eid, mediaId: r.mid, title: r.title, href: mediaHref({ id: r.mid, type: r.type, title: r.title }), label: `${r.label} · Ep ${r.number}`, episodeTitle: r.etitle, at: r.at, rating: r.rating }));

  // Source pairs: anime ↔ manga/book linked by a relation or by mappings.
  const pairs = all<{ aid: number; at: string; atype: MediaType; ap: string | null; sid: number; st: string; stype: MediaType; sp: string | null }>(
    db,
    `SELECT DISTINCT a.id aid, a.title at, a.type atype, a.poster_url ap, s.id sid, s.title st, s.type stype, s.poster_url sp FROM (
        SELECT media_id AS a, source_media_id AS s FROM adaptation_map
        UNION SELECT from_media_id, to_media_id FROM media_relation WHERE relation = 'source' AND hidden = 0
        UNION SELECT to_media_id, from_media_id FROM media_relation WHERE relation = 'adaptation' AND hidden = 0
     ) x JOIN media a ON a.id = x.a JOIN media s ON s.id = x.s WHERE a.type = 'anime' AND s.type IN ('manga','book','comic') LIMIT 8`,
  );
  const adaptations = pairs.map((p) => ({
    anime: card({ id: p.aid, title: p.at, type: p.atype, poster_url: p.ap }, ""), source: card({ id: p.sid, title: p.st, type: p.stype, poster_url: p.sp }, ""), line: adaptationProgress(p.aid, p.sid, db).line,
  }));

  let recs: AnimeHq["recs"] = { state: "empty", basis: "", items: [] };
  try {
    const r = recommend("for-you", { types: ["anime"], limit: 8 }, db);
    recs = { state: r.state, basis: r.basis, items: r.items.map((i) => ({ key: i.key, title: i.title, href: i.href, posterUrl: i.posterUrl, reason: i.reasons[0]?.text ?? "", origin: i.origin })) };
  } catch {
    recs = { state: "unavailable", basis: "", items: [] };
  }

  return {
    counts: { total: Number(c.total ?? 0), watching: Number(c.watching ?? 0), completed: Number(c.completed ?? 0), planned: Number(c.planned ?? 0), onHold: Number(c.on_hold ?? 0), dropped: Number(c.dropped ?? 0), episodesWatched: epw },
    watching, airing, upcoming, sequels, planned, backlog, franchises, favorites, recent, adaptations, recs,
  };
}
