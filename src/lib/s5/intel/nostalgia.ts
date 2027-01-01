import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { ledger, timeZoneOf } from "../../analytics/ledger";
import { todayIn } from "../../analytics/time";
import { recordedRatings, type RecordedRating } from "../history/profile";
import { listSnapshots } from "../history/snapshot";

/**
 * Nostalgia and rewatch intelligence. Descriptive only — no psychological claims.
 *  - Titles tied to memories you wrote (memory_link, journal_link).
 *  - Opinion changes ONLY where two ratings were actually recorded at different times (rating
 *    history, ratings at rewatches). Today's rating is never treated as an "original".
 *  - Long-term favourites: rated 4.5★+ with dated activity spanning 3+ years.
 *  - Consistently top-ranked: in your top lists now, in the Hall of Fame, and in snapshots taken over time.
 *  - Your own reflections (rating_reflection), in your words.
 */

interface T {
  id: number;
  title: string;
  type: MediaType;
  posterUrl: string | null;
  href: string;
  rating: number | null;
}
function titles(db: DB, ids: number[]): Map<number, T> {
  const out = new Map<number, T>();
  const u = [...new Set(ids)];
  for (let i = 0; i < u.length; i += 500) {
    const c = u.slice(i, i + 500);
    for (const r of db.prepare(`SELECT m.id, m.title, m.type, m.poster_url AS posterUrl, r.rating FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.id IN (${c.map(() => "?").join(",")})`).all(...c) as Omit<T, "href">[]) out.set(r.id, { ...r, href: mediaHref(r) });
  }
  return out;
}

export interface OpinionChange {
  title: T;
  ratings: { day: string; rating: number; source: RecordedRating["source"] }[];
  first: number;
  latest: number;
  delta: number;
}

export interface Nostalgia {
  memoryTitles: { title: T; memories: number; journal: number }[];
  opinionChanges: OpinionChange[];
  longTerm: { title: T; firstDay: string; lastDay: string; years: number; rewatches: number }[];
  consistentlyTop: { title: T; signals: string[] }[];
  reflections: Reflection[];
  notes: string[];
}

