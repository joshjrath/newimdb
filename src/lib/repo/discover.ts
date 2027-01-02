import { getDb, type DB } from "../db";
import type { CatalogEntry } from "../providers/anilistCatalog";
import { fanVotes, isContinuation, judge, learn, RECOMMENDABLE, scoreAll, sharedTags, similarity, type Example, type Scored, type TasteModel } from "../domain/animeTaste";
import { seriesKey } from "../domain/animeSeasons";
import { allCatalog, catalogSize, catalogState, getCatalog } from "./catalog";
import { libraryIndex } from "./animeSeasons";

/**
 * Discover (anime): your library joined to the local catalogue, your taste learned from it, and
 * everything the pages need: rows for Recommended, a page per title with "More like this", and a
 * browsable directory. Computed on request from local data only (a few thousand titles: fast).
 */

export interface Card {
  id: number;
  title: string;
  year: number | null;
  format: string | null;
  episodes: number | null;
  cover: string | null;
  color: string | null;
  score: number | null;
  popularity: number;
  status: string | null;
  match: number;
  predicted: number;
  why: string[];
  fans: string[];
  /** Your copy, when it's already in your library. */
  mine: { mediaId: number; href: string; status: string | null } | null;
  /** For a continuation: the part you've seen, which it follows. */
  follows?: { mediaId: number; title: string } | null;
}

export interface Row {
  key: string;
  title: string;
  sub?: string;
  cards: Card[];
}

interface Ctx {
  db: DB;
  catalog: CatalogEntry[];
  byId: Map<number, CatalogEntry>;
  model: TasteModel;
  examples: Example[];
  scored: Map<number, Scored>;
  /** catalogue id → your library entry */
  mine: Map<number, { mediaId: number; href: string; status: string | null; complete: boolean; title: string }>;
  dismissed: Set<number>;
  /** Films and specials placed earlier in a show's story than where you've watched to (never "next"). */
  passed: Set<number>;
}

function load(db = getDb()): Ctx {
  const catalog = allCatalog(db);
  const byId = new Map(catalog.map((e) => [e.anilistId, e]));
  const lib = libraryIndex(db);
  const reviews = new Map((db.prepare(`SELECT m.id, r.rating, r.status FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.type = 'anime'`).all() as { id: number; rating: number | null; status: string | null }[]).map((r) => [r.id, r]));
  // per season: the average of your episode ratings, which beats one rating for the whole series
  const segAvg = new Map(
    (db.prepare(`SELECT e.segment_id sid, AVG(a.rating) avg, COUNT(a.rating) n FROM episode e JOIN episode_assessment a ON a.episode_id = e.id WHERE a.rating IS NOT NULL GROUP BY e.segment_id`).all() as { sid: number; avg: number; n: number }[])
      .filter((r) => r.n >= 3)
      .map((r) => [r.sid, r.avg]),
  );
  const titleIdx = new Map<string, CatalogEntry[]>();
  for (const e of catalog) for (const t of [e.title, e.romaji]) if (t) titleIdx.set(seriesKey(t), [...(titleIdx.get(seriesKey(t)) ?? []), e]);

  const { mine, examples, passed } = matchLibrary(db, catalog, byId, lib, reviews, segAvg, titleIdx);
  const model = learn(examples);
  const fans = fanVotes(examples, model.mean);
  const scored = new Map(scoreAll(model, catalog, fans).map((s) => [s.entry.anilistId, s]));
  const dismissed = new Set(
    (db.prepare(`SELECT key FROM recommendation_dismissed WHERE key LIKE 'anilist:%'`).all() as { key: string }[]).map((r) => Number(r.key.slice(8))),
  );
  return { db, catalog, byId, model, examples, scored, mine, dismissed, passed };
}

/**
 * Which catalogue entries are yours: matched by AniList/MAL id, by name for titles added without ids,
 * and (for a show kept as one title with all its seasons) every later season you've watched into.
 * `passed` holds films and specials placed before where you've watched to.
 */
