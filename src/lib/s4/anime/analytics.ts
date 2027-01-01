import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { all, one } from "../../repo/eco/util";
import { listParts, type StoryPartView } from "./structure";
import { revealCtx } from "./reveal";

/**
 * Anime analytics, all from your own records. Averages are of YOUR ratings only and always come
 * with the count they rest on; nothing is estimated. Episode-level heatmaps send compact numbers,
 * not episode records, and are capped for very long series.
 */
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);

export interface HeatmapRow { segmentId: number; label: string; kind: string; cells: [number, number | null, 0 | 1 | 2][] }
/** Per season/cour: [episode number, your rating, 0 unwatched / 1 watched / 2 skipped]. */
export function episodeHeatmap(mediaId: number, db: DB = getDb(), cap = 3000): { rows: HeatmapRow[]; truncated: boolean; rated: number; total: number } {
  const rows = all<{ sid: number; label: string; kind: string; number: number; rating: number | null; state: string | null }>(
    db,
    `SELECT s.id sid, s.label, s.kind, e.number, a.rating, a.state FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id
      WHERE s.media_id = ? ORDER BY CASE WHEN s.kind IN ('season','cour') THEN 0 ELSE 1 END, s.position, s.id, e.number LIMIT ?`,
    mediaId, cap + 1,
  );
  const truncated = rows.length > cap;
  const by = new Map<number, HeatmapRow>();
  let rated = 0;
  for (const r of rows.slice(0, cap)) {
    const row = by.get(r.sid) ?? { segmentId: r.sid, label: r.label, kind: r.kind, cells: [] };
    if (r.rating != null) rated++;
    row.cells.push([r.number, r.rating, r.state === "watched" ? 1 : r.state === "skipped" ? 2 : 0]);
    by.set(r.sid, row);
  }
  return { rows: [...by.values()], truncated, rated, total: Math.min(rows.length, cap) };
}

export interface SeasonStat { segmentId: number; label: string; kind: string; episodes: number; watched: number; avgRating: number | null; rated: number }
export function seasonProgression(mediaId: number, db: DB = getDb()): SeasonStat[] {
  return all<{ sid: number; label: string; kind: string; n: number; w: number; avg: number | null; rated: number }>(
    db,
    `SELECT s.id sid, s.label, s.kind, COUNT(e.id) n, SUM(COALESCE(a.state, 'unwatched') <> 'unwatched') w, AVG(a.rating) avg, COUNT(a.rating) rated
       FROM segment s LEFT JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = ? GROUP BY s.id ORDER BY s.position, s.id`,
    mediaId,
  ).map((r) => ({ segmentId: r.sid, label: r.label, kind: r.kind, episodes: r.n, watched: Number(r.w ?? 0), avgRating: r.avg == null ? null : Math.round(r.avg * 100) / 100, rated: r.rated }));
}

export interface ArcStat { id: number; name: string | null; withheld: boolean; kind: string; episodes: number; watched: number; avgEpisode: number | null; rated: number; yourRating: number | null }
/** Arcs side by side: average of your episode ratings inside each (with counts) and your own arc rating. */
export function arcComparison(mediaId: number, db: DB = getDb()): ArcStat[] {
  const ctx = revealCtx(mediaId, db);
  const parts = listParts(mediaId, db, ctx);
  const eps = all<{ pos: number; rating: number | null }>(
    db,
    `SELECT ROW_NUMBER() OVER (ORDER BY s.position, s.id, e.number, e.id) pos, a.rating FROM episode e JOIN segment s ON s.id = e.segment_id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = ? AND s.kind IN ('season','cour')`,
    mediaId,
  );
  const out: ArcStat[] = [];
  const walk = (list: StoryPartView[]) => {
    for (const p of list) {
      const ratings: number[] = [];
      for (const r of p.ranges) if (r.from != null && r.to != null) for (let i = Math.min(r.from, r.to); i <= Math.max(r.from, r.to); i++) if (eps[i - 1]?.rating != null) ratings.push(eps[i - 1].rating!);
      out.push({ id: p.id, name: p.name, withheld: p.withheld, kind: p.kind, episodes: p.episodes, watched: p.watched, avgEpisode: avg(ratings), rated: ratings.length, yourRating: p.rating });
      walk(p.children);
    }
  };
  walk(parts);
  return out;
}

export interface AnimeInsights {
  titles: { airing: number; completed: number; watching: number; total: number };
  canon: { canon: number; filler: number; mixed: number; original: number; recap: number; special: number; unclassified: number; myFiller: number };
  studios: { name: string; titles: number; avgRating: number | null }[];
  voices: { name: string; credits: number; favorite: boolean }[];
  topEpisodes: { episodeId: number; mediaId: number; title: string; href: string; label: string; rating: number }[];
  rewatches: { episodes: number; titles: number };
  franchises: { id: number; name: string; done: number; total: number }[];
  ratedEpisodes: number;
}