export function nostalgia(db: DB = getDb(), opts: { today?: string } = {}): Nostalgia {
  const tz = timeZoneOf(db);
  const today = opts.today ?? todayIn(tz);
  const mem = db.prepare(`SELECT subject_id AS id, COUNT(*) AS n FROM memory_link WHERE subject = 'media' GROUP BY subject_id`).all() as { id: number; n: number }[];
  let jr: { id: number; n: number }[] = [];
  try {
    jr = db.prepare(`SELECT jl.subject_id AS id, COUNT(*) AS n FROM journal_link jl JOIN journal_entry j ON j.id = jl.entry_id WHERE jl.subject = 'media' AND j.deleted_at IS NULL GROUP BY jl.subject_id`).all() as { id: number; n: number }[];
  } catch {
    /* journal not present */
  }
  const rec = recordedRatings(db, tz);
  const byMedia = new Map<number, RecordedRating[]>();
  for (const r of rec) { const arr = byMedia.get(r.mediaId); if (arr) arr.push(r); else byMedia.set(r.mediaId, [r]); }
  const changeIds = [...byMedia].filter(([, xs]) => new Set(xs.map((x) => x.day)).size >= 2 && xs[0].rating !== xs[xs.length - 1].rating).map(([id]) => id);
  const led = ledger(db, tz).filter((e) => e.day);
  const span = new Map<number, { first: string; last: string; rew: number }>();
  for (const e of led) {
    const s = span.get(e.mediaId) ?? { first: e.day!, last: e.day!, rew: 0 };
    if (e.day! < s.first) s.first = e.day!;
    if (e.day! > s.last) s.last = e.day!;
    if (e.source === "rewatch") s.rew++;
    span.set(e.mediaId, s);
  }
  const favIds = (db.prepare(`SELECT media_id AS id FROM review WHERE rating >= 4.5`).all() as { id: number }[]).map((r) => r.id);
  const ranks = db.prepare(`SELECT media_id AS id, kind, position FROM ranking_item WHERE position <= 10`).all() as { id: number; kind: string; position: number }[];
  const hall = db.prepare(`SELECT subject_id AS id, category FROM hall_of_fame WHERE subject = 'media'`).all() as { id: number; category: string }[];
  const snaps = listSnapshots(db);
  const inSnaps = new Map<number, number>();
  for (const s of snaps) for (const t of s.data.topTitles ?? []) inSnaps.set(t.id, (inSnaps.get(t.id) ?? 0) + 1);
  for (const s of snaps) for (const r of s.data.topRanks ?? []) for (const id of r.ids) inSnaps.set(id, (inSnaps.get(id) ?? 0) + 1);
  const all = titles(db, [...mem.map((m) => m.id), ...jr.map((m) => m.id), ...changeIds, ...favIds, ...ranks.map((r) => r.id), ...hall.map((h) => h.id)]);

  const memMap = new Map<number, { memories: number; journal: number }>();
  for (const m of mem) memMap.set(m.id, { memories: m.n, journal: 0 });
  for (const j of jr) memMap.set(j.id, { memories: memMap.get(j.id)?.memories ?? 0, journal: j.n });
  const memoryTitles = [...memMap].filter(([id]) => all.has(id)).map(([id, x]) => ({ title: all.get(id)!, ...x })).sort((a, b) => b.memories + b.journal - (a.memories + a.journal)).slice(0, 12);

  const opinionChanges: OpinionChange[] = changeIds.filter((id) => all.has(id)).map((id) => {
    const xs = byMedia.get(id)!;
    return { title: all.get(id)!, ratings: xs.map((x) => ({ day: x.day, rating: x.rating, source: x.source })), first: xs[0].rating, latest: xs[xs.length - 1].rating, delta: xs[xs.length - 1].rating - xs[0].rating };
  }).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 15);

  const threeYears = `${Number(today.slice(0, 4)) - 3}${today.slice(4)}`;
  const longTerm = favIds
    .map((id) => ({ id, s: span.get(id) }))
    .filter((x): x is { id: number; s: { first: string; last: string; rew: number } } => !!x.s && all.has(x.id) && x.s.first <= threeYears && Number(x.s.last.slice(0, 4)) - Number(x.s.first.slice(0, 4)) >= 3)
    .map((x) => ({ title: all.get(x.id)!, firstDay: x.s.first, lastDay: x.s.last, years: Number(x.s.last.slice(0, 4)) - Number(x.s.first.slice(0, 4)), rewatches: x.s.rew }))
    .sort((a, b) => b.years - a.years || b.rewatches - a.rewatches)
    .slice(0, 12);

  const sig = new Map<number, string[]>();
  const push = (id: number, s: string) => { const arr = sig.get(id); if (arr) arr.push(s); else sig.set(id, [s]); }
  for (const r of ranks) push(r.id, `#${r.position} in your top ${r.kind} list`);
  for (const h of hall) push(h.id, `Hall of Fame (${h.category})`);
  for (const [id, n] of inSnaps) if (n >= 2) push(id, `in ${n} monthly snapshots`);
  for (const id of favIds) if (sig.has(id)) push(id, `rated ${all.get(id)?.rating}★`);
  const consistentlyTop = [...sig].filter(([id, s]) => all.has(id) && s.length >= 2).map(([id, signals]) => ({ title: all.get(id)!, signals })).sort((a, b) => b.signals.length - a.signals.length).slice(0, 12);

  const notes = ["Opinion changes only use ratings recorded at different times. Your current rating is never assumed to be your original one."];
  if (!opinionChanges.length) notes.push("No title has two differing ratings recorded at different times yet. They'll appear as you re-rate or rate at rewatches.");
  if (snaps.length < 2) notes.push("Snapshots are taken monthly from now on (never backfilled); consistency across snapshots appears once there are several.");
  return { memoryTitles, opinionChanges, longTerm, consistentlyTop, reflections: listReflections({}, db), notes };
}

// ---- reflections ---------------------------------------------------------------------------

