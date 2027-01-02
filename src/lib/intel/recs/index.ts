import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import { TYPE_LABEL, type MediaType } from "../../domain/types";
import { progressFor } from "../../spoiler/shield";
import { INVERSE, type Relation } from "../../repo/eco/franchises";
import type { Duration, Evidence, Forecast, Rec, RecMode, RecOptions, RecResult } from "../contracts";
import { MIN_RATINGS } from "../dna";
import { featureId, loadLibrary, type Feature, type LibItem } from "../dna/library";
import { buildModel, featureWeight, loadAdjustments, loadPenalties, stars, type TasteModel } from "../dna/model";
import { anilistToLibrary, catalogueCandidates, inLibraryMatcher, libraryCandidates, type Candidate, type ProviderState } from "./candidates";
import { activeFeedback, feedbackIndex } from "./feedback";
import { anilistYouHave } from "../../repo/discover";

/**
 * Recommendations in ten modes, all scored from your own records (see RECOMMENDATIONS.md).
 *
 * A candidate's taste score is the predicted difference from your average rating:
 *   taste = Σ w(f)·c(dim) / √(number of its features you have a weight for)
 * with w(f) the shrunk per-feature enjoyment from the DNA model (corrections and "less like
 * this" included) and c(dim) a per-dimension factor. Each pick lists the features that moved it
 * most, with the titles behind them; a large negative one is shown as a heads-up, not hidden.
 *
 * Crowd scores (IMDb, AniList) only break ties (±0.15★ at most) in "For You"; "Hidden Gems"
 * uses popularity explicitly. Nothing is random: the same records give the same list.
 */

export const DIM_FACTOR: Record<Feature["dimension"], number> = { genre: 1, theme: 0.8, creator: 0.8, franchise: 1, period: 0.3, kind: 0.5, character: 0 };
const TASTE_MODES = new Set<RecMode>(["for-you", "hidden-gems", "something-different", "favorites"]);
export const SHORT_MIN = 120;
export const LONG_MIN = 20 * 60;
export const MODE_LABEL: Record<RecMode, string> = {
  "for-you": "For You",
  "hidden-gems": "Hidden Gems",
  "finish-something": "Finish Something",
  "something-different": "Something Different",
  favorites: "Based on Favourites",
  together: "Watch Together",
  short: "Short",
  long: "Long-Term Adventures",
  backlog: "From Your Backlog",
  services: "Available Through Your Services",
};
export const MODE_BLURB: Record<RecMode, string> = {
  "for-you": "Your best predicted matches across every format.",
  "hidden-gems": "Strong matches that few people have rated.",
  "finish-something": "Things you've started, closest to done first.",
  "something-different": "Outside your usual, without the things you rate low.",
  favorites: "Close to the titles you rated highest.",
  together: "For your shared spaces and the people you watch with.",
  short: "Fits in about two hours.",
  long: "Twenty hours or more to settle into.",
  backlog: "Already on your list, best match first.",
  services: "On services you've recorded as active.",
};

interface Scored {
  c: Candidate;
  score: number;
  reasons: Evidence[];
  line?: string;
  commitment?: Duration;
}

function fmtMin(m: number) {
  if (m < 60) return `${Math.round(m)} min`;
  const h = Math.floor(m / 60);
  const r = Math.round(m - h * 60);
  return r ? `${h} h ${r} min` : `${h} h`;
}
function duration(c: Candidate, remainingMin?: number | null): Duration | undefined {
  const min = remainingMin ?? c.totalMin ?? null;
  const basis = c.durationBasis ?? "unknown";
  if (min == null || basis === "unknown") return { minutes: null, basis: "unknown", label: "Length unknown" };
  const prefix = basis === "assumed" ? "about " : "";
  return { minutes: Math.round(min), basis, label: `${prefix}${fmtMin(min)}${remainingMin != null ? " left" : ""}${basis === "assumed" ? " (typical length)" : basis === "user" ? " (your estimate)" : ""}` };
}