function matchLibrary(
  db: DB,
  catalog: CatalogEntry[],
  byId: Map<number, CatalogEntry>,
  lib: ReturnType<typeof libraryIndex>,
  reviews: Map<number, { rating: number | null; status: string | null }>,
  segAvg: Map<number, number>,
  titleIdx: Map<string, CatalogEntry[]>,
) {
  const mine: Ctx["mine"] = new Map();
  const examples: Example[] = [];
  const addMine = (e: CatalogEntry, hit: { mediaId: number; seg?: { id: number; watched: number; total: number } }) => {
    if (mine.has(e.anilistId)) return;
    const r = lib.ref(hit as Parameters<typeof lib.ref>[0]);
    const rev = reviews.get(hit.mediaId);
    const complete = hit.seg ? hit.seg.total > 0 && hit.seg.watched >= hit.seg.total : rev?.status === "completed";
    mine.set(e.anilistId, { mediaId: hit.mediaId, href: r.href, status: rev?.status ?? null, complete, title: r.title });
    // what you thought of it: that season's episode ratings, else the series rating; a drop counts against
    let rating = (hit.seg && segAvg.get(hit.seg.id)) ?? rev?.rating ?? null;
    let weight = 1;
    if (rev?.status === "dropped") {
      rating = Math.min(rating ?? 2, 2);
      weight = rev.rating == null ? 0.7 : 1;
    }
    if (rating != null) examples.push({ entry: e, rating, weight });
  };
  for (const e of catalog) {
    const hit = lib.ani.get(e.anilistId) ?? (e.malId ? lib.mal.get(e.malId) : undefined);
    if (hit) addMine(e, hit as { mediaId: number; seg?: { id: number; watched: number; total: number } });
  }
  // library titles added without ids (TMDB, IMDb imports): match them by name
  for (const [id, row] of lib.byId) {
    // Already matched as a series (by a season, cour or the series itself)? A match through a film or
    // special alone (e.g. a movie segment linked to AniList) doesn't line up the show's seasons.
    if ([...mine.entries()].some(([aid, m]) => m.mediaId === id && EPISODIC.has(byId.get(aid)?.format ?? ""))) continue;
    for (const t of [row.title, row.original_title]) {
      const found = t ? titleIdx.get(seriesKey(t)) : undefined;
      // the series itself before its films (a show's title also names its movies)
      const list = found ? [...found].sort((a, b) => Number(EPISODIC.has(b.format ?? "")) - Number(EPISODIC.has(a.format ?? ""))) : undefined;
      const e = list?.find((x) => row.year == null || x.year == null || Math.abs(x.year - row.year) <= 1) ?? list?.[0];
      if (e) {
        addMine(e, { mediaId: id });
        break;
      }
    }
  }
  const passed = markSeasonsYouHave(db, byId, mine, lib, reviews);
  return { mine, examples, passed };
}

/** AniList ids the recommendation engine must treat as already yours (every season you've watched into, and films behind you). */
export function anilistYouHave(db: DB = getDb()): Set<number> {
  const catalog = allCatalog(db);
  const byId = new Map(catalog.map((e) => [e.anilistId, e]));
  const lib = libraryIndex(db);
  const reviews = new Map((db.prepare(`SELECT m.id, r.rating, r.status FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.type = 'anime'`).all() as { id: number; rating: number | null; status: string | null }[]).map((r) => [r.id, r]));
  const titleIdx = new Map<string, CatalogEntry[]>();
  for (const e of catalog) for (const t of [e.title, e.romaji]) if (t) titleIdx.set(seriesKey(t), [...(titleIdx.get(seriesKey(t)) ?? []), e]);
  const { mine, passed } = matchLibrary(db, catalog, byId, lib, reviews, new Map(), titleIdx);
  return new Set([...mine.keys(), ...passed]);
}

const EPISODIC = new Set(["TV", "TV_SHORT", "ONA"]);

/**
 * AniList lists every season (or cour) as its own entry, but a show added from TMDB or TVmaze is one
 * title with all its seasons and no AniList ids, so only one entry (usually the first season) is matched
 * to it. Walk that entry's sequels in order and line their episodes up with the show's own episodes
 * (its seasons and cours, in order): an entry you've watched into is yours, and finished when you've
 * watched all of it. A later season you haven't started stays out, so it can still be suggested.
 * Returns the films and specials along the way that sit before where you've watched to.
 */
