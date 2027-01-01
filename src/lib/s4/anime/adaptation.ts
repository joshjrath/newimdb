import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { deleteUndoable } from "../../repo/eco/exactDelete";
import { all, mediaRef, newUid, now, one } from "../../repo/eco/util";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import type { MapPrecision, Provenance } from "../contracts";
import { episodeRevealed, rangeReached, revealCtx } from "./reveal";

/**
 * Adaptation ↔ source mappings (anime episodes/arcs → manga chapters, a film → a book's parts…).
 *
 * Rules:
 *  - Mappings are only what you (or an import you approved) recorded. Nothing is guessed: if an
 *    episode has no mapping, "where to continue reading" says so instead of extrapolating.
 *  - Every mapping carries its precision: exact / approximate / user (your own judgement) / unknown.
 *  - The two works keep separate progress, separate ratings and separate spoiler boundaries:
 *    watching the anime never marks chapters read, and vice versa.
 */
export const PRECISIONS: MapPrecision[] = ["exact", "approximate", "user", "unknown"];
export const PRECISION_LABEL: Record<MapPrecision, string> = { exact: "Exact", approximate: "Approximate", user: "Your mapping", unknown: "Unknown precision" };

export interface MappingView {
  id: number;
  uid: string;
  media: { id: number; title: string; type: MediaType };
  source: { id: number; title: string; type: MediaType };
  /** Episode (number only; its title follows the adaptation's spoiler rule) or arc. */
  episode: { id: number; label: string; position: number | null } | null;
  part: { id: number; name: string | null } | null;
  from: { id: number | null; label: string } | null;
  to: { id: number | null; label: string } | null;
  precision: MapPrecision;
  source_: Provenance;
  animeOriginal: boolean;
  note: string | null;
}

function unitText(db: DB, id: number | null, label: string | null) {
  if (id) {
    const u = one<{ kind: string; number: number }>(db, `SELECT kind, number FROM reading_unit WHERE id = ?`, id);
    if (u) return `${u.kind[0].toUpperCase()}${u.kind.slice(1)} ${u.number}`;
  }
  return label ?? "";
}