/** The taste score and the features behind it. */
export function taste(m: TasteModel, c: Candidate) {
  const parts: { f: Feature; w: number; n: number; top: { id: number; title: string; rating: number; type: string }[] }[] = [];
  let sum = 0;
  let known = 0;
  let hiddenHit = false;
  for (const f of c.features) {
    const { w, stat } = featureWeight(m, f);
    if (stat?.adjusted === "hide") hiddenHit = true;
    if (!stat || (stat.rated === 0 && !stat.adjusted && !m.penalties.has(featureId(f)))) continue;
    const contrib = w * DIM_FACTOR[f.dimension];
    known++;
    sum += contrib;
    parts.push({ f, w: contrib, n: stat.rated, top: stat.ratedItems.slice(0, 2) });
  }
  const score = known ? sum / Math.sqrt(known) : 0;
  parts.sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
  return { score, parts, known, hiddenHit };
}

/**
 * Sprint 05: the taste score as a forecast on your own scale, with a range and a confidence that
 * says why. `extra` adds other grounded adjustments (e.g. continuing a title you liked). A forecast
 * is never saved as a rating.
 */
export function forecastFrom(m: TasteModel, t: ReturnType<typeof taste>, extra = 0): Forecast {
  const mean = m.mean ?? 3.5;
  const evidence = t.parts.reduce((a, p) => a + Math.min(p.n, 10), 0);
  const confidence: Forecast["confidence"] = t.known >= 4 && evidence >= 20 && m.ratedCount >= 30 ? "high" : t.known >= 2 && evidence >= 6 ? "medium" : "low";
  const sd = m.sd ?? 0.9;
  const half = Math.max(0.25, Math.min(1.5, sd * (confidence === "high" ? 0.5 : confidence === "medium" ? 0.8 : 1.2)));
  const clamp = (x: number) => Math.max(0.5, Math.min(5, x));
  const stars = Math.round(clamp(mean + t.score + extra) * 10) / 10;
  const why =
    confidence === "high" ? `${t.known} of its traits have plenty of your ratings behind them (${evidence}+ data points).`
    : confidence === "medium" ? `${t.known} trait${t.known === 1 ? "" : "s"} with some rating history (${evidence} data points); more ratings would narrow this.`
    : t.known ? `Only ${t.known} trait${t.known === 1 ? "" : "s"} with little rating history behind ${t.known === 1 ? "it" : "them"}.` : "None of its traits have a rating history with you yet.";
  return { stars, low: Math.round(clamp(stars - half) * 10) / 10, high: Math.round(clamp(stars + half) * 10) / 10, confidence, why };
}

const DIM_NAME: Record<Feature["dimension"], string> = { genre: "", theme: "", creator: "titles by ", franchise: "the ", period: "titles from the ", kind: "", character: "" };
function featureText(f: Feature) {
  if (f.dimension === "kind") return TYPE_LABEL[f.key as MediaType] ?? f.label;
  if (f.dimension === "franchise") return `the ${f.label} franchise`;
  return `${DIM_NAME[f.dimension]}${f.label}`;
}
function tasteReasons(m: TasteModel, t: ReturnType<typeof taste>): Evidence[] {
  const out: Evidence[] = [];
  for (const p of t.parts.filter((p) => p.w > 0.05).slice(0, 2)) {
    const eg = p.top.map((r) => `${r.title} ${r.rating}★`).join(", ");
    const ex = p.top[0];
    out.push({
      text: `You rate ${featureText(p.f)} ${stars(p.w / DIM_FACTOR[p.f.dimension])} vs your average${p.n ? ` (${p.n} rated${eg ? `, e.g. ${eg}` : ""}${p.n < 3 ? "; low confidence" : ""})` : " (your correction)"}`,
      ...(ex ? { href: mediaHref({ id: ex.id, type: ex.type as MediaType, title: ex.title }) } : {}),
    });
  }
  const neg = t.parts.find((p) => p.w < -0.3);
  if (neg) out.push({ text: `Heads-up: you tend to rate ${featureText(neg.f)} lower (${stars(neg.w / DIM_FACTOR[neg.f.dimension])}${neg.n ? `, ${neg.n} rated` : ""})` });
  return out;
}

