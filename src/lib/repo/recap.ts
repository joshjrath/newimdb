import { getDb } from "../db";
import { allEpisodes, episodeCode, isUnaired, segmentCode } from "../domain/progress";
import type { EpisodeView, SegmentView } from "../domain/types";
import { getMediaDetail } from "./media";
import { cacheGet, cacheSet } from "./calendar";
import { fetchJson } from "../providers/http";

/**
 * "Catch me up": a recap of a show up to where you stopped, built so it can't spoil what's next.
 *
 * The line is the first episode after the last one you watched. Everything here sits before it:
 *  - Story so far: the summaries of episodes you marked watched (TV episode synopses), nothing later.
 *  - Recap videos: YouTube results uploaded BEFORE that next episode first aired. A video made before
 *    an episode existed can't contain it. Titles that name a later season are dropped as well.
 * When we don't know when the next episode aired, we don't search: an unfiltered search could spoil.
 */

export interface RecapEpisode {
  code: string;
  title: string | null;
  overview: string | null;
  rating: number | null;
  favorite: boolean;
  watchedAt: string | null;
}
export interface RecapSegment {
  label: string;
  code: string;
  /** Watched every episode of it. */
  complete: boolean;
  episodes: RecapEpisode[];
}
export interface RecapVideo {
  id: string;
  title: string;
  channel: string;
  publishedAt: string;
  thumb: string | null;
  /** Which part of the show the search was for, e.g. "Season 2". */
  covers: string;
}
export interface Recap {
  title: string;
  lastWatched: { code: string; title: string | null; watchedAt: string | null } | null;
  /** Where you'll pick up; null when you've seen everything we know of. */
  next: { code: string; title: string | null; airDate: string | null; aired: boolean } | null;
  story: RecapSegment[];
  /** Watched episodes that have a summary. */
  withSummary: number;
  videos: RecapVideo[];
  videoStatus: "ok" | "none" | "no-key" | "no-date" | "error" | "nothing-watched";
  /** Uploads before this date only (YYYY-MM-DD). */
  cutoff: string | null;
}

const DAY = 86_400_000;

function seasonNo(s: SegmentView): number | null {
  if (s.seasonNumber != null) return s.seasonNumber;
  const m = s.label.match(/season\s*(\d+)/i);
  return m ? Number(m[1]) : null;
}

/** The pieces of the show you've seen, in watch order, cut at the last episode you watched. */
export function recapLine(segments: SegmentView[]) {
  const flat = allEpisodes(segments);
  let lastIdx = -1;
  flat.forEach((e, i) => {
    if (e.state === "watched") lastIdx = i;
  });
  const last = lastIdx >= 0 ? flat[lastIdx] : null;
  // the very next episode, aired or not: its air date is the spoiler line
  const next = flat.slice(lastIdx + 1).find((e) => e.state !== "watched") ?? null;
  const segOf = (e: EpisodeView) => segments.find((s) => s.id === e.segmentId)!;
  const story: RecapSegment[] = [];
  for (const s of segments) {
    const before = s.episodes.filter((e) => flat.indexOf(e) <= lastIdx);
    const seen = before.filter((e) => e.state === "watched");
    if (!seen.length) continue;
    story.push({
      label: s.label,
      code: segmentCode(s),
      complete: s.episodes.every((e) => flat.indexOf(e) <= lastIdx && e.state !== "unwatched"),
      episodes: seen.map((e) => ({ code: episodeCode(s, e), title: e.title, overview: e.overview, rating: e.rating, favorite: Boolean(e.favorite), watchedAt: e.watchedAt })),
    });
  }
  return { last, lastSeg: last ? segOf(last) : null, next, nextSeg: next ? segOf(next) : null, story };
}

/** What to search for: each season you've finished (latest first), then the part-season you're in. */
export function recapQueries(title: string, segments: SegmentView[], line: ReturnType<typeof recapLine>): { q: string; covers: string }[] {
  const out: { q: string; covers: string }[] = [];
  const done = line.story.filter((s) => s.complete);
  const nums = done.map((s) => segments.find((x) => x.label === s.label)).filter(Boolean).map((s) => seasonNo(s!)).filter((n): n is number => n != null);
  const maxDone = nums.length ? Math.max(...nums) : null;
  // stopped partway through a season: the episodes you saw of it come first
  if (line.lastSeg && line.next && line.nextSeg?.id === line.lastSeg.id) {
    const n = seasonNo(line.lastSeg);
    if (n != null) out.push({ q: `${title} season ${n} episode ${line.last!.number} recap`, covers: `${line.lastSeg.label} up to episode ${line.last!.number}` });
  }
  if (maxDone != null) {
    out.push({ q: `${title} season ${maxDone} recap`, covers: `Season ${maxDone}` });
    if (maxDone > 1) out.push({ q: `${title} seasons 1-${maxDone} recap`, covers: `Seasons 1–${maxDone}` });
  } else if (!out.length) {
    out.push({ q: `${title} recap`, covers: "The story so far" });
  }
  return out;
}

