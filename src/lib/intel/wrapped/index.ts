import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { ledger, timeZoneOf, type LedgerEntry } from "../../analytics/ledger";
import { byMonth, summarize, type Facts } from "../../analytics/facts";
import { addDays, todayIn, type DayRange } from "../../analytics/time";
import { roleRowsFor, rolesRevealed } from "../../spoiler/guard";
import type { DataState, Evidence, WrappedPeriod } from "../contracts";

/**
 * Wrapped: a retrospective for a year, a month or your whole history, built only from the shared
 * activity ledger (src/lib/analytics) and your own ratings. Rules:
 *  - nothing is invented: every figure is a count of real records, and every highlight links back;
 *  - counts keep their units (films, episodes, chapters, issues, games, books are never summed);
 *  - recorded time (sessions you timed or logged) and estimated screen time are kept apart;
 *  - undated records belong to "lifetime" only, and the count of them is shown;
 *  - spoilers: character highlights respect the Spoiler Shield.
 */

export interface WrappedTitle {
  mediaId: number;
  type: MediaType;
  title: string;
  href: string;
  posterUrl: string | null;
  /** Your rating for the title (as stored), if any. */
  rating: number | null;
  /** Records in the period for it (episodes, chapters, watches, sessions…). */
  entries: number;
  evidence: Evidence[];
}

export interface WrappedData {
  period: WrappedPeriod;
  label: string;
  range: DayRange | null;
  state: DataState;
  facts: Facts;
  /** Recorded vs estimated minutes, per kind, never added together. */
  time: { recordedMin: number; estimatedMin: number; byType: { type: MediaType; recordedMin: number; estimatedMin: number }[] };
  topRated: WrappedTitle[];
  mostTime: WrappedTitle[];
  characters: { id: number; name: string; imageUrl: string | null; rating: number | null; favorite: boolean; from: string; href: string }[];
  genres: { name: string; titles: number; averageRating: number | null }[];
  /** Year/lifetime: months; month: days. */
  busiest: { key: string; label: string; entries: number; estimatedMin: number; recordedMin: number }[];
  series: { key: string; label: string; entries: number }[];
  streak: { longest: number; from: string | null; to: string | null };
  cinema: { mediaId: number; title: string; href: string; day: string; rewatch: boolean }[];
  shared: { spaceId: number; name: string; marks: number }[];
  newFranchises: { id: number; name: string; firstDay: string; href: string }[];
  milestones: { title: string; mediaTitle: string; href: string; day: string; kind: string }[];
  finishes: { mediaId: number; title: string; href: string; day: string; outcome: string; type: MediaType }[];
  firsts: { first: { title: string; href: string; day: string } | null; last: { title: string; href: string; day: string } | null };
  taste: { state: DataState; compared: string | null; rising: { name: string; from: number; to: number }[]; falling: { name: string; from: number; to: number }[]; note: string };
  /** Navigation: which periods have any dated activity. */
  years: number[];
  monthsWithActivity: string[];
}

const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad = (n: number) => String(n).padStart(2, "0");

export function periodRange(p: WrappedPeriod): { range: DayRange | null; label: string } {
  if (p.kind === "year") return { range: { from: `${p.year}-01-01`, to: `${p.year}-12-31` }, label: String(p.year) };
  if (p.kind === "month") return { range: { from: `${p.year}-${pad(p.month)}-01`, to: `${p.year}-${pad(p.month)}-${pad(lastDay(p.year, p.month))}` }, label: `${MONTH[p.month - 1]} ${p.year}` };
  return { range: null, label: "All time" };
}

/** The same-length period just before (for taste change). Lifetime compares its first and last active years. */
function previous(p: WrappedPeriod): WrappedPeriod | null {
  if (p.kind === "year") return { kind: "year", year: p.year - 1 };
  if (p.kind === "month") return p.month === 1 ? { kind: "month", year: p.year - 1, month: 12 } : { kind: "month", year: p.year, month: p.month - 1 };
  return null;
}

const inside = (e: LedgerEntry, r: DayRange | null) => (r ? e.day != null && e.day >= r.from && e.day <= r.to : true);

interface MediaRow { id: number; type: MediaType; title: string; poster_url: string | null; rating: number | null; genres: string | null }

