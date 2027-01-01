import type { DB } from "../../db";
import { norm } from "../../domain/genres";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { TYPICAL_RUNTIME } from "../../analytics/ledger";
import { fixturesOn } from "../../providers/catalog/core";
import { FIXTURES } from "../../providers/catalog/fixtures";
import { tmdbConfigured } from "../../providers/tmdb";
import type { Duration } from "../contracts";
import type { Feature, LibItem } from "../dna/library";

/**
 * Everything a recommendation can be drawn from, all read locally:
 *  - your library (titles you haven't experienced yet, or are partway through)
 *  - the cached AniList anime catalogue (anime_catalog, filled by the background crawler)
 *  - cached TMDB picks (recommendation table, filled by the recommendations job)
 *  - sample catalogue entries, ONLY when CATALOG_FIXTURES=1, and always labelled "sample"
 * Nothing is fetched live here, so library recommendations work fully offline.
 */
export interface Candidate {
  key: string;
  mediaId?: number;
  type: MediaType;
  title: string;
  year: number | null;
  posterUrl: string | null;
  href?: string;
  origin: "library" | "cached" | "sample";
  features: Feature[];
  /** Crowd score on 0–10 (IMDb, AniList/10), when known. Used only as a small tie-breaker. */
  quality: number | null;
  qualitySource: string | null;
  /** How many people rated it on the source (for "hidden gems"). */
  popularity: number | null;
  popularitySource: string | null;
  lib?: LibItem;
  /** External ids, to recognise a catalogue item that's already in your library. */
  ids: { anilist?: number | null; mal?: number | null; tmdb?: number | null };
  episodes?: number | null;
  episodeMin?: number | null;
  totalMin?: number | null;
  durationBasis?: Duration["basis"];
  /** Catalogue relations (AniList): e.g. { type: "PREQUEL", id }. */
  relations?: { type: string; id: number }[];
}

const feat = (dimension: Feature["dimension"], label: string): Feature | null => {
  const key = norm(label);
  return key ? { dimension, key, label } : null;
};
const decade = (y: number | null) => (y ? `${Math.floor(y / 10) * 10}s` : null);
function basicFeatures(type: MediaType, year: number | null, genres: string[], themes: string[] = [], creators: string[] = []): Feature[] {
  const out: Feature[] = [];
  const seen = new Set<string>();
  const push = (f: Feature | null) => {
    if (f && !seen.has(`${f.dimension}:${f.key}`)) (seen.add(`${f.dimension}:${f.key}`), out.push(f));
  };
  for (const g of genres) push(feat("genre", g));
  for (const t of themes) push(feat("theme", t));
  for (const c of creators) push(feat("creator", c));
  push(feat("kind", type));
  const d = decade(year);
  if (d) push(feat("period", d));
  return out;
}
const parse = <T>(s: unknown, d: T): T => {
  try {
    return s == null ? d : (JSON.parse(String(s)) as T);
  } catch {
    return d;
  }
};

export interface ProviderState {
  name: string;
  state: "live" | "cached" | "unavailable" | "unconfigured";
}

