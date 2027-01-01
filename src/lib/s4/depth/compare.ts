import { getDb, type DB } from "../../db";
import { ledger } from "../../analytics/ledger";
import { TYPE_LABEL, type MediaType } from "../../domain/types";
import { RepoError } from "../../errors";
import { leaderboard } from "../../intel/arena";
import { all, now, one } from "../../repo/eco/util";
import { progressFor } from "../../spoiler/shield";
import type { SubjectCard, SubjectKind, SubjectRef } from "../contracts";
import { characterVisibility, resolveSubjectMap } from "./reveal";
import { criteriaFor, getSubjectRating, scoresOf, weightedAverage, type LabSubject } from "./lab";

/**
 * Side-by-side comparison of two or more subjects. Your OPINION (ratings, criteria, reviews,
 * Arena record) is returned apart from METADATA (kind, year, runtime, creators) and from your
 * RECORDS (completion, time, rewatches, shared/solo), so the page can keep them visibly separate.
 * Time keeps recorded and estimated minutes apart.
 */
export interface CompareColumn {
  card: SubjectCard;
  /** Index of the requested subject this column shows (a withheld card carries no id of its own). */
  slot?: number;
  opinion: {
    overall: number | null;
    criteria: Record<string, number>;
    criteriaAverage: number | null;
    review: { excerpt: string; spoiler: boolean } | null;
    favorite: boolean;
    arena: { rank: number; of: number; rating: number; wins: number; losses: number; ties: number } | null;
  };
  records: {
    status: string | null;
    completion: { done: number; total: number } | null;
    recordedMin: number;
    estimatedMin: number;
    entries: number;
    rewatches: number;
    shared: number;
    solo: number;
    characters: number;
  } | null;
  metadata: { label: string; value: string }[];
}
export interface Comparison {
  columns: CompareColumn[];
  criteria: { key: string; label: string }[];
  missing: number;
}

export function parseSubjects(s: string): SubjectRef[] {
  const out: SubjectRef[] = [];
  for (const part of s.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 6)) {
    const [k, v] = part.split(":");
    const id = Number(v);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (!["media", "character", "franchise", "segment", "story_part", "arc", "moment", "lore", "episode", "unit"].includes(k)) continue;
    if (!out.some((o) => o.subject === k && o.id === id)) out.push({ subject: k as SubjectKind, id });
  }
  return out;
}

function arenaFor(db: DB, subject: string): Map<number, { rank: number; of: number; rating: number; wins: number; losses: number; ties: number }> {
  try {
    const b = leaderboard(subject, "all", db);
    return new Map(b.map((s) => [s.entityId, { rank: s.rank, of: b.length, rating: s.rating, wins: s.wins, losses: s.losses, ties: s.ties }]));
  } catch {
    return new Map();
  }
}