function markSeasonsYouHave(
  db: DB,
  byId: Map<number, CatalogEntry>,
  mine: Ctx["mine"],
  lib: ReturnType<typeof libraryIndex>,
  reviews: Map<number, { rating: number | null; status: string | null }>,
): Set<number> {
  const passed = new Set<number>();
  const eps = new Map<number, { total: number; upTo: number }>();
  for (const r of db
    .prepare(
      `SELECT s.media_id AS mediaId, COALESCE(a.state, 'unwatched') AS state FROM segment s JOIN episode e ON e.segment_id = s.id
       LEFT JOIN episode_assessment a ON a.episode_id = e.id JOIN media m ON m.id = s.media_id
       WHERE m.type = 'anime' AND s.kind IN ('season', 'cour') ORDER BY s.media_id, s.position, s.id, e.number`,
    )
    .all() as { mediaId: number; state: string }[]) {
    const p = eps.get(r.mediaId) ?? { total: 0, upTo: 0 };
    p.total++;
    if (r.state === "watched" || r.state === "skipped") p.upTo = p.total;
    eps.set(r.mediaId, p);
  }
  // series-level matches only: a match to one cour (by its own AniList/MAL id) is already exact
  const starts = [...mine.entries()].filter(([id, m]) => {
    const hit = lib.ani.get(id) ?? (byId.get(id)?.malId ? lib.mal.get(byId.get(id)!.malId!) : undefined);
    return !hit?.seg && eps.has(m.mediaId);
  });
  for (const [startId, m] of starts) {
    const p = eps.get(m.mediaId)!;
    const upTo = reviews.get(m.mediaId)?.status === "completed" ? p.total : p.upTo;
    let cum = 0;
    const seen = new Set<number>();
    for (let cur = byId.get(startId); cur && !seen.has(cur.anilistId) && seen.size < 40; ) {
      seen.add(cur.anilistId);
      if (EPISODIC.has(cur.format ?? "")) {
        const from = cum;
        const to = cur.episodes == null ? Infinity : cum + cur.episodes;
        if (cur.anilistId === startId) {
          if (cur.episodes != null) m.complete = upTo >= to;
        } else if (from < upTo && !mine.has(cur.anilistId)) {
          mine.set(cur.anilistId, { mediaId: m.mediaId, href: m.href, status: m.status, complete: upTo >= to, title: m.title });
        }
        if (to === Infinity) break;
        cum = to;
      } else if (cum > 0 && cum < upTo) passed.add(cur.anilistId);
      const next = cur.relations.filter((r) => r.type === "SEQUEL" && byId.has(r.id));
      const go = next.find((r) => EPISODIC.has(r.format ?? "")) ?? next[0];
      // a film branching off here (the series goes on without it) is behind you if you've watched past this point
      for (const r of next) if (r !== go && !EPISODIC.has(r.format ?? "") && cum > 0 && cum < upTo) passed.add(r.id);
      cur = byId.get(go?.id ?? -1);
    }
  }
  return passed;
}

function card(c: Ctx, e: CatalogEntry): Card {
  const s = c.scored.get(e.anilistId)!;
  const m = c.mine.get(e.anilistId);
  return {
    id: e.anilistId,
    title: e.title,
    year: e.year,
    format: e.format,
    episodes: e.episodes,
    cover: e.cover,
    color: e.color,
    score: e.score,
    popularity: e.popularity,
    status: e.status,
    match: s.match,
    predicted: Math.round(s.predicted * 2) / 2,
    why: s.why,
    fans: s.fans,
    mine: m ? { mediaId: m.mediaId, href: m.href, status: m.status } : null,
  };
}

/** Somewhere to start: not yours, not dismissed, a series' first part, out (or airing). */
const startable = (c: Ctx, e: CatalogEntry) =>
  !c.mine.has(e.anilistId) && !c.dismissed.has(e.anilistId) && RECOMMENDABLE.has(e.format ?? "") && !isContinuation(e) && e.status !== "NOT_YET_RELEASED" && e.status !== "CANCELLED";

/** The next part of something you finished. */
function continuations(c: Ctx): Card[] {
  const out: Card[] = [];
  for (const e of c.catalog) {
    if (c.mine.has(e.anilistId) || c.passed.has(e.anilistId) || c.dismissed.has(e.anilistId) || !RECOMMENDABLE.has(e.format ?? "") || e.status === "NOT_YET_RELEASED") continue;
    const pre = e.relations.find((r) => r.type === "PREQUEL" && c.mine.get(r.id)?.complete);
    if (!pre) continue;
    const m = c.mine.get(pre.id)!;
    out.push({ ...card(c, e), follows: { mediaId: m.mediaId, title: c.byId.get(pre.id)?.title ?? m.title } });
  }
  return out.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || b.match - a.match);
}