export function wrapped(period: WrappedPeriod, db: DB = getDb()): WrappedData {
  const tz = timeZoneOf(db);
  const all = ledger(db, tz);
  const { range, label } = periodRange(period);
  const entries = all.filter((e) => inside(e, range));
  const dated = entries.filter((e) => e.day);
  const facts = summarize(all, range);

  const years = [...new Set(all.filter((e) => e.day).map((e) => Number(e.day!.slice(0, 4))))].sort((a, b) => b - a);
  const monthsWithActivity = [...new Set(all.filter((e) => e.day).map((e) => e.day!.slice(0, 7)))].sort().reverse();

  const ids = [...new Set(entries.map((e) => e.mediaId))];
  const media = new Map<number, MediaRow>();
  if (ids.length)
    for (const r of db
      .prepare(`SELECT m.id, m.type, m.title, m.poster_url, r.rating, m.genres FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(ids)) as MediaRow[])
      media.set(r.id, r);
  const card = (id: number, extra: Partial<WrappedTitle> = {}): WrappedTitle => {
    const m = media.get(id)!;
    return { mediaId: id, type: m.type, title: m.title, href: mediaHref(m), posterUrl: m.poster_url, rating: m.rating, entries: 0, evidence: [], ...extra };
  };

  // Per title: records and time in the period.
  const per = new Map<number, { n: number; rec: number; est: number; kinds: Map<string, number> }>();
  for (const e of entries) {
    const p = per.get(e.mediaId) ?? { n: 0, rec: 0, est: 0, kinds: new Map() };
    p.n++;
    p.rec += e.recordedMin;
    p.est += e.estimatedMin;
    const k = e.source === "unit" ? (e.unitKind === "issue" ? "issue" : "chapter") : e.source;
    p.kinds.set(k, (p.kinds.get(k) ?? 0) + 1);
    per.set(e.mediaId, p);
  }
  const WORD: Record<string, [string, string]> = { film: ["watch", "watches"], rewatch: ["rewatch", "rewatches"], episode: ["episode", "episodes"], chapter: ["chapter", "chapters"], issue: ["issue", "issues"], session: ["session", "sessions"], finish: ["finish", "finishes"] };
  const describe = (kinds: Map<string, number>) => [...kinds].map(([k, n]) => `${n} ${WORD[k]?.[n === 1 ? 0 : 1] ?? k}`).join(", ");

  const topRated = [...per.keys()]
    .filter((id) => media.get(id)?.rating != null)
    .sort((a, b) => media.get(b)!.rating! - media.get(a)!.rating! || per.get(b)!.n - per.get(a)!.n || media.get(a)!.title.localeCompare(media.get(b)!.title))
    .slice(0, 8)
    .map((id) => card(id, { entries: per.get(id)!.n, evidence: [{ text: `You rated it ${media.get(id)!.rating}/5` }, { text: `${describe(per.get(id)!.kinds)} in ${label}` }] }));

  // "Most time": ordered by recorded time, then estimated, then record count. Kept as separate figures.
  const mostTime = [...per.entries()]
    .sort((a, b) => b[1].rec + b[1].est - (a[1].rec + a[1].est) || b[1].n - a[1].n)
    .slice(0, 8)
    .map(([id, p]) =>
      card(id, {
        entries: p.n,
        evidence: [
          { text: describe(p.kinds) },
          ...(p.rec ? [{ text: `${Math.round(p.rec)} min recorded` }] : []),
          ...(p.est ? [{ text: `about ${Math.round(p.est)} min of screen time (estimated)` }] : []),
        ],
      }),
    );

  // Characters you rated or favourited from titles you spent time with, spoiler-safe: structured
  // first appearance, else the legacy number; no role is assumed safe.
  let roleOk: Map<string, boolean> | null = null;
  const revealedRole = (arr: { id: number; media_id: number; first_sort: number | null }[], c: { id: number; media_id: number }) => {
    if (!roleOk) {
      const roles = roleRowsFor(arr.map((x) => ({ characterId: x.id, mediaId: x.media_id })), db);
      const rows = arr.map((x) => roles.get(`${x.id}:${x.media_id}`) ?? { media_id: x.media_id, first_sort: x.first_sort });
      const ok = rolesRevealed(rows, { shield: true }, db);
      roleOk = new Map(arr.map((x, i) => [`${x.id}:${x.media_id}`, ok[i]]));
    }
    return roleOk.get(`${c.id}:${c.media_id}`) ?? false;
  };
  const characters = ids.length
    ? (db
        .prepare(
          `SELECT c.id, c.name, c.image_url, c.rating, c.favorite, r.media_id, r.first_sort, r.role FROM character c JOIN character_role r ON r.character_id = c.id
            WHERE r.media_id IN (SELECT value FROM json_each(?)) AND (c.rating IS NOT NULL OR c.favorite = 1)
            ORDER BY c.favorite DESC, c.rating DESC, c.name`,
        )
        .all(JSON.stringify(ids)) as { id: number; name: string; image_url: string | null; rating: number | null; favorite: number; media_id: number; first_sort: number | null; role: string }[])
        .filter((c, _i, arr) => revealedRole(arr, c))
        .filter((c, i, arr) => arr.findIndex((x) => x.id === c.id) === i)
        .slice(0, 6)
        .map((c) => ({ id: c.id, name: c.name, imageUrl: c.image_url, rating: c.rating, favorite: Boolean(c.favorite), from: media.get(c.media_id)!.title, href: "/characters" }))
    : [];

  const genreCount = (set: number[]) => {
    const g = new Map<string, { titles: number; sum: number; rated: number }>();
    for (const id of set) {
      const m = media.get(id) ?? (db.prepare(`SELECT m.id, m.type, m.title, m.poster_url, r.rating, m.genres FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.id = ?`).get(id) as MediaRow | undefined);
      if (!m) continue;
      let list: string[] = [];
      try { list = JSON.parse(m.genres ?? "[]"); } catch {}
      for (const name of new Set(list.map((x) => String(x).trim()).filter(Boolean))) {
        const x = g.get(name) ?? { titles: 0, sum: 0, rated: 0 };
        x.titles++;
        if (m.rating != null) { x.sum += m.rating; x.rated++; }
        g.set(name, x);
      }
    }
    return g;
  };
  const gNow = genreCount(ids);
  const genres = [...gNow].map(([name, x]) => ({ name, titles: x.titles, averageRating: x.rated ? Math.round((x.sum / x.rated) * 100) / 100 : null })).sort((a, b) => b.titles - a.titles || a.name.localeCompare(b.name)).slice(0, 10);

  // Busiest months (year/lifetime) or days (month), and the series to draw.
  let series: WrappedData["series"] = [];
  let busiest: WrappedData["busiest"] = [];
  if (period.kind === "month") {
    const byD = new Map<string, { n: number; rec: number; est: number }>();
    for (const e of dated) { const d = byD.get(e.day!) ?? { n: 0, rec: 0, est: 0 }; d.n++; d.rec += e.recordedMin; d.est += e.estimatedMin; byD.set(e.day!, d); }
    for (let d = range!.from; d <= range!.to; d = addDays(d, 1)) series.push({ key: d, label: String(Number(d.slice(8))), entries: byD.get(d)?.n ?? 0 });
    busiest = [...byD].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, 3).map(([k, v]) => ({ key: k, label: k, entries: v.n, recordedMin: Math.round(v.rec), estimatedMin: Math.round(v.est) }));
  } else {
    const first = dated.map((e) => e.day!).sort()[0];
    const r = range ?? (first ? { from: `${first.slice(0, 7)}-01`, to: todayIn(tz) } : null);
    if (r) {
      const months = byMonth(entries, r);
      const counts = new Map<string, number>();
      for (const e of dated) counts.set(e.day!.slice(0, 7), (counts.get(e.day!.slice(0, 7)) ?? 0) + 1);
      // Lifetime: one bar per year keeps it readable.
      if (period.kind === "lifetime") {
        const byY = new Map<string, number>();
        for (const [k, n] of counts) byY.set(k.slice(0, 4), (byY.get(k.slice(0, 4)) ?? 0) + n);
        const ys = [...byY.keys()].sort();
        if (ys.length) for (let y = Number(ys[0]); y <= Number(ys[ys.length - 1]); y++) series.push({ key: String(y), label: String(y), entries: byY.get(String(y)) ?? 0 });
      } else series = months.map((m) => ({ key: m.month, label: MONTH[Number(m.month.slice(5)) - 1].slice(0, 3), entries: counts.get(m.month) ?? 0 }));
      busiest = months
        .map((m) => ({ key: m.month, label: `${MONTH[Number(m.month.slice(5)) - 1]} ${m.month.slice(0, 4)}`, entries: counts.get(m.month) ?? 0, recordedMin: Math.round(m.recordedMin), estimatedMin: Math.round(m.estimatedMin) }))
        .filter((m) => m.entries > 0)
        .sort((a, b) => b.entries - a.entries || a.key.localeCompare(b.key))
        .slice(0, 3);
    }
  }

  // Longest streak inside the period.
  const days = [...new Set(dated.map((e) => e.day!))].sort();
  let streak = { longest: 0, from: null as string | null, to: null as string | null };
  let run = 0, start = "";
  for (let i = 0; i < days.length; i++) {
    run = i > 0 && addDays(days[i - 1], 1) === days[i] ? run + 1 : 1;
    if (run === 1) start = days[i];
    if (run > streak.longest) streak = { longest: run, from: start, to: days[i] };
  }

  const cinema = dated
    .filter((e) => e.theater)
    .sort((a, b) => a.day!.localeCompare(b.day!))
    .map((e) => ({ mediaId: e.mediaId, title: e.title, href: mediaHref({ id: e.mediaId, type: e.type, title: e.title }), day: e.day!, rewatch: e.source === "rewatch" }));

  // Shared highlights come from the spaces' own marks (never counted as your personal activity).
  const sharedRows = db
    .prepare(
      `SELECT s.id, s.name, x.at FROM space s JOIN (
         SELECT space_id, marked_at AS at FROM shared_episode UNION ALL SELECT space_id, marked_at FROM shared_unit
       ) x ON x.space_id = s.id WHERE x.at IS NOT NULL`,
    )
    .all() as { id: number; name: string; at: string }[];
  const sharedBy = new Map<number, { name: string; marks: number }>();
  for (const r of sharedRows) {
    const d = r.at.slice(0, 10);
    if (range && (d < range.from || d > range.to)) continue;
    const s = sharedBy.get(r.id) ?? { name: r.name, marks: 0 };
    s.marks++;
    sharedBy.set(r.id, s);
  }
  const shared = [...sharedBy].map(([spaceId, v]) => ({ spaceId, ...v })).sort((a, b) => b.marks - a.marks);

  // Franchises you started in the period: their first dated record falls inside it.
  const firstByMedia = new Map<number, string>();
  for (const e of all) if (e.day && (!firstByMedia.has(e.mediaId) || e.day < firstByMedia.get(e.mediaId)!)) firstByMedia.set(e.mediaId, e.day);
  const frRows = db.prepare(`SELECT f.id, f.name, m.media_id FROM franchise f JOIN franchise_member m ON m.franchise_id = f.id`).all() as { id: number; name: string; media_id: number }[];
  const frFirst = new Map<number, { name: string; first: string | null }>();
  for (const r of frRows) {
    const d = firstByMedia.get(r.media_id) ?? null;
    const f = frFirst.get(r.id) ?? { name: r.name, first: null };
    if (d && (!f.first || d < f.first)) f.first = d;
    frFirst.set(r.id, f);
  }
  const newFranchises = [...frFirst]
    .filter(([, f]) => f.first && (!range || (f.first >= range.from && f.first <= range.to)))
    .map(([id, f]) => ({ id, name: f.name, firstDay: f.first!, href: `/franchises/${id}` }))
    .sort((a, b) => a.firstDay.localeCompare(b.firstDay));

  const milestones = (db
    .prepare(`SELECT x.title, x.kind, x.done_at, m.id, m.type, m.title AS mt FROM milestone x JOIN media m ON m.id = x.media_id WHERE x.done_at IS NOT NULL AND x.spoiler = 0`)
    .all() as { title: string; kind: string; done_at: string; id: number; type: MediaType; mt: string }[])
    .map((r) => ({ title: r.title, kind: r.kind, day: r.done_at.slice(0, 10), mediaTitle: r.mt, href: mediaHref({ id: r.id, type: r.type, title: r.mt }) }))
    .filter((r) => !range || (r.day >= range.from && r.day <= range.to))
    .sort((a, b) => a.day.localeCompare(b.day));

  const finishes = dated
    .filter((e) => e.source === "finish")
    .map((e) => ({ mediaId: e.mediaId, title: e.title, href: mediaHref({ id: e.mediaId, type: e.type, title: e.title }), day: e.day!, outcome: e.outcome ?? "finished", type: e.type }))
    .sort((a, b) => a.day.localeCompare(b.day));

  const ordered = [...dated].sort((a, b) => a.day!.localeCompare(b.day!));
  const pick = (e?: LedgerEntry) => (e ? { title: e.title, href: mediaHref({ id: e.mediaId, type: e.type, title: e.title }), day: e.day! } : null);
  const firsts = { first: pick(ordered[0]), last: pick(ordered[ordered.length - 1]) };

  // Taste change: share of titles per genre now vs the period before (needs enough titles in both).
  let taste: WrappedData["taste"] = { state: "insufficient", compared: null, rising: [], falling: [], note: "" };
  let prevIds: number[] = [];
  let compared: string | null = null;
  const prev = previous(period);
  if (prev) {
    const pr = periodRange(prev);
    prevIds = [...new Set(all.filter((e) => inside(e, pr.range)).map((e) => e.mediaId))];
    compared = pr.label;
  } else if (years.length >= 2) {
    const [late, early] = [years[0], years[years.length - 1]];
    prevIds = [...new Set(all.filter((e) => e.day?.startsWith(String(early))).map((e) => e.mediaId))];
    const lateIds = [...new Set(all.filter((e) => e.day?.startsWith(String(late))).map((e) => e.mediaId))];
    compared = `${early} vs ${late}`;
    ids.splice(0, ids.length, ...lateIds);
  }
  const MIN = 5;
  if (compared && prevIds.length >= MIN && ids.length >= MIN) {
    const a = genreCount(prevIds), b = genreCount(period.kind === "lifetime" ? ids : [...per.keys()]);
    const nA = prevIds.length, nB = period.kind === "lifetime" ? ids.length : per.size;
    const names = new Set([...a.keys(), ...b.keys()]);
    const deltas = [...names]
      .map((name) => ({ name, from: Math.round(((a.get(name)?.titles ?? 0) / nA) * 100), to: Math.round(((b.get(name)?.titles ?? 0) / nB) * 100) }))
      .filter((d) => (a.get(d.name)?.titles ?? 0) + (b.get(d.name)?.titles ?? 0) >= 3);
    const rising = deltas.filter((d) => d.to - d.from >= 10).sort((x, y) => y.to - y.from - (x.to - x.from)).slice(0, 3);
    const falling = deltas.filter((d) => d.from - d.to >= 10).sort((x, y) => x.to - x.from - (y.to - y.from)).slice(0, 3);
    taste = { state: "ok", compared, rising, falling, note: `Share of the titles you spent time with, ${nA} titles then vs ${nB} now. Shares, not enjoyment.` };
  } else taste = { state: "insufficient", compared, rising: [], falling: [], note: `Needs at least ${MIN} titles in both periods to compare.` };

  const time = {
    recordedMin: facts.time.recordedMin,
    estimatedMin: facts.time.estimatedMin,
    byType: (Object.entries(facts.time.byType) as [MediaType, { recordedMin: number; estimatedMin: number }][])
      .filter(([, v]) => v.recordedMin || v.estimatedMin)
      .map(([type, v]) => ({ type, recordedMin: Math.round(v.recordedMin), estimatedMin: Math.round(v.estimatedMin) })),
  };
  const state: DataState = all.length === 0 ? "empty" : entries.length === 0 || (range && dated.length === 0) ? "empty" : "ok";
  return { period, label, range, state, facts, time, topRated, mostTime, characters, genres, busiest, series, streak, cinema, shared, newFranchises, milestones, finishes, firsts, taste, years, monthsWithActivity };
}

/** Parse ?year=&month= / ?lifetime=1 into a period, defaulting to the latest year with activity. */
export function parsePeriod(q: { year?: string; month?: string; lifetime?: string }, years: number[], today: string): WrappedPeriod {
  if (q.lifetime === "1") return { kind: "lifetime" };
  const y = Number(q.year);
  // Default: the latest year with activity; in January, last year (this one has barely started).
  const thisYear = Number(today.slice(0, 4));
  const fallback = years[0] === thisYear && today.slice(5, 7) === "01" && years.includes(thisYear - 1) ? thisYear - 1 : (years[0] ?? thisYear);
  const year = Number.isInteger(y) && y >= 1870 && y <= 9999 ? y : fallback;
  const m = Number(q.month);
  if (Number.isInteger(m) && m >= 1 && m <= 12) return { kind: "month", year, month: m };
  return { kind: "year", year };
}

/** Which years have activity (for navigation before computing a period). */
export function activeYears(db: DB = getDb()): number[] {
  return [...new Set(ledger(db).filter((e) => e.day).map((e) => Number(e.day!.slice(0, 4))))].sort((a, b) => b - a);
}