function originReason(c: Candidate): Evidence | null {
  if (c.origin === "sample") return { text: "Sample catalogue entry (CATALOG_FIXTURES=1), not live data" };
  if (c.origin === "cached") return { text: c.key.startsWith("anilist:") ? "From the cached AniList catalogue" : "From cached TMDB suggestions" };
  return null;
}

function relatedLibrary(db: DB, lib: LibItem[]) {
  // Adaptations and other links between works in your library: related, never merged.
  // Read from a title: {other, relation: "source"} means `other` is its source material;
  // "prequel" means `other` comes before it (see INVERSE in franchises.ts).
  const rel = db.prepare(`SELECT from_media_id AS a, to_media_id AS b, relation FROM media_relation WHERE hidden = 0`).all() as { a: number; b: number; relation: string }[];
  const byId = new Map(lib.map((t) => [t.id, t]));
  const links = new Map<number, { other: LibItem; relation: string }[]>();
  for (const r of rel) {
    const A = byId.get(r.a);
    const B = byId.get(r.b);
    if (!A || !B) continue;
    links.set(r.a, [...(links.get(r.a) ?? []), { other: B, relation: r.relation }]);
    const inverse = INVERSE[r.relation as Relation] ?? "related";
    links.set(r.b, [...(links.get(r.b) ?? []), { other: A, relation: inverse }]);
  }
  return links;
}

function basisText(m: TasteModel, lib: LibItem[]) {
  const kinds = new Set(lib.filter((t) => t.rating != null).map((t) => t.type));
  return `${m.ratedCount} rating${m.ratedCount === 1 ? "" : "s"} across ${kinds.size} format${kinds.size === 1 ? "" : "s"}, ${m.experiencedCount} titles experienced`;
}

/**
 * Recommendations are expensive to build (the whole library and catalogue are scored), so a result is
 * kept until the database changes at all: SQLite's count of rows changed on this connection, plus
 * data_version for writes from any other connection. Any write (a rating, progress, feedback, a
 * catalogue refresh) therefore rebuilds it; nothing can be missed. Never older than 10 minutes either.
 */
const REC_TTL_MS = 10 * 60_000;
const recCaches = new WeakMap<DB, Map<string, { fp: string; at: number; result: RecResult }>>();
function recFingerprint(db: DB): string {
  const changes = (db.prepare(`SELECT total_changes() AS n`).get() as { n: number }).n;
  const version = db.pragma("data_version", { simple: true }) as number;
  return `${changes}:${version}`;
}
export function clearRecommendationCache(db: DB = getDb()) {
  recCaches.delete(db);
}

export function recommend(mode: RecMode, opts: RecOptions = {}, db: DB = getDb()): RecResult {
  const key = `${mode}|${JSON.stringify(opts)}|${process.env.CATALOG_FIXTURES ?? ""}`;
  let recCache = recCaches.get(db);
  if (!recCache) recCaches.set(db, (recCache = new Map()));
  const fp = recFingerprint(db);
  const hit = recCache.get(key);
  if (hit && hit.fp === fp && Date.now() - hit.at < REC_TTL_MS) return hit.result;
  const result = computeRecommend(mode, opts, db);
  if (recCache.size > 60) recCache.delete(recCache.keys().next().value!);
  recCache.set(key, { fp, at: Date.now(), result });
  return result;
}

