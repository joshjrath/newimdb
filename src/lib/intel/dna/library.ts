import type { DB } from "../../db";
import type { MediaType } from "../../domain/types";
import { norm } from "../../domain/genres";

/**
 * Your library, flattened into what the taste model needs. Read-only; built per request.
 *
 * Every feature is something recorded about a title (its genres, tags you gave it, creators,
 * franchises, kind, decade). Nothing is inferred from other people's data.
 */

export type Dimension = "genre" | "theme" | "kind" | "creator" | "franchise" | "period" | "character";

export interface Feature {
  dimension: Dimension;
  /** Normalised key (lower case). */
  key: string;
  /** How to show it. */
  label: string;
}
export const featureId = (f: { dimension: string; key: string }) => `${f.dimension}:${f.key}`;

export interface LibItem {
  id: number;
  uid: string;
  type: MediaType;
  title: string;
  year: number | null;
  posterUrl: string | null;
  runtimeMin: number | null;
  rating: number | null;
  status: string | null;
  imdb: number | null;
  imdbVotes: number | null;
  /** Any recorded activity (rating, status past plan, a watch date, a watched episode/read unit/session/run). */
  experienced: boolean;
  createdAt: string;
  features: Feature[];
  /** People you marked as watching/playing with. */
  people: number;
  inSpace: boolean;
  rewatches: number;
}

const safeJson = <T extends unknown[]>(s: string | null): T => {
  try {
    const v = JSON.parse(s ?? "[]");
    return (Array.isArray(v) ? v : []) as T;
  } catch {
    return [] as unknown as T;
  }
};
const decade = (y: number | null) => (y ? `${Math.floor(y / 10) * 10}s` : null);

/** Title case for display when we only have a normalised key. */
const show = (s: string) => s.trim();

export function loadLibrary(db: DB): LibItem[] {
  const rows = db
    .prepare(
      `SELECT m.id, m.uid, m.type, m.anilist_id, m.title, m.year, m.poster_url, m.runtime_min, m.genres, m.created_at,
              COALESCE(m.imdb_rating, CASE WHEN m.third_party_rating_source = 'IMDb' THEN m.third_party_rating END) AS imdb, m.imdb_votes,
              r.rating, r.status, r.watched_on,
              (SELECT COUNT(*) FROM media_person p WHERE p.media_id = m.id) AS people,
              EXISTS (SELECT 1 FROM space_item si WHERE si.media_id = m.id) AS in_space,
              (SELECT COUNT(*) FROM watch_log w WHERE w.media_id = m.id) AS rewatches,
              (EXISTS (SELECT 1 FROM segment s JOIN episode e ON e.segment_id = s.id JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = m.id AND a.state = 'watched')
                OR EXISTS (SELECT 1 FROM reading_unit u JOIN reading_mark k ON k.unit_id = u.id WHERE u.media_id = m.id AND k.state = 'read')
                OR EXISTS (SELECT 1 FROM activity_session x WHERE x.media_id = m.id)
                OR EXISTS (SELECT 1 FROM run x WHERE x.media_id = m.id AND (x.finished_on IS NOT NULL OR x.percent > 0))) AS activity
         FROM media m LEFT JOIN review r ON r.media_id = m.id`,
    )
    .all() as Record<string, unknown>[];
  const tags = new Map<number, string[]>();
  for (const t of db.prepare(`SELECT mt.media_id AS id, t.name FROM media_tag mt JOIN tag t ON t.id = mt.tag_id`).all() as { id: number; name: string }[]) tags.set(t.id, [...(tags.get(t.id) ?? []), t.name]);
  const creators = new Map<number, { name: string; role: string }[]>();
  for (const c of db.prepare(`SELECT media_id AS id, name, role FROM media_creator ORDER BY position`).all() as { id: number; name: string; role: string }[]) creators.set(c.id, [...(creators.get(c.id) ?? []), c]);
  const franchises = new Map<number, { id: number; name: string }[]>();
  for (const f of db.prepare(`SELECT fm.media_id AS mid, f.id, f.name FROM franchise_member fm JOIN franchise f ON f.id = fm.franchise_id`).all() as { mid: number; id: number; name: string }[])
    franchises.set(f.mid, [...(franchises.get(f.mid) ?? []), { id: f.id, name: f.name }]);

  // Catalogue metadata for anime in your library (genres, non-spoiler tags, studios): public facts
  // about the title, so your anime and the catalogue are described in the same terms.
  // Matched by AniList id, or for an anime without one, by exact (case-insensitive) title.
  const cat = new Map<number, { genres: string; tags: string; studios: string }>();
  const catByTitle = new Map<string, { genres: string; tags: string; studios: string }>();
  for (const c of db.prepare(`SELECT anilist_id, lower(title) AS t, genres, tags, studios FROM anime_catalog WHERE anilist_id IN (SELECT anilist_id FROM media WHERE anilist_id IS NOT NULL) OR lower(title) IN (SELECT lower(title) FROM media WHERE type = 'anime')`).all() as { anilist_id: number; t: string; genres: string; tags: string; studios: string }[]) {
    cat.set(c.anilist_id, c);
    catByTitle.set(c.t, c);
  }

  return rows.map((r) => {
    const id = Number(r.id);
    const type = r.type as MediaType;
    const feats: Feature[] = [];
    const seen = new Set<string>();
    const add = (dimension: Dimension, label: string) => {
      const key = norm(label);
      if (!key) return;
      const fid = `${dimension}:${key}`;
      if (seen.has(fid)) return;
      seen.add(fid);
      feats.push({ dimension, key, label: show(label) });
    };
    let genres: string[] = [];
    try {
      genres = JSON.parse(String(r.genres ?? "[]"));
    } catch {}
    for (const g of genres) if (typeof g === "string") add("genre", g);
    for (const t of tags.get(id) ?? []) add("theme", t);
    const c = r.anilist_id != null ? cat.get(Number(r.anilist_id)) : type === "anime" ? catByTitle.get(String(r.title).toLowerCase()) : undefined;
    if (c) {
      for (const g of safeJson<string[]>(c.genres)) if (typeof g === "string") add("genre", g);
      for (const t of safeJson<({ name: string; rank?: number; spoiler?: boolean } | string)[]>(c.tags)) {
        const o = typeof t === "string" ? { name: t, rank: 60, spoiler: false } : t;
        if (!o.spoiler && (o.rank ?? 60) >= 50) add("theme", o.name);
      }
      for (const s of safeJson<(string | { name: string })[]>(c.studios).slice(0, 3)) add("creator", typeof s === "string" ? s : s.name);
    }
    for (const c of creators.get(id) ?? []) add("creator", c.name);
    for (const f of franchises.get(id) ?? []) feats.push({ dimension: "franchise", key: String(f.id), label: f.name });
    add("kind", type);
    const d = decade(r.year as number | null);
    if (d) add("period", d);
    const status = (r.status as string | null) ?? null;
    const experienced = r.rating != null || (status != null && status !== "plan") || r.watched_on != null || Boolean(r.activity);
    return {
      id, uid: String(r.uid), type, title: String(r.title), year: (r.year as number | null) ?? null, posterUrl: (r.poster_url as string | null) ?? null,
      runtimeMin: (r.runtime_min as number | null) ?? null, rating: (r.rating as number | null) ?? null, status, imdb: (r.imdb as number | null) ?? null,
      imdbVotes: (r.imdb_votes as number | null) ?? null, experienced, createdAt: String(r.created_at), features: feats,
      people: Number(r.people ?? 0), inSpace: Boolean(r.in_space), rewatches: Number(r.rewatches ?? 0),
    };
  });
}