export function compare(refs: SubjectRef[], db: DB = getDb()): Comparison {
  if (refs.length < 2) throw new RepoError("invalid", "Pick at least two things to compare.");
  const cardMap = resolveSubjectMap(refs, db);
  const present = refs.map((r, slot) => ({ slot, card: cardMap.get(`${r.subject}:${r.id}`) })).filter((x): x is { slot: number; card: SubjectCard } => !!x.card);
  const cards = present.map((x) => x.card);
  const arenas = new Map<string, ReturnType<typeof arenaFor>>();
  const arena = (s: string) => (arenas.has(s) ? arenas.get(s)! : (arenas.set(s, arenaFor(db, s)), arenas.get(s)!));
  const mediaIds = cards.filter((c) => c.subject === "media").map((c) => c.id);
  const led = mediaIds.length ? ledger(db).filter((e) => mediaIds.includes(e.mediaId)) : [];
  const prog = progressFor(mediaIds, db);
  const critKeys = new Map<string, string>();
  const columns: CompareColumn[] = cards.map((card) => {
    if (card.withheld) return { card, opinion: { overall: null, criteria: {}, criteriaAverage: null, review: null, favorite: false, arena: null }, records: null, metadata: [] };
    if (card.subject === "media") {
      const m = one<Record<string, unknown>>(db, `SELECT m.type, m.year, m.runtime_min, m.genres, r.rating, r.body, r.spoiler, r.status, r.featured FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.id = ?`, card.id)!;
      const type = m.type as MediaType;
      const crit = criteriaFor(type, db);
      crit.forEach((c) => critKeys.set(c.key, c.label));
      const scores = scoresOf("media", card.id, db);
      const mine = led.filter((e) => e.mediaId === card.id);
      const p = prog.get(card.id);
      const creators = all<{ name: string; role: string }>(db, `SELECT name, role FROM media_creator WHERE media_id = ? ORDER BY position LIMIT 3`, card.id);
      const genres = (() => {
        try {
          return (JSON.parse(String(m.genres ?? "[]")) as string[]).slice(0, 4).join(", ");
        } catch {
          return "";
        }
      })();
      const visibleChars = characterVisibility(all<{ id: number }>(db, `SELECT character_id AS id FROM character_role WHERE media_id = ?`, card.id).map((r) => r.id), db);
      const solo = one<{ s: number; t: number }>(db, `SELECT SUM(a.solo = 1) s, SUM(a.solo = 0) t FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment g ON g.id = e.segment_id WHERE g.media_id = ? AND a.state = 'watched'`, card.id);
      const shared = one<{ n: number }>(db, `SELECT (SELECT COUNT(*) FROM shared_episode se JOIN episode e ON e.id = se.episode_id JOIN segment g ON g.id = e.segment_id WHERE g.media_id = ?) + (SELECT COUNT(*) FROM activity_session WHERE media_id = ? AND space_id IS NOT NULL) AS n`, card.id, card.id)!.n;
      const body = String(m.body ?? "").trim();
      return {
        card,
        opinion: {
          overall: (m.rating as number) ?? null,
          criteria: Object.fromEntries(scores.map((s) => [s.criterion, s.score])),
          criteriaAverage: weightedAverage(scores, crit),
          review: body ? { excerpt: body.slice(0, 400), spoiler: Boolean(m.spoiler) } : null,
          favorite: Boolean(m.featured),
          arena: arena("media").get(card.id) ?? null,
        },
        records: {
          status: (m.status as string) ?? null,
          completion: p && p.total && (type === "anime" || type === "tv") ? { done: p.frontier ?? 0, total: p.total } : null,
          recordedMin: mine.reduce((t, e) => t + e.recordedMin, 0),
          estimatedMin: mine.reduce((t, e) => t + e.estimatedMin, 0),
          entries: mine.length,
          rewatches: mine.filter((e) => e.source === "rewatch").length,
          shared,
          solo: Number(solo?.s ?? 0),
          characters: [...visibleChars.values()].filter((v) => v.visible).length,
        },
        metadata: [
          { label: "Kind", value: TYPE_LABEL[type] },
          ...(m.year ? [{ label: "Year", value: String(m.year) }] : []),
          ...(m.runtime_min ? [{ label: "Runtime", value: `${m.runtime_min} min` }] : []),
          ...(genres ? [{ label: "Genres", value: genres }] : []),
          ...creators.map((c) => ({ label: c.role || "Creator", value: c.name })),
        ],
      };
    }
    if (card.subject === "character") {
      const c = one<Record<string, unknown>>(db, `SELECT rating, favorite, note FROM character WHERE id = ?`, card.id)!;
      const crit = criteriaFor("character", db);
      crit.forEach((k) => critKeys.set(k.key, k.label));
      const scores = scoresOf("character", card.id, db);
      const roles = all<{ role: string; title: string }>(db, `SELECT r.role, m.title FROM character_role r JOIN media m ON m.id = r.media_id WHERE r.character_id = ? ORDER BY m.year`, card.id);
      return {
        card,
        opinion: { overall: (c.rating as number) ?? null, criteria: Object.fromEntries(scores.map((s) => [s.criterion, s.score])), criteriaAverage: weightedAverage(scores, crit), review: String(c.note ?? "").trim() ? { excerpt: String(c.note).slice(0, 400), spoiler: false } : null, favorite: Number(c.favorite) === 1, arena: arena("character").get(card.id) ?? null },
        records: null,
        metadata: [{ label: "Appears in", value: `${roles.length} title${roles.length === 1 ? "" : "s"}` }, ...roles.slice(0, 3).map((r) => ({ label: r.role, value: r.title }))],
      };
    }
    const subject = card.subject as LabSubject;
    const sr = ["segment", "story_part", "arc", "moment", "franchise", "lore"].includes(subject) ? getSubjectRating(subject, card.id, db) : null;
    const scores = scoresOf(subject, card.id, db);
    const crit = criteriaFor(subject, db);
    crit.forEach((k) => critKeys.set(k.key, k.label));
    return {
      card,
      opinion: { overall: sr?.rating ?? null, criteria: Object.fromEntries(scores.map((s) => [s.criterion, s.score])), criteriaAverage: weightedAverage(scores, crit), review: sr?.review ? { excerpt: sr.review.slice(0, 400), spoiler: false } : null, favorite: sr?.favorite ?? false, arena: arena(subject === "franchise" ? "franchise" : subject).get(card.id) ?? null },
      records: null,
      metadata: card.subtitle ? [{ label: "From", value: card.subtitle }] : [],
    };
  }).map((col, i) => ({ ...col, slot: present[i].slot }));
  const used = new Set(columns.flatMap((c) => Object.keys(c.opinion.criteria)));
  return { columns, criteria: [...critKeys].filter(([k]) => used.has(k)).map(([key, label]) => ({ key, label })), missing: refs.length - cards.length };
}

