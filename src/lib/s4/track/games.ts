/**
 * Games (Sprint 04, track area): checklist items (quests, missions, bosses, achievements, DLC,
 * endings, routes, mods…), per-playthrough detail and a games overview.
 *
 * Separate facts stay separate, always:
 *  - completion % is what you set on a playthrough (run.percent / run_detail.optional_percent);
 *  - recorded time is the sum of sessions you logged or timed;
 *  - achievements are counted from what you recorded (or the counts you typed);
 *  - main story, optional content and DLC each have their own state.
 * Playtime is NEVER estimated from a percentage, and a percentage is never derived from time.
 */
import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { all, camel, mediaRef, newUid, now, one, requireKind, touchMedia, type Row } from "../../repo/eco/util";
import { deleteUndoable } from "../../repo/eco/exactDelete";
import { mediaHref } from "../../domain/links";
import { GAME_ITEM_KINDS, TRACK_TEMPLATES, TEMPLATE_KEYS, type GameItemKind, type TrackTemplate } from "./templates";

export interface GameItem {
  id: number;
  uid: string;
  mediaId: number;
  runId: number | null;
  parentId: number | null;
  kind: GameItemKind;
  title: string;
  position: number;
  optional: boolean;
  state: "todo" | "doing" | "done" | "skipped";
  doneAt: string | null;
  spoiler: boolean;
  note: string;
  source: "user" | "provider" | "import";
  /** Your own rating of it (bosses, endings…), from the shared subject ratings. */
  rating: number | null;
  favorite: boolean;
  updatedAt: string;
}
const mapItem = (r: Row): GameItem => {
  const c = camel(r) as unknown as GameItem & { createdAt?: string };
  delete c.createdAt;
  return { ...c, optional: Boolean(r.optional), spoiler: Boolean(r.spoiler), favorite: Boolean(r.favorite), rating: (r.rating as number | null) ?? null };
};
const ITEM_SQL = `SELECT g.*, sr.rating, COALESCE(sr.favorite, 0) AS favorite FROM game_item g LEFT JOIN subject_rating sr ON sr.subject = 'game_item' AND sr.subject_id = g.id`;

export function itemsFor(mediaId: number, opts: { kind?: GameItemKind; limit?: number; offset?: number } = {}, db = getDb()): GameItem[] {
  const lim = Math.min(Math.max(opts.limit ?? 500, 1), 2000);
  return all(db, `${ITEM_SQL} WHERE g.media_id = ? ${opts.kind ? "AND g.kind = ?" : ""} ORDER BY g.kind, g.position, g.id LIMIT ? OFFSET ?`, mediaId, ...(opts.kind ? [opts.kind] : []), lim, opts.offset ?? 0).map(mapItem);
}
/**
 * Spoiler Shield for checklist items, applied on the SERVER: an item you marked as a spoiler and
 * haven't done yet is sent without its title or note (only that it exists), unless you asked to
 * reveal it. Nothing hidden is ever sent to the browser to be masked there.
 */
export type ShownItem = GameItem & { withheld: boolean };
export function shieldItems(items: GameItem[], opts: { shield: boolean; reveal?: boolean }): ShownItem[] {
  return items.map((i) => (opts.shield && !opts.reveal && i.spoiler && i.state !== "done" ? { ...i, title: "", note: "", withheld: true } : { ...i, withheld: false }));
}
/** Bosses in a ranking follow the same rule. */
export const shieldBosses = <T extends { title: string; spoiler: boolean; defeated: boolean }>(rows: T[], shield: boolean) =>
  rows.map((r) => (shield && r.spoiler && !r.defeated ? { ...r, title: "", withheld: true } : { ...r, withheld: false }));

export function getItem(id: number, db = getDb()): GameItem {
  const r = one(db, `${ITEM_SQL} WHERE g.id = ?`, id);
  if (!r) throw new RepoError("not_found", "That item doesn't exist.");
  return mapItem(r);
}

