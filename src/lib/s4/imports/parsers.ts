import crypto from "node:crypto";
import { parseCsv } from "../../domain/csv";
import { parseLetterboxdCsv } from "../../domain/letterboxd";
import type { WatchStatus } from "../../domain/types";
import type { ImportFields, ImportItem, ImportSource } from "./types";

/** Nearest half star on the 0.5–5 scale; null when unrated or out of range. */
export function toStars(value: number | null | undefined, outOf: number): number | null {
  if (value == null || !Number.isFinite(value) || value <= 0 || outOf <= 0) return null;
  const s = Math.round((value / outOf) * 5 * 2) / 2;
  return Math.min(5, Math.max(0.5, s));
}
const hash = (o: unknown) => crypto.createHash("sha256").update(JSON.stringify(o)).digest("hex").slice(0, 32);
function item(x: Omit<ImportItem, "contentHash">): ImportItem {
  return { ...x, contentHash: hash({ t: x.title, y: x.year, f: x.fields }) };
}
const isoDay = (y?: number | null, m?: number | null, d?: number | null) =>
  y && m && d ? `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
const validDay = (s: string | null | undefined) => {
  if (!s) return null;
  const t = s.trim().replace(/\//g, "-");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || t.startsWith("0000") || t.includes("-00")) return null;
  return t;
};
const num = (s: unknown) => {
  const n = Number(String(s ?? "").replace(/[^0-9.\-]/g, ""));
  return String(s ?? "").trim() !== "" && Number.isFinite(n) ? n : null;
};

// ---- CSV helper -------------------------------------------------------------------------------
function table(text: string, required: string[], label: string) {
  const rows = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ""));
  if (rows.length < 1) throw new Error(`This file is empty.`);
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const missing = required.filter((r) => !r.split("|").some((alt) => header.includes(alt)));
  if (missing.length) throw new Error(`This doesn't look like a ${label} export (missing column: ${missing.map((m) => m.split("|")[0]).join(", ")}).`);
  const col = (...names: string[]) => {
    for (const n of names) {
      const i = header.indexOf(n);
      if (i >= 0) return i;
    }
    return -1;
  };
  return { rows: rows.slice(1), col, get: (r: string[], i: number) => (i >= 0 ? (r[i] ?? "").trim() : "") };
}

// ---- Steam (Web API IPlayerService/GetOwnedGames response) -------------------------------------
export function parseSteam(text: string): ImportItem[] {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error("Steam: expected the JSON returned by GetOwnedGames.");
  }
  const games = ((j as { response?: { games?: unknown[] } })?.response?.games ?? (j as { games?: unknown[] })?.games) as unknown[] | undefined;
  if (!Array.isArray(games)) throw new Error("Steam: no games list found (expected response.games).");
  return games.flatMap((g) => {
    const o = g as { appid?: number; name?: string; playtime_forever?: number; rtime_last_played?: number };
    if (!Number.isInteger(o.appid) || !o.name) return [];
    const last = o.rtime_last_played && o.rtime_last_played > 0 ? new Date(o.rtime_last_played * 1000).toISOString().slice(0, 10) : null;
    return [item({ externalId: String(o.appid), kind: "game", title: String(o.name).slice(0, 300), year: null, ids: { steam: o.appid }, fields: { playtimeMin: Number.isFinite(o.playtime_forever) ? Number(o.playtime_forever) : null, platform: "PC (Steam)", lastPlayed: last } })];
  });
}

// ---- PlayStation / Xbox (a CSV you export or write yourself) -----------------------------------
function parseConsoleCsv(text: string, platform: string, label: string): ImportItem[] {
  const t = table(text, ["title|name|game"], label);
  const iT = t.col("title", "name", "game"), iP = t.col("platform", "console"), iE = t.col("trophies earned", "achievements earned", "earned"),
    iTot = t.col("trophies total", "achievements total", "total"), iH = t.col("hours played", "playtime hours", "hours"), iL = t.col("last played", "last played date"),
    iId = t.col("id", "title id", "product id"), iC = t.col("completed", "status");
  return t.rows.flatMap((r) => {
    const title = t.get(r, iT);
    if (!title) return [];
    const hours = num(t.get(r, iH));
    const done = num(t.get(r, iE));
    const st = t.get(r, iC).toLowerCase();
    const status: WatchStatus | null = /^(yes|true|completed|finished|platinum)$/.test(st) ? "completed" : /playing|in progress/.test(st) ? "watching" : null;
    const fields: ImportFields = { platform: t.get(r, iP) || platform, playtimeMin: hours != null ? Math.round(hours * 60) : null, achievements: done != null ? { done, total: num(t.get(r, iTot)) } : null, lastPlayed: validDay(t.get(r, iL)), status };
    return [item({ externalId: t.get(r, iId) || `${title.toLowerCase()}|${fields.platform}`, kind: "game", title: title.slice(0, 300), year: null, ids: {}, fields })];
  });
}
export const parsePlayStation = (text: string) => parseConsoleCsv(text, "PlayStation", "PlayStation");
export const parseXbox = (text: string) => parseConsoleCsv(text, "Xbox", "Xbox");