/** Titles that talk about a season after the one you're on are dropped, whatever their date. */
export function namesLaterSeason(videoTitle: string, upTo: number | null): boolean {
  if (upTo == null) return false;
  const t = videoTitle.toLowerCase();
  const nums: number[] = [];
  for (const m of t.matchAll(/(?:seasons?|series)\s*(\d{1,2})(?:\s*(?:-|–|to|&|and)\s*(\d{1,2}))?/g)) nums.push(Number(m[1]), Number(m[2] ?? 0));
  for (const m of t.matchAll(/\bs(\d{1,2})(?:\s*e\d+|\b)/g)) nums.push(Number(m[1]));
  const ORD = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"];
  ORD.forEach((w, i) => {
    if (new RegExp(`\\b${w} season\\b`).test(t)) nums.push(i + 1);
  });
  for (const m of t.matchAll(/(\d{1,2})(?:st|nd|rd|th) season/g)) nums.push(Number(m[1]));
  return nums.some((n) => n > upTo);
}

type YtSearch = { items?: { id?: { videoId?: string }; snippet?: { title?: string; channelTitle?: string; publishedAt?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } } } }[] };

const decode = (s: string) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

export function youtubeConfigured(): boolean {
  return Boolean(process.env.YOUTUBE_API_KEY);
}

async function searchYoutube(q: string, before: string): Promise<YtSearch> {
  const url = new URL("https://www.googleapis.com/youtube/v3/search");
  url.searchParams.set("part", "snippet");
  url.searchParams.set("type", "video");
  url.searchParams.set("maxResults", "8");
  url.searchParams.set("q", q);
  url.searchParams.set("publishedBefore", `${before}T00:00:00Z`);
  url.searchParams.set("relevanceLanguage", "en");
  url.searchParams.set("safeSearch", "none");
  url.searchParams.set("key", process.env.YOUTUBE_API_KEY!);
  return fetchJson<YtSearch>("YouTube", url.toString());
}

export async function getRecap(mediaId: number, opts: { search?: typeof searchYoutube; today?: string } = {}): Promise<Recap | null> {
  const db = getDb();
  const m = getMediaDetail(mediaId, db);
  if (!m || (m.type !== "tv" && m.type !== "anime")) return null;
  const line = recapLine(m.segments);
  const story = line.story;
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const base: Recap = {
    title: m.title,
    lastWatched: line.last && line.lastSeg ? { code: episodeCode(line.lastSeg, line.last), title: line.last.title, watchedAt: line.last.watchedAt } : null,
    next: line.next && line.nextSeg ? { code: episodeCode(line.nextSeg, line.next), title: line.next.title, airDate: line.next.airDate, aired: !isUnaired(line.next, today) } : null,
    story,
    withSummary: story.reduce((a, s) => a + s.episodes.filter((e) => e.overview).length, 0),
    videos: [],
    videoStatus: "none",
    cutoff: null,
  };
  if (!line.last) return { ...base, videoStatus: "nothing-watched" };
  if (!youtubeConfigured() && !opts.search) return { ...base, videoStatus: "no-key" };

  // The cutoff: the day the next episode first aired. Caught up with nothing announced: today
  // (nothing later exists to spoil). Next episode with no known date: don't risk it.
  // Not out yet (TBA, a future date): nothing made so far can show it, so today is the line.
  let cutoff: string | null;
  if (!line.next || isUnaired(line.next, today)) cutoff = today;
  else if (/^\d{4}-\d{2}-\d{2}$/.test(line.next.airDate ?? "")) cutoff = line.next.airDate!;
  else cutoff = null;
  if (!cutoff) return { ...base, videoStatus: "no-date" };

  const upTo = line.lastSeg ? seasonNo(line.lastSeg) : null;
  const queries = recapQueries(m.title, m.segments, line);
  const key = `recap:${mediaId}:${cutoff}:${queries.map((q) => q.q).join("|")}`;
  const hit = cacheGet<RecapVideo[]>(key, 7 * DAY, db);
  if (hit) return { ...base, videos: hit, videoStatus: hit.length ? "ok" : "none", cutoff };

  const search = opts.search ?? searchYoutube;
  const seen = new Set<string>();
  const videos: RecapVideo[] = [];
  try {
    for (const { q, covers } of queries) {
      const r = await search(q, cutoff);
      for (const it of r.items ?? []) {
        const id = it.id?.videoId;
        const sn = it.snippet;
        if (!id || !sn?.title || seen.has(id)) continue;
        const title = decode(sn.title);
        // belt and braces: the API's date filter, checked again, and no later-season titles
        if (sn.publishedAt && sn.publishedAt.slice(0, 10) >= cutoff) continue;
        if (namesLaterSeason(title, upTo)) continue;
        seen.add(id);
        videos.push({ id, title, channel: decode(sn.channelTitle ?? ""), publishedAt: (sn.publishedAt ?? "").slice(0, 10), thumb: sn.thumbnails?.medium?.url ?? sn.thumbnails?.default?.url ?? null, covers });
      }
    }
  } catch {
    return { ...base, videoStatus: "error", cutoff };
  }
  // a few per search, best first, so each part of the show gets a pick
  const picked: RecapVideo[] = [];
  for (const { covers } of queries) picked.push(...videos.filter((v) => v.covers === covers).slice(0, 3));
  cacheSet(key, picked, db);
  return { ...base, videos: picked, videoStatus: picked.length ? "ok" : "none", cutoff };
}