export function mappingsFor(mediaId: number, opts: { sourceId?: number; limit?: number; offset?: number } = {}, db: DB = getDb()): { items: MappingView[]; total: number } {
  const where = `(am.media_id = ? OR am.source_media_id = ?)${opts.sourceId ? " AND (am.source_media_id = ? OR am.media_id = ?)" : ""}`;
  const args: unknown[] = [mediaId, mediaId, ...(opts.sourceId ? [opts.sourceId, opts.sourceId] : [])];
  const total = Number((db.prepare(`SELECT COUNT(*) n FROM adaptation_map am WHERE ${where}`).get(...args) as { n: number }).n);
  const rows = all<Record<string, unknown>>(
    db,
    `SELECT am.*, m.title AS m_title, m.type AS m_type, sm.title AS s_title, sm.type AS s_type,
            e.number AS ep_no, s.label AS seg_label, sp.name AS part_name, sp.source AS part_source,
            (SELECT p FROM (SELECT e2.id, ROW_NUMBER() OVER (ORDER BY s2.position, s2.id, e2.number, e2.id) AS p FROM episode e2 JOIN segment s2 ON s2.id = e2.segment_id WHERE s2.media_id = am.media_id AND s2.kind IN ('season','cour')) WHERE id = am.episode_id) AS ep_pos,
            COALESCE((SELECT sort_key FROM reading_unit WHERE id = am.from_unit_id), 1e12) AS sk
       FROM adaptation_map am JOIN media m ON m.id = am.media_id JOIN media sm ON sm.id = am.source_media_id
       LEFT JOIN episode e ON e.id = am.episode_id LEFT JOIN segment s ON s.id = e.segment_id LEFT JOIN story_part sp ON sp.id = am.part_id
      WHERE ${where} ORDER BY am.media_id, ep_pos IS NULL, ep_pos, sk, am.id LIMIT ? OFFSET ?`,
    ...args, Math.min(500, opts.limit ?? 200), opts.offset ?? 0,
  );
  const ctxs = new Map<number, ReturnType<typeof revealCtx>>();
  const ctx = (id: number) => ctxs.get(id) ?? (ctxs.set(id, revealCtx(id, db)), ctxs.get(id)!);
  const items = rows.map((r): MappingView => {
    const c = ctx(Number(r.media_id));
    const epShown = r.episode_id ? episodeRevealed(c, Number(r.episode_id), one<{ state: string }>(db, `SELECT state FROM episode_assessment WHERE episode_id = ?`, r.episode_id)?.state === "watched") : true;
    const partShown = r.part_id ? r.part_source === "user" || rangeReached(c, null) : true;
    return {
      id: Number(r.id), uid: String(r.uid),
      media: { id: Number(r.media_id), title: String(r.m_title), type: r.m_type as MediaType },
      source: { id: Number(r.source_media_id), title: String(r.s_title), type: r.s_type as MediaType },
      episode: r.episode_id ? { id: Number(r.episode_id), label: `${r.seg_label} · Ep ${r.ep_no}`, position: (r.ep_pos as number) ?? null } : null,
      part: r.part_id ? { id: Number(r.part_id), name: partShown ? String(r.part_name) : null } : null,
      from: r.from_unit_id || r.from_label ? { id: (r.from_unit_id as number) ?? null, label: unitText(db, r.from_unit_id as number | null, r.from_label as string | null) } : null,
      to: r.to_unit_id || r.to_label ? { id: (r.to_unit_id as number) ?? null, label: unitText(db, r.to_unit_id as number | null, r.to_label as string | null) } : null,
      precision: r.precision as MapPrecision, source_: r.source as Provenance, animeOriginal: Boolean(r.anime_original),
      note: epShown && partShown ? String(r.note ?? "") : null,
    };
  });
  return { items, total };
}

export interface MappingInput {
  mediaId: number;
  sourceMediaId: number;
  episodeId?: number | null;
  partId?: number | null;
  fromUnitId?: number | null;
  toUnitId?: number | null;
  fromLabel?: string | null;
  toLabel?: string | null;
  precision?: MapPrecision;
  animeOriginal?: boolean;
  note?: string;
}

function validate(db: DB, i: MappingInput) {
  if (i.mediaId === i.sourceMediaId) throw new RepoError("invalid", "A title can't adapt itself.");
  mediaRef(db, i.mediaId);
  mediaRef(db, i.sourceMediaId);
  if (!i.episodeId && !i.partId) throw new RepoError("invalid", "Choose the episode or arc being mapped.");
  if (i.episodeId && !one(db, `SELECT 1 FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ? AND s.media_id = ?`, i.episodeId, i.mediaId)) throw new RepoError("invalid", "That episode isn't part of the adaptation.");
  if (i.partId && !one(db, `SELECT 1 FROM story_part WHERE id = ? AND media_id = ?`, i.partId, i.mediaId)) throw new RepoError("invalid", "That arc isn't part of the adaptation.");
  for (const u of [i.fromUnitId, i.toUnitId]) if (u && !one(db, `SELECT 1 FROM reading_unit WHERE id = ? AND media_id = ?`, u, i.sourceMediaId)) throw new RepoError("invalid", "That chapter isn't part of the source.");
  const hasTarget = i.fromUnitId || i.toUnitId || i.fromLabel?.trim() || i.toLabel?.trim();
  if (!hasTarget && !i.animeOriginal) throw new RepoError("invalid", "Say which chapters it adapts — or mark it as anime-original.");
  if (i.animeOriginal && hasTarget) throw new RepoError("invalid", "Anime-original content doesn't adapt chapters.");
}