export interface ItemInput {
  kind: GameItemKind;
  title: string;
  optional?: boolean;
  spoiler?: boolean;
  note?: string;
  runId?: number | null;
  parentId?: number | null;
}
const gameLike = ["game"] as const;

export function addItems(mediaId: number, items: ItemInput[], db = getDb()): GameItem[] {
  const m = mediaRef(db, mediaId);
  requireKind(m, gameLike, "Game tracking");
  if (items.length > 500) throw new RepoError("invalid", "Add at most 500 at a time.");
  const t = now();
  db.transaction(() => {
    const ins = db.prepare(`INSERT INTO game_item (uid, media_id, run_id, parent_id, kind, title, position, optional, spoiler, note, source, created_at, updated_at)
      VALUES (?,?,?,?,?,?,(SELECT COALESCE(MAX(position), -1) + 1 FROM game_item WHERE media_id = ? AND kind = ?),?,?,?,'user',?,?)`);
    for (const it of items) {
      const title = it.title.trim().slice(0, 200);
      if (!title) continue;
      if (!GAME_ITEM_KINDS.includes(it.kind)) throw new RepoError("invalid", "Unknown item kind.");
      if (it.runId && !one(db, `SELECT 1 FROM run WHERE id = ? AND media_id = ?`, it.runId, mediaId)) throw new RepoError("invalid", "That playthrough belongs to another title.");
      ins.run(newUid(), mediaId, it.runId ?? null, it.parentId ?? null, it.kind, title, mediaId, it.kind, it.optional ? 1 : 0, it.spoiler ? 1 : 0, it.note ?? "", t, t);
    }
    touchMedia(db, mediaId);
    audit(db, "game_items_add", "media", mediaId, { count: items.length });
  })();
  return itemsFor(mediaId, {}, db);
}