const ranked = (c: Ctx, list: CatalogEntry[]) => list.map((e) => c.scored.get(e.anilistId)!).sort((a, b) => b.score - a.score);

export interface DiscoverHome {
  rows: Row[];
  taste: { mean: number; examples: number; loves: string[]; avoids: string[] };
  catalog: { size: number; running: boolean; step: string; done: number; total: number };
}

export function discoverHome(db = getDb()): DiscoverHome {
  const c = load(db);
  const pool = c.catalog.filter((e) => startable(c, e));
  const top = ranked(c, pool);
  const used = new Set<number>();
  const take = (list: Scored[], n: number, fresh = true) => {
    const out: Card[] = [];
    for (const s of list) {
      if (out.length >= n) break;
      if (fresh && used.has(s.entry.anilistId)) continue;
      used.add(s.entry.anilistId);
      out.push(card(c, s.entry));
    }
    return out;
  };
  const rows: Row[] = [];
  rows.push({ key: "top", title: "Top picks for you", sub: "From everything you've rated, and the shows you dropped", cards: take(top, 18) });
  const cont = continuations(c);
  if (cont.length) rows.push({ key: "continue", title: "Continue the story", sub: "The next part of series you finished", cards: cont.slice(0, 18) });
  // because you loved…: your highest-rated, most recent favourites
  const favs = [...c.examples].filter((x) => x.rating >= 4).sort((a, b) => b.rating - a.rating || (b.entry.year ?? 0) - (a.entry.year ?? 0));
  const seenSeries = new Set<string>();
  for (const f of favs) {
    if (rows.filter((r) => r.key.startsWith("because")).length >= 3) break;
    const k = seriesKey(f.entry.romaji ?? f.entry.title).split(" ").slice(0, 2).join(" ");
    if (seenSeries.has(k)) continue;
    seenSeries.add(k);
    const like = pool
      .map((e) => ({ e, sim: similarity(f.entry, e) }))
      .filter((x) => x.sim > 0.25)
      .sort((a, b) => b.sim * 0.65 + (c.scored.get(b.e.anilistId)!.score * 0.35) - (a.sim * 0.65 + c.scored.get(a.e.anilistId)!.score * 0.35))
      .map((x) => c.scored.get(x.e.anilistId)!);
    const cards = take(like, 12, false);
    if (cards.length >= 4) rows.push({ key: `because-${f.entry.anilistId}`, title: `Because you loved ${f.entry.title}`, sub: `Rated ${f.rating}★`, cards });
  }
  // the tags you rate highest (seen in at least three of your titles)
  const tagAff = [...c.model.affinity].filter(([k, a]) => k.startsWith("tag:") && a.n >= 3).sort((a, b) => b[1].value - a[1].value);
  for (const [k] of tagAff.slice(0, 2)) {
    const tag = k.slice(4);
    const list = ranked(c, pool.filter((e) => e.tags.some((t) => t.name === tag && t.rank >= 60 && !t.spoiler)));
    const cards = take(list, 12);
    if (cards.length >= 4) rows.push({ key: `tag-${tag}`, title: `More ${tag}`, sub: "One of the things you rate highest", cards });
  }
  const pops = pool.map((e) => e.popularity).sort((a, b) => a - b);
  const p40 = pops[Math.floor(pops.length * 0.4)] ?? 0;
  const gems = take(top.filter((s) => s.entry.popularity <= p40 && (s.entry.score ?? 0) >= 72), 12);
  if (gems.length >= 4) rows.push({ key: "gems", title: "Hidden gems", sub: "Well loved, rarely seen, and very you", cards: gems });
  const airing = take(top.filter((s) => s.entry.status === "RELEASING"), 12);
  if (airing.length >= 4) rows.push({ key: "airing", title: "Airing now", sub: "New episodes every week", cards: airing });

  const loves = tagAff.slice(0, 6).map(([k]) => k.slice(4));
  const avoids = [...c.model.affinity].filter(([k, a]) => (k.startsWith("tag:") || k.startsWith("genre:")) && a.n >= 2 && a.value < -0.15).sort((a, b) => a[1].value - b[1].value).slice(0, 4).map(([k]) => k.split(":")[1]);
  const st = catalogState();
  return { rows: rows.filter((r) => r.cards.length), taste: { mean: c.model.mean, examples: c.model.examples, loves, avoids }, catalog: { size: catalogSize(db), running: st.running, step: st.step, done: st.done, total: st.total } };
}