// ---- saved comparisons ------------------------------------------------------------------------

export interface SavedComparison {
  name: string;
  subjects: string;
  savedAt: string;
}
const KEY = "compare.saved";
export function savedComparisons(db: DB = getDb()): SavedComparison[] {
  const r = one<{ value: string }>(db, `SELECT value FROM app_setting WHERE key = ?`, KEY);
  try {
    const v = r ? JSON.parse(r.value) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function write(db: DB, list: SavedComparison[]) {
  db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(KEY, JSON.stringify(list), now());
}
export function saveComparison(name: string, subjects: string, db: DB = getDb()) {
  const refs = parseSubjects(subjects);
  if (refs.length < 2) throw new RepoError("invalid", "A comparison needs at least two things.");
  const n = name.trim().slice(0, 80) || "Comparison";
  const canon = refs.map((r) => `${r.subject}:${r.id}`).join(",");
  const list = savedComparisons(db).filter((s) => s.subjects !== canon);
  if (list.length >= 100) throw new RepoError("invalid", "You have 100 saved comparisons; remove one first.");
  write(db, [{ name: n, subjects: canon, savedAt: now() }, ...list]);
  return savedComparisons(db);
}
export function removeComparison(subjects: string, db: DB = getDb()) {
  const before = savedComparisons(db);
  write(db, before.filter((s) => s.subjects !== subjects));
  return { before };
}
export function restoreComparisons(before: SavedComparison[], db: DB = getDb()) {
  write(db, before.slice(0, 100));
  return savedComparisons(db);
}

/** Adaptation pairs (source ↔ adaptation) you've rated both sides of — for the Lab. */
export function adaptationPairs(db: DB = getDb(), limit = 30) {
  return all<Record<string, unknown>>(
    db,
    `SELECT r.from_media_id AS a, r.to_media_id AS b, r.relation, ma.title AS at, mb.title AS bt, ma.type AS aty, mb.type AS bty, ra.rating AS ar, rb.rating AS br
       FROM media_relation r JOIN media ma ON ma.id = r.from_media_id JOIN media mb ON mb.id = r.to_media_id
       LEFT JOIN review ra ON ra.media_id = ma.id LEFT JOIN review rb ON rb.media_id = mb.id
      WHERE r.relation IN ('adaptation','source') AND r.hidden = 0 AND (ra.rating IS NOT NULL OR rb.rating IS NOT NULL) LIMIT ?`,
    limit,
  ).map((r) => ({ a: { id: Number(r.a), title: String(r.at), type: r.aty as MediaType, rating: (r.ar as number) ?? null }, b: { id: Number(r.b), title: String(r.bt), type: r.bty as MediaType, rating: (r.br as number) ?? null }, relation: String(r.relation) }));
}