export function libraryCandidates(db: DB, lib: LibItem[]): Candidate[] {
  const ids = new Map((db.prepare(`SELECT id, anilist_id, mal_id, tmdb_id FROM media`).all() as { id: number; anilist_id: number | null; mal_id: number | null; tmdb_id: number | null }[]).map((r) => [r.id, r]));
  const eps = new Map((db.prepare(`SELECT s.media_id AS id, COUNT(e.id) AS n FROM segment s JOIN episode e ON e.segment_id = s.id WHERE s.kind IN ('season','cour') GROUP BY s.media_id`).all() as { id: number; n: number }[]).map((r) => [r.id, r.n]));
  const est = new Map((db.prepare(`SELECT media_id AS id, minutes, scope FROM duration_estimate`).all() as { id: number; minutes: number; scope: string }[]).map((r) => [r.id, r]));
  return lib.map((t) => {
    const x = ids.get(t.id);
    const e = est.get(t.id);
    const n = eps.get(t.id) ?? null;
    let totalMin: number | null = null;
    let basis: Duration["basis"] = "unknown";
    let episodeMin: number | null = null;
    if (e && e.scope !== "per_unit") (totalMin = e.minutes), (basis = "user");
    else if (t.type === "movie") (totalMin = t.runtimeMin ?? TYPICAL_RUNTIME.movie), (basis = t.runtimeMin ? "verified" : "assumed");
    else if ((t.type === "tv" || t.type === "anime") && n) {
      episodeMin = t.runtimeMin ?? TYPICAL_RUNTIME[t.type];
      totalMin = n * episodeMin;
      basis = t.runtimeMin ? "verified" : "assumed";
    }
    return {
      key: `media:${t.id}`, mediaId: t.id, type: t.type, title: t.title, year: t.year, posterUrl: t.posterUrl, href: mediaHref(t), origin: "library" as const,
      features: t.features, quality: t.imdb, qualitySource: t.imdb != null ? "IMDb" : null, popularity: t.imdbVotes, popularitySource: t.imdbVotes != null ? "IMDb votes" : null,
      lib: t, ids: { anilist: x?.anilist_id, mal: x?.mal_id, tmdb: x?.tmdb_id }, episodes: n, episodeMin, totalMin, durationBasis: basis,
    };
  });
}

export function catalogueCandidates(db: DB): { items: Candidate[]; providers: ProviderState[] } {
  const items: Candidate[] = [];
  const providers: ProviderState[] = [];
  const anime = db.prepare(`SELECT anilist_id, mal_id, title, format, year, episodes, duration, score, popularity, genres, tags, studios, relations, cover FROM anime_catalog WHERE adult = 0`).all() as Record<string, unknown>[];
  providers.push({ name: "AniList catalogue", state: anime.length ? "cached" : "unavailable" });
  for (const a of anime) {
    const tags = parse<{ name: string; rank?: number; spoiler?: boolean }[] | string[]>(a.tags, []);
    // Spoiler-tagged catalogue tags are never used as reasons.
    const themes = tags.map((t) => (typeof t === "string" ? { name: t, rank: 60, spoiler: false } : t)).filter((t) => !t.spoiler && (t.rank ?? 60) >= 50).map((t) => t.name).slice(0, 12);
    const studios = parse<(string | { name: string })[]>(a.studios, []).map((s) => (typeof s === "string" ? s : s.name)).slice(0, 3);
    const episodes = (a.episodes as number | null) ?? null;
    const epMin = (a.duration as number | null) ?? null;
    items.push({
      key: `anilist:${a.anilist_id}`, type: "anime", title: String(a.title), year: (a.year as number | null) ?? null, posterUrl: (a.cover as string | null) ?? null,
      href: `/discover/anime/${a.anilist_id}`, origin: "cached", features: basicFeatures("anime", (a.year as number | null) ?? null, parse<string[]>(a.genres, []), themes, studios),
      quality: a.score != null ? Number(a.score) / 10 : null, qualitySource: a.score != null ? "AniList" : null, popularity: Number(a.popularity ?? 0) || null, popularitySource: "AniList members",
      ids: { anilist: Number(a.anilist_id), mal: (a.mal_id as number | null) ?? null }, episodes, episodeMin: epMin,
      totalMin: episodes && epMin ? episodes * epMin : null, durationBasis: episodes && epMin ? "verified" : "unknown",
      relations: parse<{ type: string; id: number }[]>(a.relations, []).filter((r) => r && typeof r.id === "number"),
    });
  }
  const tm = db.prepare(`SELECT key, type, data FROM recommendation WHERE person_id IS NULL`).all() as { key: string; type: MediaType; data: string }[];
  providers.push({ name: "TMDB picks", state: tm.length ? "cached" : tmdbConfigured() ? "unavailable" : "unconfigured" });
  const seenAnilist = new Set(items.map((i) => i.ids.anilist));
  for (const r of tm) {
    const d = parse<Record<string, unknown>>(r.data, {});
    if (d.anilistId && seenAnilist.has(Number(d.anilistId))) continue;
    const tmdb = d.tmdb as { kind: string; id: number } | null;
    const imdb = d.imdb as { rating: number | null; votes: number | null } | null;
    const aud = d.audience as { score: number; votes: number; source: string } | null;
    const year = (d.year as number | null) ?? null;
    const episodes = (d.episodes as number | null) ?? null;
    items.push({
      key: tmdb ? `tmdb:${tmdb.kind}-${tmdb.id}` : `rec:${r.key}`, type: r.type, title: String(d.title ?? ""), year, posterUrl: (d.posterUrl as string | null) ?? null,
      origin: "cached", features: basicFeatures(r.type, year, (d.genres as string[]) ?? []),
      quality: imdb?.rating ?? aud?.score ?? null, qualitySource: imdb?.rating != null ? "IMDb" : aud ? aud.source : null,
      popularity: imdb?.votes ?? aud?.votes ?? null, popularitySource: imdb?.votes != null ? "IMDb votes" : aud ? `${aud.source} votes` : null,
      ids: { tmdb: tmdb?.id ?? null, anilist: (d.anilistId as number | null) ?? null, mal: (d.malId as number | null) ?? null }, episodes,
      episodeMin: r.type === "movie" ? null : TYPICAL_RUNTIME[r.type] || null,
      totalMin: r.type === "movie" ? TYPICAL_RUNTIME.movie : episodes ? episodes * TYPICAL_RUNTIME[r.type] : null,
      durationBasis: r.type === "movie" || episodes ? "assumed" : "unknown",
    });
  }
  if (fixturesOn()) {
    providers.push({ name: "Sample catalogue (not live)", state: "cached" });
    for (const f of FIXTURES)
      items.push({
        key: `${f.provider}:${f.providerId}`, type: f.kind, title: f.title, year: f.year ?? null, posterUrl: f.posterUrl ?? null, origin: "sample",
        features: basicFeatures(f.kind, f.year ?? null, f.genres ?? [], [], (f.creators ?? []).map((c) => c.name)), quality: null, qualitySource: null, popularity: null, popularitySource: null, ids: {},
        durationBasis: "unknown", totalMin: null,
      });
  }
  return { items, providers };
}