export interface TitlePage {
  entry: CatalogEntry;
  card: Card;
  reasons: { label: string; value: number }[];
  related: { type: string; card: Card | null; id: number }[];
  similar: (Card & { shared: string[] })[];
  examples: number;
}

export function discoverTitle(id: number, db = getDb()): TitlePage | null {
  const e = getCatalog(id, db);
  if (!e) return null;
  const c = load(db);
  if (!c.scored.has(id)) return null;
  const { contributions } = judge(c.model, e);
  const franchise = new Set([id, ...e.relations.map((r) => r.id)]);
  const similar = c.catalog
    .filter((x) => !franchise.has(x.anilistId) && !x.relations.some((r) => r.id === id) && !c.mine.has(x.anilistId) && RECOMMENDABLE.has(x.format ?? "") && !isContinuation(x) && !c.dismissed.has(x.anilistId))
    .map((x) => ({ x, sim: similarity(e, x) }))
    .filter((v) => v.sim > 0.2)
    .sort((a, b) => b.sim * 0.7 + c.scored.get(b.x.anilistId)!.score * 0.3 - (a.sim * 0.7 + c.scored.get(a.x.anilistId)!.score * 0.3))
    .slice(0, 18)
    .map((v) => ({ ...card(c, v.x), shared: sharedTags(e, v.x) }));
  const ORDER = ["PREQUEL", "SEQUEL", "PARENT", "SIDE_STORY", "SPIN_OFF", "ALTERNATIVE", "SUMMARY"];
  const related = e.relations
    .filter((r) => ORDER.includes(r.type))
    .sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type))
    .map((r) => ({ type: r.type, id: r.id, card: c.byId.has(r.id) ? card(c, c.byId.get(r.id)!) : null }));
  return {
    entry: e,
    card: card(c, e),
    reasons: contributions.filter((x) => Math.abs(x.value) > 0.02).slice(0, 8).map((x) => ({ label: x.label, value: x.value })),
    related,
    similar,
    examples: c.model.examples,
  };
}

export interface BrowseQuery {
  q?: string;
  genre?: string;
  tag?: string;
  format?: string;
  from?: number;
  to?: number;
  sort?: "match" | "score" | "popular" | "new";
  hideMine?: boolean;
  firstParts?: boolean;
  page?: number;
}

export function discoverBrowse(q: BrowseQuery, db = getDb()): { cards: Card[]; total: number; genres: string[]; tags: string[] } {
  const c = load(db);
  const term = q.q?.trim() ? seriesKey(q.q) : null;
  const list = c.catalog.filter(
    (e) =>
      !c.dismissed.has(e.anilistId) &&
      (!term || [e.title, e.romaji, e.native].some((t) => t && seriesKey(t).includes(term))) &&
      (!q.genre || e.genres.includes(q.genre)) &&
      (!q.tag || e.tags.some((t) => t.name === q.tag && t.rank >= 50)) &&
      (!q.format || e.format === q.format) &&
      (!q.from || (e.year ?? 0) >= q.from) &&
      (!q.to || (e.year ?? 9999) <= q.to) &&
      (!q.hideMine || !c.mine.has(e.anilistId)) &&
      (!q.firstParts || !isContinuation(e)),
  );
  const sort = q.sort ?? "match";
  const key = (e: CatalogEntry) => (sort === "score" ? (e.score ?? 0) * 1e7 + e.popularity : sort === "popular" ? e.popularity : sort === "new" ? (e.year ?? 0) * 1e7 + e.popularity : c.scored.get(e.anilistId)!.score);
  list.sort((a, b) => key(b) - key(a));
  const page = Math.max(1, q.page ?? 1);
  const genres = [...new Set(c.catalog.flatMap((e) => e.genres))].sort();
  const tagCount = new Map<string, number>();
  for (const e of c.catalog) for (const t of e.tags) if (t.rank >= 50 && !t.spoiler) tagCount.set(t.name, (tagCount.get(t.name) ?? 0) + 1);
  const tags = [...tagCount].filter(([, n]) => n >= 15).map(([t]) => t).sort();
  return { cards: list.slice((page - 1) * 48, page * 48).map((e) => card(c, e)), total: list.length, genres, tags };
}