export function animeInsights(db: DB = getDb()): AnimeInsights {
  const t = one<{ total: number; completed: number; watching: number }>(db, `SELECT COUNT(*) total, SUM(r.status = 'completed') completed, SUM(r.status = 'watching') watching FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.type = 'anime'`)!;
  const airing = Number(one<{ n: number }>(db, `SELECT COUNT(DISTINCT m.id) n FROM media m JOIN anime_catalog c ON c.anilist_id = m.anilist_id WHERE m.type = 'anime' AND c.status = 'RELEASING'`)!.n);
  const canonRows = all<{ canon: string | null; n: number }>(
    db,
    `SELECT em.canon, COUNT(*) n FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id LEFT JOIN episode_meta em ON em.episode_id = e.id
      WHERE m.type = 'anime' AND a.state = 'watched' GROUP BY em.canon`,
  );
  const canon = { canon: 0, filler: 0, mixed: 0, original: 0, recap: 0, special: 0, unclassified: 0, myFiller: 0 };
  for (const r of canonRows) {
    const k = (r.canon && r.canon !== "unknown" ? r.canon : "unclassified") as keyof typeof canon;
    canon[k] += r.n;
  }
  canon.myFiller = Number(one<{ n: number }>(db, `SELECT COUNT(*) n FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE m.type = 'anime' AND a.state = 'watched' AND a.filler = 1`)!.n);

  // Studios: from your credits first, else the catalogue; only titles you rated count towards the average.
  const studioRows = all<{ name: string; rating: number | null; mid: number }>(
    db,
    `SELECT c.person AS name, r.rating, m.id mid FROM credit c JOIN media m ON m.id = c.media_id LEFT JOIN review r ON r.media_id = m.id WHERE c.role = 'studio' AND m.type = 'anime'
     UNION
     SELECT j.value AS name, r.rating, m.id mid FROM media m JOIN anime_catalog ac ON ac.anilist_id = m.anilist_id, json_each(ac.studios) j LEFT JOIN review r ON r.media_id = m.id
      WHERE m.type = 'anime' AND NOT EXISTS (SELECT 1 FROM credit c2 WHERE c2.media_id = m.id AND c2.role = 'studio')`,
  );
  const st = new Map<string, { ids: Set<number>; ratings: number[] }>();
  for (const r of studioRows) {
    const s = st.get(r.name) ?? { ids: new Set(), ratings: [] };
    if (!s.ids.has(r.mid)) {
      s.ids.add(r.mid);
      if (r.rating != null) s.ratings.push(r.rating);
    }
    st.set(r.name, s);
  }
  const studios = [...st].map(([name, s]) => ({ name, titles: s.ids.size, avgRating: avg(s.ratings), n: s.ratings.length }))
    .sort((a, b) => (b.n >= 2 ? 1 : 0) - (a.n >= 2 ? 1 : 0) || (b.avgRating ?? 0) - (a.avgRating ?? 0) || b.titles - a.titles).slice(0, 8).map(({ n: _n, ...x }) => x);

  // Voices: only credits whose character is revealed are counted by the title panel; here we count names only (no characters).
  const voices = all<{ name: string; credits: number; fav: number }>(db, `SELECT person AS name, COUNT(DISTINCT media_id) credits, MAX(favorite) fav FROM credit WHERE role = 'voice' GROUP BY lower(person) ORDER BY MAX(favorite) DESC, credits DESC, name LIMIT 8`).map((v) => ({ name: v.name, credits: v.credits, favorite: Boolean(v.fav) }));

  const topEpisodes = all<{ eid: number; mid: number; title: string; type: MediaType; label: string; number: number; rating: number }>(
    db,
    `SELECT e.id eid, m.id mid, m.title, m.type, s.label, e.number, a.rating FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id
      WHERE m.type = 'anime' AND a.state = 'watched' AND a.rating IS NOT NULL ORDER BY a.rating DESC, a.favorite DESC, a.watched_at DESC LIMIT 10`,
  ).map((r) => ({ episodeId: r.eid, mediaId: r.mid, title: r.title, href: mediaHref({ id: r.mid, type: r.type, title: r.title }), label: `${r.label} · Ep ${r.number}`, rating: r.rating }));

  const rw = one<{ e: number; t: number }>(db, `SELECT COUNT(*) e, COUNT(DISTINCT s.media_id) t FROM episode_rewatch w JOIN episode e ON e.id = w.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE m.type = 'anime'`)!;
  const franchises = all<{ id: number; name: string; done: number; total: number }>(
    db,
    `SELECT f.id, f.name, SUM(COALESCE(r.status, '') = 'completed') done, COUNT(*) total FROM franchise f JOIN franchise_member fm ON fm.franchise_id = f.id LEFT JOIN review r ON r.media_id = fm.media_id
      WHERE f.id IN (SELECT fm2.franchise_id FROM franchise_member fm2 JOIN media m2 ON m2.id = fm2.media_id WHERE m2.type = 'anime') GROUP BY f.id ORDER BY f.name LIMIT 20`,
  ).map((f) => ({ ...f, done: Number(f.done) }));
  const ratedEpisodes = Number(one<{ n: number }>(db, `SELECT COUNT(*) n FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE m.type = 'anime' AND a.rating IS NOT NULL`)!.n);
  return { titles: { airing, completed: Number(t.completed ?? 0), watching: Number(t.watching ?? 0), total: t.total }, canon, studios, voices, topEpisodes, rewatches: { episodes: rw.e, titles: rw.t }, franchises, ratedEpisodes };
}