export function addMapping(i: MappingInput, db: DB = getDb()) {
  validate(db, i);
  const dup = one<{ id: number }>(db, `SELECT id FROM adaptation_map WHERE media_id = ? AND source_media_id = ? AND episode_id IS ? AND part_id IS ?`, i.mediaId, i.sourceMediaId, i.episodeId ?? null, i.partId ?? null);
  if (dup) throw new RepoError("conflict", "That episode already has a mapping to this source — edit it instead.", { id: dup.id });
  const { id } = db
    .prepare(`INSERT INTO adaptation_map (uid, media_id, episode_id, part_id, source_media_id, from_unit_id, to_unit_id, from_label, to_label, precision, source, anime_original, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,'user',?,?,?,?) RETURNING id`)
    .get(newUid(), i.mediaId, i.episodeId ?? null, i.partId ?? null, i.sourceMediaId, i.fromUnitId ?? null, i.toUnitId ?? null, i.fromLabel?.trim().slice(0, 60) || null, i.toLabel?.trim().slice(0, 60) || null, i.precision ?? "user", i.animeOriginal ? 1 : 0, (i.note ?? "").slice(0, 1000), now(), now()) as { id: number };
  audit(db, "add_adaptation_map", "media", i.mediaId, { id, source: i.sourceMediaId });
  return id;
}

export function updateMapping(id: number, patch: Partial<Omit<MappingInput, "mediaId" | "sourceMediaId">>, db: DB = getDb()) {
  const cur = one<Record<string, unknown>>(db, `SELECT * FROM adaptation_map WHERE id = ?`, id);
  if (!cur) throw new RepoError("not_found", "That mapping no longer exists.");
  const next: MappingInput = {
    mediaId: Number(cur.media_id), sourceMediaId: Number(cur.source_media_id),
    episodeId: patch.episodeId !== undefined ? patch.episodeId : (cur.episode_id as number | null), partId: patch.partId !== undefined ? patch.partId : (cur.part_id as number | null),
    fromUnitId: patch.fromUnitId !== undefined ? patch.fromUnitId : (cur.from_unit_id as number | null), toUnitId: patch.toUnitId !== undefined ? patch.toUnitId : (cur.to_unit_id as number | null),
    fromLabel: patch.fromLabel !== undefined ? patch.fromLabel : (cur.from_label as string | null), toLabel: patch.toLabel !== undefined ? patch.toLabel : (cur.to_label as string | null),
    precision: patch.precision ?? (cur.precision as MapPrecision), animeOriginal: patch.animeOriginal ?? Boolean(cur.anime_original), note: patch.note ?? String(cur.note ?? ""),
  };
  validate(db, next);
  // Your edit makes the mapping yours (never replaced by a later import).
  db.prepare(`UPDATE adaptation_map SET episode_id = ?, part_id = ?, from_unit_id = ?, to_unit_id = ?, from_label = ?, to_label = ?, precision = ?, anime_original = ?, note = ?, source = 'user', updated_at = ? WHERE id = ?`).run(
    next.episodeId ?? null, next.partId ?? null, next.fromUnitId ?? null, next.toUnitId ?? null, next.fromLabel?.trim() || null, next.toLabel?.trim() || null, next.precision, next.animeOriginal ? 1 : 0, (next.note ?? "").slice(0, 1000), now(), id,
  );
}
export const removeMapping = (id: number, db: DB = getDb()) => deleteUndoable(db, "adaptation_map", { id }, "adaptation mapping");