/** Is this catalogue item already in your library (same format)? Adaptations in another format are not. */
export function inLibraryMatcher(lib: LibItem[], libIds: Candidate[]) {
  const byTitle = new Set(lib.map((t) => `${t.type}|${norm(t.title)}`));
  const anilist = new Set(libIds.map((c) => c.ids.anilist).filter(Boolean));
  const mal = new Set(libIds.map((c) => c.ids.mal).filter(Boolean));
  const tmdb = new Set(libIds.map((c) => `${c.type}|${c.ids.tmdb}`).filter((k) => !k.endsWith("|null") && !k.endsWith("|undefined")));
  return (c: Candidate) =>
    byTitle.has(`${c.type}|${norm(c.title)}`) || (c.ids.anilist != null && anilist.has(c.ids.anilist)) || (c.ids.mal != null && mal.has(c.ids.mal)) || (c.ids.tmdb != null && tmdb.has(`${c.type}|${c.ids.tmdb}`));
}

/** AniList id → your library title (by stored AniList id, or an anime with the same title in the catalogue). */
export function anilistToLibrary(db: DB, lib: LibItem[]): Map<number, LibItem> {
  const byId = new Map(lib.map((t) => [t.id, t]));
  const out = new Map<number, LibItem>();
  for (const r of db.prepare(`SELECT c.anilist_id AS a, m.id AS mid FROM anime_catalog c JOIN media m ON m.anilist_id = c.anilist_id OR (m.type = 'anime' AND lower(m.title) = lower(c.title))`).all() as { a: number; mid: number }[]) {
    const t = byId.get(r.mid);
    if (t && !out.has(r.a)) out.set(r.a, t);
  }
  return out;
}