function computeRecommend(mode: RecMode, opts: RecOptions = {}, db: DB = getDb()): RecResult {
  const limit = Math.max(1, Math.min(100, opts.limit ?? 20));
  const lib = loadLibrary(db);
  const m = buildModel(lib, loadAdjustments(db), loadPenalties(db));
  const fb = feedbackIndex(activeFeedback(db));
  const basis = basisText(m, lib);
  if (TASTE_MODES.has(mode) && m.ratedCount < MIN_RATINGS)
    return { mode, state: "insufficient", items: [], basis: `${basis}. Rate at least ${MIN_RATINGS} titles for ${MODE_LABEL[mode]}.` };

  const libC = libraryCandidates(db, lib);
  const needsCatalogue = !opts.among && ["for-you", "hidden-gems", "something-different", "favorites", "short", "long"].includes(mode);
  const cat = needsCatalogue ? catalogueCandidates(db) : { items: [], providers: [] as ProviderState[] };
  const inLib = inLibraryMatcher(lib, libC);
  const links = relatedLibrary(db, lib);
  const unfinished = new Set(lib.filter((t) => t.status !== "completed").map((t) => t.id));
  const progress = progressFor(lib.filter((t) => t.status === "watching" || t.status === "on_hold").map((t) => t.id), db);
  const libByTitle = new Map<string, LibItem[]>();
  for (const t of lib) libByTitle.set(t.title.toLowerCase(), [...(libByTitle.get(t.title.toLowerCase()) ?? []), t]);

  const aniLib = needsCatalogue ? anilistToLibrary(db, lib) : new Map<number, LibItem>();
  // Seasons of a show you keep as one title (all seasons inside it) are yours once you've watched into them.
  const youHave = needsCatalogue ? anilistYouHave(db) : new Set<number>();
  /** A catalogue continuation: what it follows in your library, if anything. */
  const follows = (c: Candidate) => {
    for (const r of c.relations ?? []) if (r.type === "PREQUEL" || r.type === "PARENT") {
      const t = aniLib.get(r.id);
      if (t) return { ...t, side: r.type === "PARENT" };
    }
    return null;
  };
  const storage = (c: Candidate) => (c.lib ? `media:${c.lib.uid}` : c.key);
  const typeOk = (c: Candidate) => !opts.types?.length || opts.types.includes(c.type);
  /** Not yet experienced, not hidden, not a sequel to something you haven't finished (order + spoilers). */
  const fresh = (c: Candidate) => {
    if (c.lib) {
      if (c.lib.experienced) return false;
      const prequelOpen = (links.get(c.lib.id) ?? []).some((l) => l.relation === "prequel" && unfinished.has(l.other.id) && l.other.type === c.type);
      if (prequelOpen) return false;
    } else {
      if (inLib(c)) return false;
      if (c.ids.anilist != null && youHave.has(c.ids.anilist)) return false;
      const f = follows(c);
      // A continuation of something you haven't finished waits (viewing order, and spoilers).
      if (f && f.status !== "completed") return false;
    }
    return true;
  };

  const pool: Candidate[] = opts.among?.length ? libC.filter((c) => opts.among!.includes(c.mediaId!)) : [...libC, ...cat.items];
  const visible = pool.filter((c) => typeOk(c) && !fb.isHidden(storage(c), mode) && (opts.among?.length ? true : !c.features.some((f) => featureWeight(m, f).stat?.adjusted === "hide")));

  const scored: Scored[] = [];
  const add = (c: Candidate, base: number, extra: Evidence[], more: Partial<Scored> = {}) => {
    const b = fb.boost(storage(c));
    const reasons: Evidence[] = [...extra, ...(more.reasons ?? [])];
    if (b) reasons.unshift(...b.reasons.map((text) => ({ text })));
    // Related works in another format (adaptations) are linked, never treated as duplicates.
    if (c.lib) for (const l of links.get(c.lib.id) ?? []) if (l.other.type !== c.type && l.other.rating != null && (l.relation === "adaptation" || l.relation === "source"))
      reasons.push({ text: `${l.relation === "source" ? "An adaptation of" : "The source material for"} ${l.other.title} (${TYPE_LABEL[l.other.type]}), which you rated ${l.other.rating}★`, href: mediaHref(l.other) });
    const fw = c.lib ? null : follows(c);
    if (fw) reasons.unshift({ text: `${fw.side ? "A side story of" : "Continues"} ${fw.title}, which you finished${fw.rating != null ? ` and rated ${fw.rating}★` : ""}`, href: mediaHref(fw) });
    if (!c.lib) for (const o of libByTitle.get(c.title.toLowerCase()) ?? []) if (o.type !== c.type)
      reasons.push({ text: `Shares its title with your ${TYPE_LABEL[o.type].toLowerCase()} ${o.title}${o.rating != null ? ` (${o.rating}★)` : ""}: a related work, not the same entry`, href: mediaHref(o) });
    // Every pick needs at least one reason grounded in your records; "where it came from" isn't one.
    if (!reasons.length) return;
    const o = originReason(c);
    if (o) reasons.push(o);
    // Continuing something you finished and liked: up to +0.5★ ((its rating − your average) / 2).
    const cont = fw?.rating != null ? Math.max(0, Math.min(0.5, (fw.rating - mean) / 2)) : 0;
    scored.push({ c, score: base + (b?.stars ?? 0) + cont, reasons, line: more.line, commitment: more.commitment ?? duration(c) });
  };

  const tasteOf = (c: Candidate) => taste(m, c);
  const mean = m.mean ?? 3.5;
  const quality = (c: Candidate) => (c.quality != null ? Math.max(-0.15, Math.min(0.15, (c.quality - 7) * 0.075)) : 0);

  switch (mode) {
    case "for-you": {
      for (const c of visible.filter(fresh)) {
        const t = tasteOf(c);
        if (t.known < 2) continue;
        add(c, mean + t.score + quality(c), tasteReasons(m, t));
      }
      break;
    }
    case "hidden-gems": {
      const pops = visible.filter((c) => c.popularity != null).map((c) => c.popularity!).sort((a, b) => a - b);
      const cut = pops.length ? pops[Math.floor(pops.length * 0.4)] : 0;
      for (const c of visible.filter(fresh)) {
        if (c.popularity == null || c.popularity > cut || c.quality == null || c.quality < 7) continue;
        const t = tasteOf(c);
        if (t.known < 2 || t.score <= 0) continue;
        add(c, mean + t.score, [...tasteReasons(m, t), { text: `Only ${c.popularity.toLocaleString("en-GB")} ${c.popularitySource} (fewest 40% here), yet ${c.qualitySource} ${c.quality.toFixed(1)}/10` }]);
      }
      break;
    }
    case "something-different": {
      for (const c of visible.filter(fresh)) {
        const t = tasteOf(c);
        // No feature you rate clearly low; most of its genres/themes you've rarely or never met.
        if (t.parts.some((p) => p.w < -0.2)) continue;
        const traits = c.features.filter((f) => f.dimension === "genre" || f.dimension === "theme");
        if (traits.length < 2) continue;
        const unfamiliar = traits.filter((f) => (m.stats.get(featureId(f))?.frequency ?? 0) <= 1);
        const share = unfamiliar.length / traits.length;
        if (share < 0.5) continue;
        const names = [...new Set(unfamiliar.map((f) => f.label))].slice(0, 3).join(", ");
        add(c, share + Math.max(0, t.score) * 0.3 + quality(c), [
          { text: `Outside your usual: you've experienced ${unfamiliar.length === traits.length ? "none" : "almost none"} with ${names}` },
          { text: t.parts.length ? "Nothing about it is something you rate low" : "None of its traits have a rating history with you yet" },
        ]);
      }
      break;
    }
    case "favorites": {
      const favCut = Math.max(4, Math.min(5, mean + 0.5));
      const favs = lib.filter((t) => t.rating != null && t.rating >= favCut).sort((a, b) => b.rating! - a.rating!);
      if (!favs.length) return { mode, state: "insufficient", items: [], basis: `${basis}. No titles rated ${favCut.toFixed(1)}★ or higher yet.` };
      const fset = favs.map((f) => ({ f, ids: new Map(f.features.filter((x) => x.dimension !== "kind" && x.dimension !== "period").map((x) => [featureId(x), x])) }));
      for (const c of visible.filter(fresh)) {
        let best: { fav: LibItem; shared: Feature[]; sim: number } | null = null;
        const cf = c.features.filter((x) => x.dimension !== "kind" && x.dimension !== "period");
        for (const { f, ids } of fset) {
          const shared = cf.filter((x) => ids.has(featureId(x)));
          const w = shared.reduce((a, x) => a + (x.dimension === "franchise" ? 3 : x.dimension === "creator" ? 2 : 1), 0);
          const sim = w / Math.sqrt(Math.max(1, cf.length) * Math.max(1, ids.size));
          if (shared.length >= 2 || shared.some((x) => x.dimension === "franchise" || x.dimension === "creator")) if (!best || sim > best.sim) best = { fav: f, shared, sim };
        }
        if (!best) continue;
        const t = tasteOf(c);
        add(c, best.sim + t.score * 0.2, [{ text: `Shares ${best.shared.slice(0, 3).map(featureText).join(", ")} with ${best.fav.title}, which you rated ${best.fav.rating}★`, href: mediaHref(best.fav) }]);
      }
      break;
    }
    case "finish-something": {
      for (const c of visible.filter((c) => c.lib && (c.lib.status === "watching" || c.lib.status === "on_hold"))) {
        const p = progress.get(c.lib!.id);
        const done = p?.frontier ?? 0;
        const total = p?.total ?? 0;
        const left = total ? total - done : null;
        const remaining = left != null && c.episodeMin ? left * c.episodeMin : null;
        const reasons: Evidence[] = [];
        let line: string | undefined;
        if (total) {
          const unit = c.type === "manga" || c.type === "comic" || c.type === "book" ? "parts" : "episodes";
          line = `${done} of ${total} ${unit} done`;
          reasons.push({ text: `You're ${done} of ${total} ${unit} in (${Math.round((done / total) * 100)}%)`, href: c.href });
        } else reasons.push({ text: `Marked as ${c.lib!.status === "on_hold" ? "on hold" : "in progress"}`, href: c.href });
        const t = tasteOf(c);
        if (t.known >= 2 && t.score > 0.1) reasons.push(...tasteReasons(m, t).slice(0, 1));
        const closeness = total ? done / total : 0.3;
        add(c, closeness * 2 + t.score * 0.5 - (c.lib!.status === "on_hold" ? 0.2 : 0), reasons, { line, commitment: duration(c, remaining) });
      }
      break;
    }
    case "backlog": {
      for (const c of visible.filter((c) => c.lib && !c.lib.experienced && fresh(c))) {
        const t = tasteOf(c);
        const since = c.lib!.createdAt.slice(0, 7);
        const reasons: Evidence[] = [{ text: `On your list since ${new Date(`${since}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" })}`, href: c.href }];
        if (t.known) reasons.push(...tasteReasons(m, t));
        add(c, mean + t.score, reasons);
      }
      break;
    }
    case "short":
    case "long": {
      const max = opts.maxMinutes ?? SHORT_MIN;
      for (const c of visible.filter(fresh)) {
        const d = duration(c);
        if (!d || d.minutes == null) continue;
        if (mode === "short" ? d.minutes > max : d.minutes < LONG_MIN) continue;
        const t = tasteOf(c);
        if (c.origin !== "library" && t.known < 2) continue;
        add(c, mean + t.score + quality(c), [{ text: `${d.label}${c.episodes ? `: ${c.episodes} episodes` : ""}` }, ...tasteReasons(m, t)], { commitment: d });
      }
      break;
    }
    case "together": {
      const spaces = db.prepare(`SELECT s.id, s.name, si.media_id, si.list FROM space s JOIN space_item si ON si.space_id = s.id WHERE s.archived = 0${opts.spaceId ? " AND s.id = ?" : ""}`).all(...(opts.spaceId ? [opts.spaceId] : [])) as { id: number; name: string; media_id: number; list: string }[];
      const people = db.prepare(`SELECT p.id, p.name, COUNT(*) AS n, AVG(r.rating) AS avg FROM media_person mp JOIN person p ON p.id = mp.person_id LEFT JOIN review r ON r.media_id = mp.media_id GROUP BY p.id HAVING n >= 2 ORDER BY n DESC`).all() as { id: number; name: string; n: number; avg: number | null }[];
      if (!spaces.length && !people.length) return { mode, state: "insufficient", items: [], basis: `${basis}. Add a shared space, or mark who you watched things with, to get picks for watching together.` };
      const bySpace = new Map<number, { name: string; list: string }[]>();
      for (const s of spaces) bySpace.set(s.media_id, [...(bySpace.get(s.media_id) ?? []), { name: s.name, list: s.list }]);
      // Features of what you've watched with others: what you enjoy together.
      const sharedLib = lib.filter((t) => t.people > 0 && t.rating != null);
      const sharedModel = buildModel(sharedLib, [], new Map());
      for (const c of visible.filter((c) => c.lib && fresh(c) && (c.type === "movie" || c.type === "tv" || c.type === "anime" || c.type === "game"))) {
        const sp = bySpace.get(c.lib!.id)?.filter((s) => s.list !== "done");
        const t = taste(sharedModel.ratedCount >= 3 ? sharedModel : m, c);
        if (!sp?.length && (sharedModel.ratedCount < 3 || t.known < 2 || t.score <= 0)) continue;
        const reasons: Evidence[] = [];
        if (sp?.length) reasons.push({ text: `On the ${sp[0].list === "active" ? "now watching" : "watchlist"} of “${sp[0].name}”${sp.length > 1 ? ` and ${sp.length - 1} more` : ""}` });
        if (sharedModel.ratedCount >= 3) {
          const top = t.parts.find((p) => p.w > 0.05);
          if (top) reasons.push({ text: `Titles you watched with others that share ${featureText(top.f)} you rated ${stars(top.w / DIM_FACTOR[top.f.dimension])} vs average (${top.n} rated)` });
        }
        if (people[0]) reasons.push({ text: `You've shared ${people[0].n} titles with ${people[0].name}${people[0].avg != null ? `, averaging ${people[0].avg.toFixed(1)}★` : ""}` });
        add(c, (sp?.length ? 1 : 0) + mean + t.score, reasons);
      }
      break;
    }
    case "services": {
      const access = db.prepare(`SELECT ma.media_id, s.name, ma.access, s.status FROM media_access ma JOIN service s ON s.id = ma.service_id WHERE s.status IN ('active','trial') AND (ma.until IS NULL OR ma.until >= date('now'))`).all() as { media_id: number; name: string; access: string; status: string }[];
      const owned = db.prepare(`SELECT media_id, access, platform FROM media_access WHERE service_id IS NULL AND access IN ('owned','free','library','borrowed','shared') AND (until IS NULL OR until >= date('now'))`).all() as { media_id: number; access: string; platform: string | null }[];
      if (!access.length && !owned.length) {
        const n = (db.prepare(`SELECT COUNT(*) n FROM service WHERE status IN ('active','trial')`).get() as { n: number }).n;
        return { mode, state: "empty", items: [], basis: n ? `${n} active service${n === 1 ? "" : "s"}, but no titles are recorded as available on them yet.` : "No active services recorded. Add your subscriptions under Services, and where titles are available." };
      }
      const by = new Map<number, string[]>();
      for (const a of access) by.set(a.media_id, [...(by.get(a.media_id) ?? []), `${a.name}${a.status === "trial" ? " (trial)" : ""}`]);
      for (const o of owned) by.set(o.media_id, [...(by.get(o.media_id) ?? []), `${o.access === "owned" ? "you own it" : o.access}${o.platform ? ` on ${o.platform}` : ""}`]);
      for (const c of visible.filter((c) => c.lib && by.has(c.lib.id) && (!c.lib.experienced || c.lib.status === "watching"))) {
        const t = tasteOf(c);
        add(c, mean + t.score + (c.lib!.status === "watching" ? 0.3 : 0), [{ text: `Available: ${[...new Set(by.get(c.lib!.id))].join(", ")}` }, ...tasteReasons(m, t)]);
      }
      break;
    }
  }

  if (opts.among?.length && !scored.length) for (const c of visible) {
    const t = tasteOf(c);
    add(c, mean + t.score, tasteReasons(m, t).length ? tasteReasons(m, t) : [{ text: "No rating history that bears on this one" }]);
  }

  // Sprint 05: each pick carries a labelled forecast when there's taste history behind it.
  const forecastFor = (c: Candidate): { forecast?: Forecast } => {
    if (m.ratedCount < MIN_RATINGS) return {};
    const t = tasteOf(c);
    if (!t.known) return {};
    const fw = c.lib ? null : follows(c);
    return { forecast: forecastFrom(m, t, fw?.rating != null ? Math.max(0, Math.min(0.5, (fw.rating - mean) / 2)) : 0) };
  };
  const items: Rec[] = scored
    .filter((s) => opts.maxMinutes == null || mode === "short" || s.commitment?.minutes == null || s.commitment.minutes <= opts.maxMinutes)
    .sort((a, b) => b.score - a.score || a.c.title.localeCompare(b.c.title))
    .slice(0, limit)
    .map((s) => ({
      key: s.c.key, ...(s.c.mediaId ? { mediaId: s.c.mediaId } : {}), type: s.c.type, title: s.c.title, year: s.c.year, posterUrl: s.c.posterUrl, href: s.c.href,
      origin: s.c.origin, ...(s.line ? { line: s.line } : {}), score: Math.round(s.score * 100) / 100, reasons: s.reasons.slice(0, 5), ...(s.commitment ? { commitment: s.commitment } : {}),
      ...forecastFor(s.c),
    }));
  return {
    mode,
    state: items.length ? "ok" : "empty",
    items,
    basis: items.length ? basis : `${basis}. Nothing fits ${MODE_LABEL[mode]} right now.`,
    ...(cat.providers.length ? { providers: cat.providers } : {}),
  };
}

/** The features a "less like this" on this suggestion should push down (genres, themes, creators). */
export function featuresOf(key: string, db: DB = getDb()): string[] {
  const lib = loadLibrary(db);
  const m = /^media:(\d+)$/.exec(key);
  let feats: Feature[] = [];
  if (m) feats = lib.find((t) => t.id === Number(m[1]))?.features ?? [];
  else feats = catalogueCandidates(db).items.find((c) => c.key === key)?.features ?? [];
  return feats.filter((f) => f.dimension === "genre" || f.dimension === "theme" || f.dimension === "creator").map(featureId).slice(0, 12);
}

/** Saved-for-later suggestions, newest first, with what they point at. */
export function savedForLater(db: DB = getDb()) {
  const rows = feedbackIndex(activeFeedback(db)).saved;
  const uids = new Map((db.prepare(`SELECT id, uid, type, title FROM media`).all() as { id: number; uid: string; type: MediaType; title: string }[]).map((r) => [`media:${r.uid}`, r]));
  return rows.reverse().map((f) => {
    const t = uids.get(f.subjectKey);
    return { id: f.id, key: t ? `media:${t.id}` : f.subjectKey, title: t?.title ?? f.title, href: t ? mediaHref(t) : undefined, at: f.createdAt, inLibrary: Boolean(t) };
  });
}