/** Titles paired by a recorded relation (adaptation/source), plus any pair that already has mappings. */
export function adaptationPairs(mediaId: number, db: DB = getDb()): { id: number; title: string; type: MediaType; href: string; role: "source" | "adaptation"; mappings: number }[] {
  const rows = all<{ id: number; title: string; type: MediaType; role: "source" | "adaptation" }>(
    db,
    `SELECT m.id, m.title, m.type, CASE WHEN (r.from_media_id = ? AND r.relation = 'adaptation') OR (r.to_media_id = ? AND r.relation = 'source') THEN 'adaptation' ELSE 'source' END AS role
       FROM media_relation r JOIN media m ON m.id = CASE WHEN r.from_media_id = ? THEN r.to_media_id ELSE r.from_media_id END
      WHERE (r.from_media_id = ? OR r.to_media_id = ?) AND r.hidden = 0 AND r.relation IN ('adaptation','source')
     UNION
     SELECT m.id, m.title, m.type, CASE WHEN am.media_id = ? THEN 'source' ELSE 'adaptation' END FROM adaptation_map am JOIN media m ON m.id = CASE WHEN am.media_id = ? THEN am.source_media_id ELSE am.media_id END WHERE am.media_id = ? OR am.source_media_id = ?`,
    mediaId, mediaId, mediaId, mediaId, mediaId, mediaId, mediaId, mediaId, mediaId,
  );
  const seen = new Set<number>();
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id)).map((r) => ({
    ...r, href: mediaHref(r),
    mappings: Number(one<{ n: number }>(db, `SELECT COUNT(*) n FROM adaptation_map WHERE (media_id = ? AND source_media_id = ?) OR (media_id = ? AND source_media_id = ?)`, mediaId, r.id, r.id, mediaId)!.n),
  }));
}

export interface ContinueReading {
  state: "ok" | "no-progress" | "no-mapping" | "gap";
  /** The chapter to start from (the one after the last chapter adapted by what you've watched). */
  startAt: { unitId: number | null; label: string } | null;
  basedOn: { episodeLabel: string; precision: MapPrecision } | null;
  /** Main-order position of the last mapped episode you've watched, and your furthest episode. */
  mappedUpTo: number | null;
  watchedUpTo: number | null;
  message: string;
}

/**
 * "Where do I continue reading?" — from the last MAPPED episode you've watched, never extrapolated.
 * If you've watched beyond the last mapping, state is "gap" and the answer is the last known point.
 */
export function continueReading(adaptationId: number, sourceId: number, db: DB = getDb()): ContinueReading {
  const ctx = revealCtx(adaptationId, db);
  const watchedUpTo = ctx.progress?.furthest ?? null;
  if (!watchedUpTo) return { state: "no-progress", startAt: null, basedOn: null, mappedUpTo: null, watchedUpTo: null, message: "You haven't watched any of the adaptation yet." };
  const { items } = mappingsFor(adaptationId, { sourceId, limit: 500 }, db);
  const watched = new Set(all<{ episode_id: number }>(db, `SELECT a.episode_id FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND a.state = 'watched'`, adaptationId).map((r) => r.episode_id));
  const usable = items.filter((m) => m.media.id === adaptationId && m.episode && watched.has(m.episode.id) && !m.animeOriginal && m.to && m.precision !== "unknown");
  if (!usable.length) return { state: "no-mapping", startAt: null, basedOn: null, mappedUpTo: null, watchedUpTo, message: "No chapter mapping is recorded for the episodes you've watched. Add one to get a starting point — nothing is guessed." };
  const last = usable.reduce((a, b) => ((b.episode!.position ?? 0) >= (a.episode!.position ?? 0) ? b : a));
  // The chapter after the last adapted one, when chapters are tracked; otherwise the label only.
  let startAt: ContinueReading["startAt"] = null;
  if (last.to?.id) {
    const cur = one<{ sort_key: number; continuity: string | null; kind: string }>(db, `SELECT sort_key, continuity, kind FROM reading_unit WHERE id = ?`, last.to.id)!;
    const next = one<{ id: number; kind: string; number: number }>(db, `SELECT id, kind, number FROM reading_unit WHERE media_id = ? AND kind = ? AND COALESCE(continuity, '') = COALESCE(?, '') AND sort_key > ? ORDER BY sort_key LIMIT 1`, sourceId, cur.kind, cur.continuity, cur.sort_key);
    startAt = next ? { unitId: next.id, label: `${next.kind[0].toUpperCase()}${next.kind.slice(1)} ${next.number}` } : { unitId: null, label: `After ${last.to.label}` };
  } else startAt = { unitId: null, label: `After ${last.to!.label}` };
  const mappedUpTo = last.episode!.position;
  const gap = mappedUpTo != null && watchedUpTo > mappedUpTo;
  const precisionNote = last.precision === "exact" ? "" : ` (${PRECISION_LABEL[last.precision].toLowerCase()})`;
  return {
    state: gap ? "gap" : "ok", startAt, basedOn: { episodeLabel: last.episode!.label, precision: last.precision }, mappedUpTo, watchedUpTo,
    message: gap
      ? `The last mapped episode you've watched is ${last.episode!.label}, but you've watched further. Start from ${startAt.label}${precisionNote} at the latest — the episodes after it aren't mapped, so nothing later is guessed.`
      : `Start from ${startAt.label}${precisionNote}, based on ${last.episode!.label}.`,
  };
}