export interface Reflection {
  id: number;
  uid: string;
  mediaId: number;
  title: string;
  href: string;
  body: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

const REF_SQL = `SELECT x.id, x.uid, x.media_id, m.title, m.type, x.body, x.tags, x.created_at, x.updated_at FROM rating_reflection x JOIN media m ON m.id = x.media_id`;
const mapRef = (r: Record<string, unknown>): Reflection => {
  let tags: string[] = [];
  try {
    tags = (JSON.parse(String(r.tags ?? "[]")) as unknown[]).filter((t): t is string => typeof t === "string");
  } catch {}
  return { id: Number(r.id), uid: String(r.uid), mediaId: Number(r.media_id), title: String(r.title), href: mediaHref({ id: Number(r.media_id), type: r.type as MediaType, title: String(r.title) }), body: String(r.body), tags, createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
};

export function listReflections(opts: { mediaId?: number; limit?: number } = {}, db: DB = getDb()): Reflection[] {
  try {
    const rows = opts.mediaId
      ? db.prepare(`${REF_SQL} WHERE x.deleted_at IS NULL AND x.media_id = ? ORDER BY x.created_at DESC LIMIT ?`).all(opts.mediaId, opts.limit ?? 50)
      : db.prepare(`${REF_SQL} WHERE x.deleted_at IS NULL ORDER BY x.created_at DESC LIMIT ?`).all(opts.limit ?? 20);
    return (rows as Record<string, unknown>[]).map(mapRef);
  } catch {
    return [];
  }
}

const cleanTags = (tags: string[] | undefined) => [...new Set((tags ?? []).map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, 12);

export function addReflection(input: { mediaId: number; body: string; tags?: string[] }, db: DB = getDb()): Reflection {
  const body = input.body.trim();
  if (!body) throw new RepoError("invalid", "Write something first.");
  if (!db.prepare(`SELECT 1 FROM media WHERE id = ?`).get(input.mediaId)) throw new RepoError("not_found", "That title no longer exists.");
  const t = nowIso();
  const { id } = db.prepare(`INSERT INTO rating_reflection (uid, media_id, body, tags, created_at, updated_at) VALUES (?,?,?,?,?,?) RETURNING id`).get(crypto.randomUUID(), input.mediaId, body.slice(0, 10000), JSON.stringify(cleanTags(input.tags)), t, t) as { id: number };
  return mapRef(db.prepare(`${REF_SQL} WHERE x.id = ?`).get(id) as Record<string, unknown>);
}

export function updateReflection(id: number, patch: { body?: string; tags?: string[] }, db: DB = getDb()): { before: Reflection; after: Reflection } {
  const cur = db.prepare(`${REF_SQL} WHERE x.id = ? AND x.deleted_at IS NULL`).get(id) as Record<string, unknown> | undefined;
  if (!cur) throw new RepoError("not_found", "That reflection is gone.");
  const before = mapRef(cur);
  const body = patch.body !== undefined ? patch.body.trim() : before.body;
  if (!body) throw new RepoError("invalid", "A reflection can't be empty (delete it instead).");
  db.prepare(`UPDATE rating_reflection SET body = ?, tags = ?, updated_at = ? WHERE id = ?`).run(body.slice(0, 10000), JSON.stringify(patch.tags !== undefined ? cleanTags(patch.tags) : before.tags), nowIso(), id);
  return { before, after: mapRef(db.prepare(`${REF_SQL} WHERE x.id = ?`).get(id) as Record<string, unknown>) };
}

/** Soft delete (recoverable with restoreReflection). */
export function deleteReflection(id: number, db: DB = getDb()) {
  const r = db.prepare(`UPDATE rating_reflection SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`).run(nowIso(), id);
  if (!r.changes) throw new RepoError("not_found", "That reflection is gone.");
  return { ok: true, undo: { id } };
}
export function restoreReflection(id: number, db: DB = getDb()) {
  db.prepare(`UPDATE rating_reflection SET deleted_at = NULL WHERE id = ?`).run(id);
  return { ok: true };
}