export interface ItemPatch {
  title?: string;
  state?: GameItem["state"];
  optional?: boolean;
  spoiler?: boolean;
  note?: string;
  position?: number;
  runId?: number | null;
}
/** Update one item. `expected` (its last updatedAt) protects against overwriting a newer edit. */
export function updateItem(id: number, patch: ItemPatch, expected?: string, db = getDb()): { before: GameItem; after: GameItem } {
  const before = getItem(id, db);
  if (expected && expected !== before.updatedAt) throw new RepoError("conflict", "This item changed somewhere else. Reload to see the latest.");
  const sets: [string, unknown][] = [];
  if (patch.title !== undefined) {
    const t = patch.title.trim().slice(0, 200);
    if (!t) throw new RepoError("invalid", "Give it a name.");
    sets.push(["title", t]);
  }
  if (patch.state !== undefined) {
    sets.push(["state", patch.state]);
    // The completion date is recorded when you mark it done (kept if it was already done).
    sets.push(["done_at", patch.state === "done" ? before.doneAt ?? now() : null]);
  }
  if (patch.optional !== undefined) sets.push(["optional", patch.optional ? 1 : 0]);
  if (patch.spoiler !== undefined) sets.push(["spoiler", patch.spoiler ? 1 : 0]);
  if (patch.note !== undefined) sets.push(["note", patch.note.slice(0, 4000)]);
  if (patch.position !== undefined) sets.push(["position", patch.position]);
  if (patch.runId !== undefined) sets.push(["run_id", patch.runId]);
  if (!sets.length) return { before, after: before };
  db.transaction(() => {
    db.prepare(`UPDATE game_item SET ${sets.map(([k]) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...sets.map(([, v]) => v), now(), id);
    touchMedia(db, before.mediaId);
  })();
  return { before, after: getItem(id, db) };
}

/** Put an item back exactly as it was (undo of an update). */
export function restoreItem(before: GameItem, db = getDb()): GameItem {
  db.prepare(`UPDATE game_item SET title = ?, state = ?, done_at = ?, optional = ?, spoiler = ?, note = ?, position = ?, run_id = ?, updated_at = ? WHERE id = ?`).run(
    before.title, before.state, before.doneAt, before.optional ? 1 : 0, before.spoiler ? 1 : 0, before.note, before.position, before.runId, now(), before.id,
  );
  return getItem(before.id, db);
}

export function deleteItem(id: number, db = getDb()): { undoToken: string | null } {
  const it = getItem(id, db);
  const r = deleteUndoable(db, "game_item", { id }, `${it.kind} "${it.title}"`);
  return { undoToken: r.undoToken ?? null };
}

/** Reorder the items of one kind (bosses, quests…) by id list. Items not listed keep their place after. */
export function reorderItems(mediaId: number, kind: GameItemKind, ids: number[], db = getDb()) {
  db.transaction(() => {
    const st = db.prepare(`UPDATE game_item SET position = ? WHERE id = ? AND media_id = ? AND kind = ?`);
    ids.forEach((id, i) => st.run(i, id, mediaId, kind));
  })();
  return itemsFor(mediaId, { kind }, db);
}

/** Rate/favourite an item (boss, ending, route…) via the shared subject ratings. Your rating only. */
export function rateItem(id: number, rating: number | null, favorite?: boolean, db = getDb()): GameItem {
  const it = getItem(id, db);
  if (rating != null && !(rating >= 0.5 && rating <= 5 && Math.round(rating * 2) === rating * 2)) throw new RepoError("invalid", "Ratings go from 0.5 to 5 in half stars.");
  const t = now();
  db.prepare(`INSERT INTO subject_rating (subject, subject_id, rating, favorite, created_at, updated_at) VALUES ('game_item', ?, ?, ?, ?, ?)
    ON CONFLICT(subject, subject_id) DO UPDATE SET rating = excluded.rating, favorite = ${favorite === undefined ? "subject_rating.favorite" : "excluded.favorite"}, updated_at = excluded.updated_at`).run(
    id, rating, favorite ? 1 : 0, t, t,
  );
  // Append-only opinion history (never back-filled).
  db.prepare(`INSERT INTO rating_history (subject, subject_id, criterion, score, context, recorded_at) VALUES ('game_item', ?, NULL, ?, 'update', ?)`).run(id, rating, t);
  touchMedia(db, it.mediaId);
  return getItem(id, db);
}

/** Your boss ranking: bosses you rated, best first (ties by your manual order). */
export function bossRanking(opts: { mediaId?: number; limit?: number } = {}, db = getDb()) {
  return all<{ id: number; title: string; rating: number | null; media_id: number; game: string; type: string; spoiler: number; state: string }>(
    db,
    `SELECT g.id, g.title, sr.rating, g.media_id, m.title AS game, m.type, g.spoiler, g.state FROM game_item g JOIN media m ON m.id = g.media_id
     JOIN subject_rating sr ON sr.subject = 'game_item' AND sr.subject_id = g.id AND sr.rating IS NOT NULL
     WHERE g.kind = 'boss' ${opts.mediaId ? "AND g.media_id = ?" : ""} ORDER BY sr.rating DESC, g.position LIMIT ?`,
    ...(opts.mediaId ? [opts.mediaId] : []),
    Math.min(opts.limit ?? 50, 500),
  ).map((r) => ({ id: r.id, title: r.title, rating: r.rating, mediaId: r.media_id, game: r.game, href: mediaHref({ id: r.media_id, type: r.type as "game", title: r.game }), spoiler: !!r.spoiler, defeated: r.state === "done" }));
}

// ---- playthrough detail ------------------------------------------------------------------

export interface RunDetail {
  runId: number;
  difficulty: string | null;
  mode: "story" | "main" | "completionist" | "competitive" | "sandbox" | "coop" | "other" | null;
  mainStatus: "not_started" | "in_progress" | "finished" | "abandoned" | null;
  optionalPercent: number | null;
  achievementsDone: number | null;
  achievementsTotal: number | null;
  ending: string | null;
  platform: string | null;
  mods: string;
  updatedAt: string | null;
}
const EMPTY_DETAIL = (runId: number): RunDetail => ({ runId, difficulty: null, mode: null, mainStatus: null, optionalPercent: null, achievementsDone: null, achievementsTotal: null, ending: null, platform: null, mods: "", updatedAt: null });
const DETAIL_COLS = { difficulty: "difficulty", mode: "mode", mainStatus: "main_status", optionalPercent: "optional_percent", achievementsDone: "achievements_done", achievementsTotal: "achievements_total", ending: "ending", platform: "platform", mods: "mods" } as const;

export function runDetail(runId: number, db = getDb()): RunDetail {
  const r = one(db, `SELECT * FROM run_detail WHERE run_id = ?`, runId);
  return r ? (camel(r) as unknown as RunDetail) : EMPTY_DETAIL(runId);
}
export function setRunDetail(runId: number, patch: Partial<Omit<RunDetail, "runId" | "updatedAt">>, db = getDb()): RunDetail {
  const run = one<{ media_id: number }>(db, `SELECT media_id FROM run WHERE id = ?`, runId);
  if (!run) throw new RepoError("not_found", "That playthrough doesn't exist.");
  requireKind(mediaRef(db, run.media_id), gameLike, "Playthrough detail");
  if (patch.achievementsDone != null && patch.achievementsTotal != null && patch.achievementsDone > patch.achievementsTotal) throw new RepoError("invalid", "More achievements done than there are in total.");
  const entries = (Object.entries(patch) as [keyof typeof DETAIL_COLS, unknown][]).filter(([k]) => k in DETAIL_COLS);
  db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO run_detail (run_id, updated_at) VALUES (?, ?)`).run(runId, now());
    if (entries.length) db.prepare(`UPDATE run_detail SET ${entries.map(([k]) => `${DETAIL_COLS[k]} = ?`).join(", ")}, updated_at = ? WHERE run_id = ?`).run(...entries.map(([k, v]) => (k === "mods" ? String(v ?? "") : v)), now(), runId);
    touchMedia(db, run.media_id);
  })();
  return runDetail(runId, db);
}