export interface AdaptationProgress {
  chaptersInSource: number;
  /** Furthest chapter adapted by any recorded mapping (sort position), or null. */
  adaptedTo: { label: string; sortKey: number } | null;
  /** Your own reading frontier in the source (independent of the adaptation). */
  readTo: { label: string; sortKey: number } | null;
  animeOriginalEpisodes: number;
  mappedEpisodes: number;
  episodesInAdaptation: number;
  line: string;
}
export function adaptationProgress(adaptationId: number, sourceId: number, db: DB = getDb()): AdaptationProgress {
  const chaptersInSource = Number(one<{ n: number }>(db, `SELECT COUNT(*) n FROM reading_unit WHERE media_id = ? AND kind IN ('chapter','issue','part')`, sourceId)!.n);
  const adapted = one<{ sort_key: number; kind: string; number: number }>(db, `SELECT u.sort_key, u.kind, u.number FROM adaptation_map am JOIN reading_unit u ON u.id = COALESCE(am.to_unit_id, am.from_unit_id) WHERE am.media_id = ? AND am.source_media_id = ? AND am.precision <> 'unknown' ORDER BY u.sort_key DESC LIMIT 1`, adaptationId, sourceId);
  const read = one<{ sort_key: number; kind: string; number: number }>(db, `SELECT u.sort_key, u.kind, u.number FROM reading_unit u JOIN reading_mark k ON k.unit_id = u.id WHERE u.media_id = ? AND k.state = 'read' ORDER BY u.sort_key DESC LIMIT 1`, sourceId);
  const counts = one<{ orig: number; mapped: number }>(db, `SELECT SUM(anime_original) AS orig, COUNT(DISTINCT episode_id) AS mapped FROM adaptation_map WHERE media_id = ? AND source_media_id = ?`, adaptationId, sourceId)!;
  const eps = Number(one<{ n: number }>(db, `SELECT COUNT(*) n FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ?`, adaptationId)!.n);
  const lab = (u: { kind: string; number: number }) => `${u.kind[0].toUpperCase()}${u.kind.slice(1)} ${u.number}`;
  const adaptedTo = adapted ? { label: lab(adapted), sortKey: adapted.sort_key } : null;
  const readTo = read ? { label: lab(read), sortKey: read.sort_key } : null;
  let line = "No chapter mappings recorded yet.";
  if (adaptedTo) {
    line = `Recorded mappings reach ${adaptedTo.label}.`;
    if (readTo) line += readTo.sortKey > adaptedTo.sortKey ? ` You've read past that (to ${readTo.label}).` : readTo.sortKey < adaptedTo.sortKey ? ` You've read to ${readTo.label}.` : " You've read exactly that far.";
  }
  return { chaptersInSource, adaptedTo, readTo, animeOriginalEpisodes: Number(counts.orig ?? 0), mappedEpisodes: Number(counts.mapped ?? 0), episodesInAdaptation: eps, line };
}