// ---- AniList (MediaListCollection JSON) --------------------------------------------------------
const ANILIST_STATUS: Record<string, WatchStatus> = { CURRENT: "watching", REPEATING: "watching", COMPLETED: "completed", DROPPED: "dropped", PLANNING: "plan", PAUSED: "on_hold" };
export function parseAniList(text: string): ImportItem[] {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error("AniList: expected JSON (a MediaListCollection query result).");
  }
  const root = j as { data?: { MediaListCollection?: unknown; anime?: unknown; manga?: unknown }; lists?: unknown; scoreFormat?: string };
  const cols = [root.data?.MediaListCollection, root.data?.anime, root.data?.manga, root].filter(Boolean) as { lists?: unknown[] }[];
  const entries = cols.flatMap((c) => (Array.isArray(c.lists) ? c.lists : [])).flatMap((l) => ((l as { entries?: unknown[] }).entries ?? []) as Record<string, unknown>[]);
  if (!entries.length && !cols.some((c) => Array.isArray(c.lists))) throw new Error("AniList: no lists found (expected data.MediaListCollection.lists).");
  const scores = entries.map((e) => Number(e.score) || 0);
  const outOf = root.scoreFormat === "POINT_100" || Math.max(0, ...scores) > 10 ? 100 : root.scoreFormat === "POINT_5" ? 5 : root.scoreFormat === "POINT_3" ? 3 : 10;
  const seen = new Set<string>();
  return entries.flatMap((e) => {
    const m = e.media as { id?: number; idMal?: number | null; type?: string; format?: string; title?: { english?: string; romaji?: string; native?: string }; startDate?: { year?: number } } | undefined;
    if (!m?.id) return [];
    const key = `${m.type}:${m.id}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const manga = m.type === "MANGA";
    const title = (m.title?.english || m.title?.romaji || m.title?.native || "").slice(0, 300);
    if (!title) return [];
    const c = e.completedAt as { year?: number; month?: number; day?: number } | undefined;
    const score = Number(e.score) || 0;
    const progress = Number(e.progress) || 0;
    return [item({
      externalId: key, kind: manga ? "manga" : "anime", title, year: m.startDate?.year ?? null,
      ids: { anilist: m.id, ...(m.idMal ? { mal: m.idMal } : {}) },
      fields: { rating: toStars(score, outOf), ratingRaw: score ? `${score}/${outOf}` : null, status: ANILIST_STATUS[String(e.status)] ?? null, watchedOn: isoDay(c?.year, c?.month, c?.day), review: typeof e.notes === "string" && e.notes.trim() ? e.notes.trim().slice(0, 20000) : null, progress: progress ? { value: progress, unit: manga ? "chapter" : "episode" } : null },
    })];
  });
}

// ---- MyAnimeList (official XML export) ---------------------------------------------------------
const MAL_STATUS: Record<string, WatchStatus> = { watching: "watching", reading: "watching", completed: "completed", "on-hold": "on_hold", dropped: "dropped", "plan to watch": "plan", "plan to read": "plan" };
const xmlText = (block: string, tag: string) => {
  const m = new RegExp(`<${tag}>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))\\s*</${tag}>`).exec(block);
  if (!m) return "";
  return (m[1] ?? m[2] ?? "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
};
export function parseMal(text: string): ImportItem[] {
  if (!/<myanimelist>/i.test(text)) throw new Error("MyAnimeList: expected the XML export (<myanimelist>).");
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error("MyAnimeList: document type declarations are not accepted.");
  const out: ImportItem[] = [];
  for (const [, tag, block] of text.matchAll(/<(anime|manga)>([\s\S]*?)<\/\1>/g)) {
    const manga = tag === "manga";
    const id = Number(xmlText(block, manga ? "manga_mangadb_id" : "series_animedb_id"));
    const title = xmlText(block, manga ? "manga_title" : "series_title");
    if (!id || !title) continue;
    const score = Number(xmlText(block, "my_score")) || 0;
    const prog = Number(xmlText(block, manga ? "my_read_chapters" : "my_watched_episodes")) || 0;
    const comments = xmlText(block, "my_comments");
    out.push(item({
      externalId: `${tag}:${id}`, kind: manga ? "manga" : "anime", title: title.slice(0, 300), year: null, ids: { mal: id },
      fields: { rating: toStars(score, 10), ratingRaw: score ? `${score}/10` : null, status: MAL_STATUS[xmlText(block, "my_status").toLowerCase()] ?? null, watchedOn: validDay(xmlText(block, "my_finish_date")), review: comments || null, progress: prog ? { value: prog, unit: manga ? "chapter" : "episode" } : null },
    }));
  }
  return out;
}

// ---- Letterboxd (reuses the existing CSV parser; read-only use) ---------------------------------
export function parseLetterboxd(text: string): ImportItem[] {
  return parseLetterboxdCsv(text).map((e) =>
    item({ externalId: e.externalId, kind: "movie", title: e.filmTitle, year: e.filmYear, ids: {}, fields: { rating: e.rating, ratingRaw: e.rating != null ? `${e.rating}★` : null, watchedOn: e.watchedDate, review: e.reviewText || null, status: e.watchedDate || e.kind !== "rating" ? "completed" : null } }),
  );
}

// ---- Goodreads (CSV export) --------------------------------------------------------------------
const cleanIsbn = (s: string) => s.replace(/[="\s-]/g, "") || undefined;
export function parseGoodreads(text: string): ImportItem[] {
  const t = table(text, ["title", "book id"], "Goodreads");
  const iId = t.col("book id"), iT = t.col("title"), iA = t.col("author"), iI = t.col("isbn13"), iI10 = t.col("isbn"), iR = t.col("my rating"), iY = t.col("original publication year", "year published"),
    iD = t.col("date read"), iS = t.col("exclusive shelf"), iRev = t.col("my review");
  const SHELF: Record<string, WatchStatus> = { read: "completed", "currently-reading": "watching", "to-read": "plan" };
  return t.rows.flatMap((r) => {
    const title = t.get(r, iT);
    if (!title) return [];
    const rating = num(t.get(r, iR));
    return [item({
      externalId: t.get(r, iId) || title, kind: "book", title: title.slice(0, 300), year: num(t.get(r, iY)), ids: { isbn: cleanIsbn(t.get(r, iI)) ?? cleanIsbn(t.get(r, iI10)) },
      fields: { rating: toStars(rating, 5), ratingRaw: rating ? `${rating}/5` : null, status: SHELF[t.get(r, iS)] ?? null, watchedOn: validDay(t.get(r, iD)), review: t.get(r, iRev) || null, creator: t.get(r, iA) || null },
    })];
  });
}

// ---- The StoryGraph (CSV export) ---------------------------------------------------------------
export function parseStoryGraph(text: string): ImportItem[] {
  const t = table(text, ["title", "read status"], "StoryGraph");
  const iT = t.col("title"), iA = t.col("authors"), iI = t.col("isbn/uid", "isbn"), iS = t.col("read status"), iD = t.col("last date read"), iR = t.col("star rating"), iRev = t.col("review"), iF = t.col("format");
  const STATUS: Record<string, WatchStatus> = { read: "completed", "currently-reading": "watching", "to-read": "plan", "did-not-finish": "dropped", paused: "on_hold" };
  return t.rows.flatMap((r) => {
    const title = t.get(r, iT);
    if (!title) return [];
    const rating = num(t.get(r, iR));
    const isbn = t.get(r, iI);
    return [item({
      externalId: isbn || `${title.toLowerCase()}|${t.get(r, iA).toLowerCase()}`, kind: "book", title: title.slice(0, 300), year: null, ids: /^\d{10,13}$/.test(isbn) ? { isbn } : {},
      fields: { rating: toStars(rating, 5), ratingRaw: rating ? `${rating}/5` : null, status: STATUS[t.get(r, iS)] ?? null, watchedOn: validDay(t.get(r, iD)), review: t.get(r, iRev) || null, creator: t.get(r, iA) || null, platform: t.get(r, iF) || null },
    })];
  });
}

export const PARSERS: Record<ImportSource, (text: string) => ImportItem[]> = {
  steam: parseSteam, playstation: parsePlayStation, xbox: parseXbox, anilist: parseAniList, mal: parseMal, letterboxd: parseLetterboxd, goodreads: parseGoodreads, storygraph: parseStoryGraph,
};

export const SOURCE_INFO: Record<ImportSource, { label: string; file: string; how: string; kinds: string }> = {
  steam: { label: "Steam", file: "GetOwnedGames JSON", how: "Steam Web API IPlayerService/GetOwnedGames (include_appinfo=1). Live only when STEAM_API_KEY and STEAM_ID are configured; otherwise upload the JSON response.", kinds: "Games, platform playtime (reference only)" },
  playstation: { label: "PlayStation", file: "CSV", how: "A CSV you export or write (columns: Title, Platform, Trophies Earned, Trophies Total, Hours Played, Last Played). Sony offers no public library API, so this is a file import.", kinds: "Games" },
  xbox: { label: "Xbox", file: "CSV", how: "A CSV you export or write (columns: Title, Platform, Achievements Earned, Achievements Total, Hours Played, Last Played). File import only.", kinds: "Games" },
  anilist: { label: "AniList", file: "MediaListCollection JSON", how: "The JSON result of AniList's public GraphQL MediaListCollection query for your user (anime and/or manga).", kinds: "Anime, manga" },
  mal: { label: "MyAnimeList", file: "XML export", how: "MyAnimeList's official list export (Profile → Export), unzipped .xml.", kinds: "Anime, manga" },
  letterboxd: { label: "Letterboxd", file: "CSV export", how: "diary.csv, ratings.csv, reviews.csv or watched.csv from Letterboxd's data export.", kinds: "Films" },
  goodreads: { label: "Goodreads", file: "CSV export", how: "Goodreads' library export (My Books → Import and export → Export library).", kinds: "Books" },
  storygraph: { label: "The StoryGraph", file: "CSV export", how: "The StoryGraph's export (Manage account → Export StoryGraph library).", kinds: "Books" },
};