// ---- templates ---------------------------------------------------------------------------

export function templateOf(mediaId: number, db = getDb()): TrackTemplate | null {
  const t = one<{ t: string | null; s: string | null }>(db, `SELECT track_template t, subtype s FROM media_detail WHERE media_id = ?`, mediaId);
  if (t?.t && (TEMPLATE_KEYS as string[]).includes(t.t)) return t.t as TrackTemplate;
  return t?.s === "visual_novel" ? "visual-novel" : null;
}
export function setTemplate(mediaId: number, template: TrackTemplate | null, db = getDb()) {
  requireKind(mediaRef(db, mediaId), gameLike, "Tracking templates");
  db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO media_detail (media_id, updated_at) VALUES (?, ?)`).run(mediaId, now());
    db.prepare(`UPDATE media_detail SET track_template = ?, updated_at = ? WHERE media_id = ?`).run(template, now(), mediaId);
  })();
  return templateOf(mediaId, db);
}
/** Kinds shown first for a template; every other kind stays available. */
export const templateKinds = (t: TrackTemplate | null): readonly GameItemKind[] => TRACK_TEMPLATES[t ?? "general"].kinds;

// ---- overview ----------------------------------------------------------------------------

export interface GameSummary {
  mediaId: number;
  /** Recorded minutes from sessions only (timers and entries). Never estimated. */
  recordedMin: number;
  /** Recorded minutes from shared sessions (played with a space). */
  sharedMin: number;
  sessions: number;
  runs: number;
  /** The completion you set on the current/latest playthrough, or null. */
  percent: number | null;
  mainStatus: RunDetail["mainStatus"];
  optionalPercent: number | null;
  achievements: { done: number; total: number | null; source: "items" | "counts" | "none" };
  items: Partial<Record<GameItemKind, { done: number; total: number }>>;
  dlc: { done: number; total: number };
  template: TrackTemplate | null;
  platforms: string[];
}

export function gameSummary(mediaId: number, db = getDb()): GameSummary {
  const t = one<{ rec: number; shared: number; n: number }>(db, `SELECT COALESCE(SUM(duration_min), 0) rec, COALESCE(SUM(CASE WHEN space_id IS NOT NULL THEN duration_min END), 0) shared, COUNT(*) n FROM activity_session WHERE media_id = ?`, mediaId)!;
  const runs = all<{ id: number; percent: number | null; outcome: string }>(db, `SELECT id, percent, outcome FROM run WHERE media_id = ? ORDER BY number`, mediaId);
  const cur = [...runs].reverse().find((r) => r.outcome === "active" || r.outcome === "paused") ?? runs.at(-1) ?? null;
  const d = cur ? runDetail(cur.id, db) : null;
  const counts = all<{ kind: GameItemKind; done: number; total: number }>(db, `SELECT kind, SUM(state = 'done') done, COUNT(*) total FROM game_item WHERE media_id = ? GROUP BY kind`, mediaId);
  const items: GameSummary["items"] = {};
  for (const c of counts) items[c.kind] = { done: c.done, total: c.total };
  const achItems = items.achievement;
  const achievements: GameSummary["achievements"] = achItems
    ? { done: achItems.done, total: achItems.total, source: "items" }
    : d?.achievementsDone != null || d?.achievementsTotal != null
      ? { done: d?.achievementsDone ?? 0, total: d?.achievementsTotal ?? null, source: "counts" }
      : { done: 0, total: null, source: "none" };
  const platforms = [
    ...new Set(
      [
        ...all<{ p: string | null }>(db, `SELECT platform p FROM media_access WHERE media_id = ? AND platform IS NOT NULL`, mediaId).map((r) => r.p),
        ...all<{ p: string | null }>(db, `SELECT platform p FROM edition WHERE media_id = ? AND platform IS NOT NULL`, mediaId).map((r) => r.p),
        d?.platform ?? null,
      ].filter((x): x is string => !!x),
    ),
  ];
  return {
    mediaId,
    recordedMin: Math.round(t.rec),
    sharedMin: Math.round(t.shared),
    sessions: t.n,
    runs: runs.length,
    percent: cur?.percent ?? null,
    mainStatus: d?.mainStatus ?? null,
    optionalPercent: d?.optionalPercent ?? null,
    achievements,
    items,
    dlc: items.dlc ?? { done: 0, total: 0 },
    template: templateOf(mediaId, db),
    platforms,
  };
}

export interface GameRow {
  id: number;
  title: string;
  href: string;
  posterUrl: string | null;
  status: string | null;
  rating: number | null;
  recordedMin: number;
  percent: number | null;
  lastPlayed: string | null;
  platform: string | null;
  itemsDone: number;
  itemsTotal: number;
  subtype: string | null;
}

/** The games department list: paginated, filterable. Recorded time only. */
export function listGames(opts: { status?: string; platform?: string; q?: string; sort?: "recent" | "title" | "time" | "rating"; page?: number; pageSize?: number } = {}, db = getDb()): { items: GameRow[]; total: number; page: number; pageSize: number } {
  const pageSize = Math.min(Math.max(opts.pageSize ?? 48, 1), 200);
  const page = Math.max(opts.page ?? 1, 1);
  const where = [`m.type = 'game'`];
  const args: unknown[] = [];
  if (opts.status) (where.push(`r.status = ?`), args.push(opts.status));
  if (opts.q) (where.push(`m.title LIKE ?`), args.push(`%${opts.q.replace(/[%_]/g, "")}%`));
  if (opts.platform) (where.push(`(EXISTS (SELECT 1 FROM media_access a WHERE a.media_id = m.id AND a.platform = ?) OR EXISTS (SELECT 1 FROM edition e WHERE e.media_id = m.id AND e.platform = ?))`), args.push(opts.platform, opts.platform));
  const order = { recent: `last_played DESC NULLS LAST, m.updated_at DESC`, title: `m.title COLLATE NOCASE`, time: `recorded DESC`, rating: `r.rating DESC NULLS LAST, m.title` }[opts.sort ?? "recent"];
  const total = (one<{ n: number }>(db, `SELECT COUNT(*) n FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE ${where.join(" AND ")}`, ...args)?.n) ?? 0;
  const rows = all<Row>(
    db,
    `SELECT m.id, m.title, m.type, m.poster_url, r.status, r.rating, d.subtype,
       (SELECT COALESCE(SUM(s.duration_min), 0) FROM activity_session s WHERE s.media_id = m.id) AS recorded,
       (SELECT MAX(COALESCE(s.ended_at, s.started_at, s.created_at)) FROM activity_session s WHERE s.media_id = m.id) AS last_played,
       (SELECT percent FROM run WHERE media_id = m.id ORDER BY number DESC LIMIT 1) AS percent,
       (SELECT COALESCE(a.platform, e.platform) FROM media_access a LEFT JOIN edition e ON e.id = a.edition_id WHERE a.media_id = m.id AND COALESCE(a.platform, e.platform) IS NOT NULL LIMIT 1) AS platform,
       (SELECT COUNT(*) FROM game_item g WHERE g.media_id = m.id AND g.state = 'done') AS items_done,
       (SELECT COUNT(*) FROM game_item g WHERE g.media_id = m.id) AS items_total
     FROM media m LEFT JOIN review r ON r.media_id = m.id LEFT JOIN media_detail d ON d.media_id = m.id
     WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ...args,
    pageSize,
    (page - 1) * pageSize,
  );
  return {
    total,
    page,
    pageSize,
    items: rows.map((r) => ({
      id: Number(r.id), title: String(r.title), href: mediaHref({ id: Number(r.id), type: "game", title: String(r.title) }), posterUrl: (r.poster_url as string) ?? null,
      status: (r.status as string) ?? null, rating: (r.rating as number) ?? null, recordedMin: Math.round(Number(r.recorded ?? 0)), percent: (r.percent as number) ?? null,
      lastPlayed: (r.last_played as string) ?? null, platform: (r.platform as string) ?? null, itemsDone: Number(r.items_done), itemsTotal: Number(r.items_total), subtype: (r.subtype as string) ?? null,
    })),
  };
}

/** Totals for the games header (recorded time only; estimated time is never mixed in). */
export function gamesOverview(db: DB = getDb()) {
  const r = one<{ n: number; playing: number; done: number; rec: number }>(
    db,
    `SELECT COUNT(*) n, SUM(r.status = 'watching') playing, SUM(r.status = 'completed') done,
       (SELECT COALESCE(SUM(s.duration_min), 0) FROM activity_session s JOIN media mm ON mm.id = s.media_id WHERE mm.type = 'game') rec
     FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.type = 'game'`,
  )!;
  const platforms = all<{ p: string; n: number }>(
    db,
    `SELECT p, COUNT(DISTINCT mid) n FROM (SELECT a.platform p, a.media_id mid FROM media_access a JOIN media m ON m.id = a.media_id WHERE m.type = 'game' AND a.platform IS NOT NULL
      UNION ALL SELECT e.platform, e.media_id FROM edition e JOIN media m ON m.id = e.media_id WHERE m.type = 'game' AND e.platform IS NOT NULL) GROUP BY p ORDER BY n DESC LIMIT 20`,
  );
  return { total: r.n, playing: r.playing ?? 0, finished: r.done ?? 0, recordedMin: Math.round(r.rec), platforms: platforms.map((p) => ({ name: p.p, count: p.n })) };
}
