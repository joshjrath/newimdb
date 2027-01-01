import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import { getWatchlistSelection } from "../../s4/bridge/connections";
import { readFeed, type FeedItem } from "../../s4/bridge/feeds";
import { APP_ID, eosId, EXPORT_RESOURCES, PROTOCOL_VERSION, type CounterpartApp, type ExportResource } from "../../s4/bridge/protocol";
import { researchSuggestions } from "../../s4/bridge/suggestions";
import { listChallenges } from "../../s4/track/challenges";
import { relayAllowed } from "./permissions";
import { approvedResearch } from "./research";

/**
 * Change-log feeds (Sprint 05, owner audit §1.3). A counterpart syncs in two phases:
 *
 *  1. SNAPSHOT  GET /feeds/<r>?mode=snapshot[&cursor=…]
 *     Everything visible now, in stable key order. The first page fixes a snapshot point (the
 *     change-log sequence and the time). The last page says end_of_feed and returns a CHECKPOINT.
 *  2. CHANGES   GET /feeds/<r>?mode=changes&since=<checkpoint>[&cursor=…]   (since=acked → the stored one)
 *     Every record changed after the checkpoint — from the durable change log (bridge_change,
 *     written by noteBridgeChange: edits, removals, reorders, withdrawn approvals) and from records
 *     whose own updated_at moved — resolved to its CURRENT state: an item if still visible, a
 *     tombstone if deleted, removed, withdrawn or no longer shared. So an old record edited today
 *     syncs today, and removals are never lost. The last page returns the next checkpoint.
 *
 *  - next_cursor is a PAGINATION cursor: opaque, bound to this connection and resource, valid for
 *    15 minutes. It is not a checkpoint; never store it.
 *  - checkpoint is DURABLE: store it, and acknowledge it (POST /feeds/<r>/ack) once processed; this
 *    app persists the acknowledged checkpoint (bridge_cursor, snapshot_complete) and shows it.
 *  - An interrupted sync resumes from the last acknowledged checkpoint. Items carry a content
 *    `version`; processing the same (id, version) twice must be a no-op, so overlaps are harmless.
 *  - Snapshot-only resources (interests, recommendations, stats, goals) are small and derived; they
 *    always return the full set with snapshot: true.
 */
export type FeedMode = "snapshot" | "changes";
export interface FeedPageV2 {
  protocol: string;
  resource: ExportResource;
  mode: FeedMode;
  items: (FeedItem & { version: string })[];
  tombstones: { id: string; deleted_at: string }[];
  next_cursor: string | null;
  end_of_feed: boolean;
  checkpoint: string | null;
  snapshot: boolean;
  generated_at: string;
  notice?: string;
}
interface Ctx { db: DB; app: CounterpartApp; connectionId: number; today: string }
interface ResDef {
  /** Visible keys after `after` (in this resource's order), with their items. */
  list(ctx: Ctx, after: string | null, limit: number): [string, FeedItem][];
  /** Current visible items for these keys (missing = not visible → tombstone). */
  resolve(ctx: Ctx, keys: string[]): Map<string, FeedItem>;
  /** Keys whose own timestamps moved within [from, to]. */
  touched?(ctx: Ctx, from: string, to: string): string[];
  /** Change-log resource ids → keys (a reorder expands to the whole list). */
  expand?(ctx: Ctx, resourceId: string, op: string): string[];
  /** External id for a key (for tombstones). */
  idOf(ctx: Ctx, key: string): string;
  notice?: (ctx: Ctx) => string;
}

const cmp = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
const qs = (n: number) => Array(n).fill("?").join(",") || "NULL";
const has = (db: DB, t: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(t);
const item = (id: string, type: string, ts: string | null, data: Record<string, unknown>, basis?: FeedItem["provenance"]["basis"], derivedFrom?: string[]): FeedItem & { derived_from?: string[] } => ({
  id, type, updated_at: ts, data, provenance: { origin_app: APP_ID, authoritative: true, ...(basis ? { basis } : {}), ...(derivedFrom?.length ? { derived_from: derivedFrom } : {}) } as FeedItem["provenance"], lineage: [APP_ID],
});
const title = (r: { media_uid: unknown; media_title: unknown; media_type: unknown }) => ({ id: eosId("title", String(r.media_uid)), title: r.media_title, kind: r.media_type });
const M = `m.uid AS media_uid, m.title AS media_title, m.type AS media_type`;
type R = Record<string, unknown>;
const byKey = (rows: R[], mk: (r: R) => [string, FeedItem]) => new Map(rows.map(mk));
const keysetPage = (all: [string, FeedItem][], after: string | null, limit: number) => all.filter(([k]) => after == null || cmp(k, after) > 0).sort(([a], [b]) => cmp(a, b)).slice(0, limit);

// ---- resources -------------------------------------------------------------------------------
const completionItem = (r: R): [string, FeedItem] => [String(r.k), item(eosId("completion", String(r.k)), "completion", r.ts as string, { title: title(r as never), completed_on: r.watched_on ?? null })];
const completions: ResDef = {
  list: (c, after, limit) => (c.db.prepare(`SELECT m.uid AS k, r.updated_at AS ts, r.watched_on, ${M} FROM review r JOIN media m ON m.id = r.media_id WHERE r.status = 'completed' AND (? IS NULL OR m.uid > ?) ORDER BY m.uid LIMIT ?`).all(after, after, limit) as R[]).map(completionItem),
  resolve: (c, keys) => byKey(c.db.prepare(`SELECT m.uid AS k, r.updated_at AS ts, r.watched_on, ${M} FROM review r JOIN media m ON m.id = r.media_id WHERE r.status = 'completed' AND m.uid IN (${qs(keys.length)})`).all(...keys) as R[], completionItem),
  // Either the review moved, or the title itself was corrected (e.g. renamed) — an old record edited today syncs today.
  touched: (c, from, to) => (c.db.prepare(`SELECT m.uid AS k FROM review r JOIN media m ON m.id = r.media_id WHERE (r.updated_at >= ? AND r.updated_at <= ?) OR (m.updated_at >= ? AND m.updated_at <= ?)`).all(from, to, from, to) as R[]).map((r) => String(r.k)),
  idOf: (_c, k) => eosId("completion", k),
};

const ACT = (where: string) => `SELECT * FROM (
  SELECT 's:' || s.uid AS k, s.updated_at AS ts, s.kind, s.started_at, s.ended_at, s.duration_min, ${M} FROM activity_session s JOIN media m ON m.id = s.media_id WHERE (s.space_id IS NULL OR s.also_personal = 1)
  UNION ALL
  SELECT 'w:' || w.id AS k, w.created_at AS ts, 'watch', w.watched_on, NULL, NULL, ${M} FROM watch_log w JOIN media m ON m.id = w.media_id) ${where}`;
const activityItem = (r: R): [string, FeedItem] => [String(r.k), item(eosId("activity", String(r.k)), "activity", r.ts as string, { title: title(r as never), kind: r.kind, started: r.started_at, ended: r.ended_at ?? null, minutes: r.duration_min ?? null }, r.duration_min != null ? "recorded" : undefined)];
const activity: ResDef = {
  list: (c, after, limit) => keysetPage((c.db.prepare(ACT("")).all() as R[]).map(activityItem), after, limit),
  resolve: (c, keys) => byKey(c.db.prepare(ACT(`WHERE k IN (${qs(keys.length)})`)).all(...keys) as R[], activityItem),
  touched: (c, from, to) => [
    ...(c.db.prepare(`SELECT 's:' || uid AS k FROM activity_session WHERE updated_at >= ? AND updated_at <= ?`).all(from, to) as R[]),
    ...(c.db.prepare(`SELECT 'w:' || id AS k FROM watch_log WHERE created_at >= ? AND created_at <= ?`).all(from, to) as R[]),
  ].map((r) => String(r.k)),
  expand: (_c, id) => [id],
  idOf: (_c, k) => eosId("activity", k),
};

const TIME = `SELECT substr(started_at, 1, 10) AS k, MAX(updated_at) AS ts, ROUND(SUM(duration_min), 1) AS minutes, COUNT(*) AS sessions FROM activity_session WHERE duration_min IS NOT NULL AND (space_id IS NULL OR also_personal = 1)`;
const timeItem = (r: R): [string, FeedItem] => [String(r.k), item(eosId("time", String(r.k)), "recorded_time", r.ts as string, { day: r.k, minutes: r.minutes, sessions: r.sessions }, "recorded")];
const time: ResDef = {
  list: (c, after, limit) => (c.db.prepare(`${TIME} AND (? IS NULL OR substr(started_at, 1, 10) > ?) GROUP BY k ORDER BY k LIMIT ?`).all(after, after, limit) as R[]).map(timeItem),
  resolve: (c, keys) => byKey(c.db.prepare(`${TIME} AND substr(started_at, 1, 10) IN (${qs(keys.length)}) GROUP BY k`).all(...keys) as R[], timeItem),
  touched: (c, from, to) => (c.db.prepare(`SELECT DISTINCT substr(started_at, 1, 10) AS k FROM activity_session WHERE updated_at >= ? AND updated_at <= ?`).all(from, to) as R[]).map((r) => String(r.k)),
  idOf: (_c, k) => eosId("time", k),
  notice: () => "Recorded time only (timers and logged durations, by UTC day). Estimated runtimes are never included.",
};

function watchRows(c: Ctx, keys?: string[]): R[] {
  const sel = getWatchlistSelection(c.connectionId, c.db);
  if (!sel.queue && !sel.lists.length) return [];
  const lists = sel.lists.length ? sel.lists : [-1];
  const rows = c.db.prepare(`SELECT * FROM (
    SELECT 'q:' || m.uid AS k, q.updated_at AS ts, 'queue' AS list, q.lane, q.position, ${M} FROM queue_item q JOIN media m ON m.id = q.media_id WHERE ? = 1 AND q.space_id IS NULL
    UNION ALL
    SELECT 'l:' || l.id || ':' || m.uid AS k, COALESCE(l.updated_at, li.added_at) AS ts, l.name, NULL, li.position, ${M} FROM list_item li JOIN list l ON l.id = li.list_id JOIN media m ON m.id = li.media_id WHERE l.id IN (${qs(lists.length)}))
    ${keys ? `WHERE k IN (${qs(keys.length)})` : ""}`).all(sel.queue ? 1 : 0, ...lists, ...(keys ?? [])) as R[];
  return rows;
}
const watchItem = (r: R): [string, FeedItem] => [String(r.k), item(eosId("watchlist", String(r.k)), "watchlist_item", r.ts as string, { title: title(r as never), list: r.list, lane: r.lane ?? null, position: r.position })];
/** Only keys of watchlists currently shared with this connection (a tombstone must never reveal an unshared list). */
function selectedKey(c: Ctx, k: string) {
  const sel = getWatchlistSelection(c.connectionId, c.db);
  const m = /^l:(\d+):/.exec(k);
  return k.startsWith("q:") ? sel.queue : m ? sel.lists.includes(Number(m[1])) : false;
}
const watchlist: ResDef = {
  list: (c, after, limit) => keysetPage(watchRows(c).map(watchItem), after, limit),
  resolve: (c, keys) => new Map(watchRows(c, keys).map(watchItem)),
  touched: (c, from, to) => [
    ...(c.db.prepare(`SELECT 'q:' || m.uid AS k FROM queue_item q JOIN media m ON m.id = q.media_id WHERE q.space_id IS NULL AND ((q.updated_at >= ? AND q.updated_at <= ?) OR (m.updated_at >= ? AND m.updated_at <= ?))`).all(from, to, from, to) as R[]),
    // Adding to or reordering a list touches list.updated_at.
    ...(c.db.prepare(`SELECT 'l:' || li.list_id || ':' || m.uid AS k FROM list_item li JOIN list l ON l.id = li.list_id JOIN media m ON m.id = li.media_id WHERE l.updated_at >= ? AND l.updated_at <= ?`).all(from, to) as R[]),
  ].map((r) => String(r.k)).filter((k) => selectedKey(c, k)),
  // Change-log ids (see hooks.ts): queue:<mediaUid>, list:<listId>:<mediaUid>, queue (reorder), list:<listId> (reorder),
  // sel:<connectionUid>:<key> (this connection stopped seeing that item because you changed its selection).
  expand: (c, id) => {
    let m: RegExpExecArray | null;
    if ((m = /^sel:([0-9a-f-]{36}):(.+)$/.exec(id))) return m[1] === connUid(c.db, c.connectionId) ? [m[2]] : [];
    let keys: string[] = [];
    if ((m = /^queue:(.+)$/.exec(id))) keys = [`q:${m[1]}`];
    else if ((m = /^list:(\d+):(.+)$/.exec(id))) keys = [`l:${m[1]}:${m[2]}`];
    else if (id === "queue") keys = (c.db.prepare(`SELECT 'q:' || m.uid AS k FROM queue_item q JOIN media m ON m.id = q.media_id WHERE q.space_id IS NULL`).all() as R[]).map((r) => String(r.k));
    else if ((m = /^list:(\d+)$/.exec(id))) keys = (c.db.prepare(`SELECT 'l:' || li.list_id || ':' || m.uid AS k FROM list_item li JOIN media m ON m.id = li.media_id WHERE li.list_id = ?`).all(Number(m[1])) as R[]).map((r) => String(r.k));
    return keys.filter((k) => selectedKey(c, k));
  },
  idOf: (_c, k) => eosId("watchlist", k),
};

const MEM = `SELECT uid AS k, id, updated_at AS ts, title, body, kind, date_precision, on_day, to_day FROM memory WHERE share_ash = 1`;
const memItem = (c: Ctx) => (r: R): [string, FeedItem] => {
  const titles = (c.db.prepare(`SELECT m.uid, m.title, m.type FROM memory_link l JOIN media m ON m.id = l.subject_id WHERE l.memory_id = ? AND l.subject = 'media'`).all(r.id) as { uid: string; title: string; type: string }[]).map((t) => ({ id: eosId("title", t.uid), title: t.title, kind: t.type }));
  return [String(r.k), item(eosId("memory", String(r.k)), "memory", r.ts as string, { title: r.title, body: r.body, kind: r.kind, date_precision: r.date_precision, on_day: r.on_day ?? null, to_day: r.to_day ?? null, titles })];
};
const memories: ResDef = {
  list: (c, after, limit) => (has(c.db, "memory") ? (c.db.prepare(`${MEM} AND (? IS NULL OR uid > ?) ORDER BY uid LIMIT ?`).all(after, after, limit) as R[]).map(memItem(c)) : []),
  resolve: (c, keys) => (has(c.db, "memory") ? byKey(c.db.prepare(`${MEM} AND uid IN (${qs(keys.length)})`).all(...keys) as R[], memItem(c)) : new Map()),
  touched: (c, from, to) => (has(c.db, "memory") ? (c.db.prepare(`SELECT uid AS k FROM memory WHERE (updated_at >= ? AND updated_at <= ?) OR id IN (${RESTORED})`).all(from, to, "memory", from, to) as R[]).map((r) => String(r.k)) : []),
  expand: (_c, id) => [id.replace(/^eos:memory:/, "")],
  idOf: (_c, k) => eosId("memory", k),
  notice: () => "Only memories you approved for Ash HQ. No places, no people.",
};

// Journal excerpts: ONLY the approved excerpt text, its date and linked titles. Never the entry's title, body, moods or attachments.
/**
 * Rows brought back from Recently Deleted. An exact restore keeps the original timestamps and
 * emits no change-log row, so the restore time (undo_entry.restored_at) counts as a change: a
 * restored approved excerpt or shared memory reappears in the next changes page. Params: entity, from, to.
 */
/** The uid of a row that is now in Recently Deleted (its exact snapshot is kept in undo_entry), so its tombstone carries the same stable id. */
function deletedUid(db: DB, table: string, id: number): string | undefined {
  const rows = db.prepare(`SELECT snapshot FROM undo_entry WHERE entity = ? AND entity_id = ? ORDER BY created_at DESC LIMIT 3`).all(table, id) as { snapshot: string }[];
  for (const r of rows) {
    try {
      const snap = JSON.parse(r.snapshot) as { rows?: { table?: string; row?: Record<string, unknown> }[] };
      const hit = snap.rows?.find((x) => x.table === table && x.row?.id === id);
      if (typeof hit?.row?.uid === "string") return hit.row.uid;
    } catch {
      /* not a snapshot we understand */
    }
  }
  return undefined;
}
const RESTORED = `SELECT entity_id FROM undo_entry WHERE entity = ? AND entity_id IS NOT NULL AND restored_at >= ? AND restored_at <= ?`;
const JX = `SELECT id, uid, share_excerpt, share_approved_at, entry_date, date_precision, updated_at FROM journal_entry WHERE share_approved_at IS NOT NULL AND TRIM(COALESCE(share_excerpt, '')) <> '' AND deleted_at IS NULL`;
const jxItem = (c: Ctx) => (r: R): [string, FeedItem] => {
  const titles = has(c.db, "journal_link") ? (c.db.prepare(`SELECT m.uid, m.title, m.type FROM journal_link l JOIN media m ON m.id = l.subject_id WHERE l.entry_id = ? AND l.subject = 'media'`).all(r.id) as { uid: string; title: string; type: string }[]).map((t) => ({ id: eosId("title", t.uid), title: t.title, kind: t.type })) : [];
  const ts = [r.updated_at, r.share_approved_at].filter(Boolean).sort().at(-1) as string;
  return [String(r.id), item(eosId("journal_excerpt", String(r.uid)), "journal_excerpt", ts, { excerpt: r.share_excerpt, entry_date: r.entry_date ?? null, date_precision: r.date_precision, approved_at: r.share_approved_at, titles })];
};
const journal_excerpt: ResDef = {
  list: (c, after, limit) => (has(c.db, "journal_entry") ? (c.db.prepare(`${JX} AND (? IS NULL OR id > CAST(? AS INTEGER)) ORDER BY id LIMIT ?`).all(after, after, limit) as R[]).map(jxItem(c)) : []),
  resolve: (c, keys) => (has(c.db, "journal_entry") ? byKey(c.db.prepare(`${JX} AND id IN (${qs(keys.length)})`).all(...keys.map(Number)) as R[], jxItem(c)) : new Map()),
  touched: (c, from, to) => (has(c.db, "journal_entry") ? (c.db.prepare(`SELECT id AS k FROM journal_entry WHERE (updated_at >= ? AND updated_at <= ?) OR (share_approved_at >= ? AND share_approved_at <= ?) OR id IN (${RESTORED})`).all(from, to, from, to, "journal_entry", from, to) as R[]).map((r) => String(r.k)) : []),
  expand: (_c, id) => (/^\d+$/.test(id) ? [id] : []),
  idOf: (c, k) => {
    const u = has(c.db, "journal_entry") ? (c.db.prepare(`SELECT uid FROM journal_entry WHERE id = ?`).get(Number(k)) as { uid: string } | undefined)?.uid : undefined;
    return eosId("journal_excerpt", u ?? deletedUid(c.db, "journal_entry", Number(k)) ?? `row-${k}`);
  },
  notice: () => "Only excerpts you explicitly approved for Ash HQ. Entries themselves are never shared.",
};

const REL = `SELECT e.uid AS k, e.updated_at AS ts, e.kind, e.title AS event_title, e.date, e.precision, e.status, ${M} FROM release_event e JOIN media m ON m.id = e.media_id WHERE e.status <> 'cancelled' AND (e.date IS NULL OR e.date >= ?)`;
const relItem = (r: R): [string, FeedItem] => [String(r.k), item(eosId("release", String(r.k)), "release", r.ts as string, { title: title(r as never), event: r.event_title, kind: r.kind, date: r.date ?? null, precision: r.precision, status: r.status })];
const releases: ResDef = {
  list: (c, after, limit) => (c.db.prepare(`${REL} AND (? IS NULL OR e.uid > ?) ORDER BY e.uid LIMIT ?`).all(c.today, after, after, limit) as R[]).map(relItem),
  resolve: (c, keys) => byKey(c.db.prepare(`${REL} AND e.uid IN (${qs(keys.length)})`).all(c.today, ...keys) as R[], relItem),
  touched: (c, from, to) => (c.db.prepare(`SELECT e.uid AS k FROM release_event e JOIN media m ON m.id = e.media_id WHERE (e.updated_at >= ? AND e.updated_at <= ?) OR (m.updated_at >= ? AND m.updated_at <= ?)`).all(from, to, from, to) as R[]).map((r) => String(r.k)),
  idOf: (_c, k) => eosId("release", k),
  notice: () => "Dates carry their precision; 'tba' and month/year precision are never turned into exact days.",
};

const FR = (c: Ctx) =>
  c.app === "specular_hq"
    ? `SELECT f.uid AS k, f.updated_at AS ts, f.name, f.kind, (SELECT COUNT(*) FROM franchise_member fm WHERE fm.franchise_id = f.id) AS titles FROM franchise f WHERE EXISTS (SELECT 1 FROM wiki_note w WHERE w.business_relevant = 1 AND w.subject = 'franchise' AND w.subject_id = f.id)`
    : `SELECT f.uid AS k, f.updated_at AS ts, f.name, f.kind, (SELECT COUNT(*) FROM franchise_member fm WHERE fm.franchise_id = f.id) AS titles FROM franchise f WHERE f.rating >= 4`;
const frItem = (c: Ctx) => (r: R): [string, FeedItem] => [String(r.k), item(eosId("franchise", String(r.k)), c.app === "specular_hq" ? "business_franchise_interest" : "favourite_franchise", r.ts as string, { name: r.name, kind: r.kind, titles: r.titles })];
const franchises: ResDef = {
  list: (c, after, limit) => (c.app === "specular_hq" && !has(c.db, "wiki_note") ? [] : (c.db.prepare(`${FR(c)} AND (? IS NULL OR f.uid > ?) ORDER BY f.uid LIMIT ?`).all(after, after, limit) as R[]).map(frItem(c))),
  resolve: (c, keys) => (c.app === "specular_hq" && !has(c.db, "wiki_note") ? new Map() : byKey(c.db.prepare(`${FR(c)} AND f.uid IN (${qs(keys.length)})`).all(...keys) as R[], frItem(c))),
  touched: (c, from, to) => [
    ...(c.db.prepare(`SELECT uid AS k FROM franchise WHERE updated_at >= ? AND updated_at <= ?`).all(from, to) as R[]),
    ...(has(c.db, "wiki_note") ? (c.db.prepare(`SELECT f.uid AS k FROM wiki_note w JOIN franchise f ON f.id = w.subject_id WHERE w.subject = 'franchise' AND w.updated_at >= ? AND w.updated_at <= ?`).all(from, to) as R[]) : []),
  ].map((r) => String(r.k)),
  idOf: (_c, k) => eosId("franchise", k),
  notice: (c) => (c.app === "specular_hq" ? "Franchises you linked to research notes flagged as business-relevant. Enjoyment data is not included." : "Franchises you rated 4★ or higher."),
};

// Research (Specular HQ): flagged notes + research you explicitly approved (incremental) + derived suggestions (snapshot only).
function researchVisible(c: Ctx, keys?: string[]): [string, FeedItem][] {
  const out: [string, FeedItem][] = [];
  const want = keys ? new Set(keys) : null;
  if (has(c.db, "wiki_note")) {
    const notes = c.db.prepare(`SELECT 'note:' || uid AS k, updated_at AS ts, title, body, kind, verification, tags FROM wiki_note WHERE business_relevant = 1`).all() as R[];
    for (const r of notes) if (!want || want.has(String(r.k))) out.push([String(r.k), item(eosId("wiki", String(r.k).slice(5)), "research_note", r.ts as string, { title: r.title, body: r.body, kind: r.kind, verification: r.verification, tags: safeJson(r.tags) })]);
  }
  for (const a of approvedResearch(c.db)) {
    const k = `approved:${a.key}`;
    if (!want || want.has(k)) out.push([k, item(eosId("research", a.key), "approved_research", a.approvedAt, { franchise: a.franchise, title: a.title, release: a.release, precision: a.precision, note: a.note, assignment: null, deadline: null, schedule: null, action: "none" }, "derived", a.derivedFrom)]);
  }
  return out;
}
const research: ResDef = {
  list: (c, after, limit) => {
    const base = researchVisible(c);
    const now = nowIso();
    if (!after) for (const s of researchSuggestions(c.db)) base.push([`suggestion:${s.key}`, item(eosId("suggestion", s.key), "research_suggestion", now, { ...s, assignment: null, action: "none" }, "derived", s.why.includes("Specular HQ") ? ["specular_hq"] : undefined)]);
    return keysetPage(base, after, limit);
  },
  resolve: (c, keys) => new Map(researchVisible(c, keys)),
  touched: (c, from, to) => (has(c.db, "wiki_note") ? (c.db.prepare(`SELECT 'note:' || uid AS k FROM wiki_note WHERE updated_at >= ? AND updated_at <= ?`).all(from, to) as R[]).map((r) => String(r.k)) : []),
  expand: (_c, id) => [id.replace(/^eos:research:/, "approved:")],
  idOf: (_c, k) => (k.startsWith("note:") ? eosId("wiki", k.slice(5)) : k.startsWith("approved:") ? eosId("research", k.slice(9)) : eosId("suggestion", k.replace(/^suggestion:/, ""))),
  notice: () => "Research material you flagged or approved, plus suggestions. Nothing here is an assignment, a deadline or a schedule.",
};
const safeJson = (s: unknown) => {
  try {
    return JSON.parse(String(s ?? "[]"));
  } catch {
    return [];
  }
};

const INCREMENTAL: Partial<Record<ExportResource, ResDef>> = { completions, activity, time, watchlist, memories, journal_excerpt, releases, franchises, research };
export const SNAPSHOT_ONLY: readonly ExportResource[] = ["interests", "recommendations", "stats", "goals"];

// ---- cursors and checkpoints -----------------------------------------------------------------
const CURSOR_TTL_MS = 15 * 60_000;
function mac(connUid: string, s: string) {
  return crypto.createHmac("sha256", crypto.createHash("sha256").update(`bridge-cursor:${connUid}`).digest()).update(s).digest("hex").slice(0, 24);
}
const connUid = (db: DB, id: number) => (db.prepare(`SELECT uid FROM bridge_connection WHERE id = ?`).get(id) as { uid: string } | undefined)?.uid ?? "";
const bad = (m: string, status = 400) => Object.assign(new Error(m), { status });

export interface Checkpoint { seq: number; at: string }
export function encodeCheckpoint(db: DB, connectionId: number, resource: string, cp: Checkpoint): string {
  const body = `${resource}.${cp.seq}.${Date.parse(cp.at)}`;
  return `cp1.${cp.seq}.${Date.parse(cp.at)}.${mac(connUid(db, connectionId), body)}`;
}
export function decodeCheckpoint(db: DB, connectionId: number, resource: string, s: string): Checkpoint {
  const m = /^cp1\.(\d{1,15})\.(\d{10,15})\.([0-9a-f]{24})$/.exec(s);
  if (!m || mac(connUid(db, connectionId), `${resource}.${m[1]}.${m[2]}`) !== m[3]) throw bad("Invalid checkpoint (it belongs to another connection or resource, or was altered).");
  return { seq: Number(m[1]), at: new Date(Number(m[2])).toISOString() };
}
interface PageCursor { m: FeedMode; a: string | null; s: number; t: string; f?: number; g?: string; e: number }
function encodeCursor(db: DB, connectionId: number, resource: string, c: PageCursor) {
  const b = Buffer.from(JSON.stringify(c)).toString("base64url");
  return `${b}.${mac(connUid(db, connectionId), `${resource}.${b}`)}`;
}
function decodeCursor(db: DB, connectionId: number, resource: string, s: string, now: number): PageCursor {
  const [b, sig] = s.split(".");
  if (!b || !sig || mac(connUid(db, connectionId), `${resource}.${b}`) !== sig) throw bad("Invalid cursor.");
  let c: PageCursor;
  try {
    c = JSON.parse(Buffer.from(b, "base64url").toString("utf8")) as PageCursor;
  } catch {
    throw bad("Invalid cursor.");
  }
  if (typeof c.e !== "number" || c.e < now) throw bad("This page cursor has expired (they last 15 minutes). Resume from your last checkpoint.", 410);
  return c;
}
const maxSeq = (db: DB) => (db.prepare(`SELECT COALESCE(MAX(seq), 0) n FROM bridge_change`).get() as { n: number }).n;

/** The checkpoint this connection last acknowledged for a resource (durable). */
export function acknowledgedCheckpoint(db: DB, connectionId: number, resource: string): { checkpoint: string; snapshotComplete: boolean; at: string } | null {
  const r = db.prepare(`SELECT cursor, snapshot_complete, updated_at FROM bridge_cursor WHERE connection_id = ? AND stream = ?`).get(connectionId, `feed:${resource}`) as { cursor: string; snapshot_complete: number; updated_at: string } | undefined;
  return r ? { checkpoint: r.cursor, snapshotComplete: !!r.snapshot_complete, at: r.updated_at } : null;
}

/** Persist an acknowledged checkpoint. Only moves forward. */
export function acknowledgeCheckpoint(db: DB, connectionId: number, resource: string, checkpoint: string) {
  const cp = decodeCheckpoint(db, connectionId, resource, checkpoint);
  const cur = acknowledgedCheckpoint(db, connectionId, resource);
  if (cur) {
    const prev = decodeCheckpoint(db, connectionId, resource, cur.checkpoint);
    if (cp.seq < prev.seq || (cp.seq === prev.seq && cp.at < prev.at)) return { acknowledged: false, reason: "older than the checkpoint already acknowledged", checkpoint: cur.checkpoint };
  }
  const now = nowIso();
  db.prepare(`INSERT INTO bridge_cursor (connection_id, stream, cursor, updated_at, snapshot_complete) VALUES (?,?,?,?,1) ON CONFLICT(connection_id, stream) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at, snapshot_complete = 1`).run(connectionId, `feed:${resource}`, checkpoint, now);
  db.prepare(`UPDATE bridge_connection SET last_sync_at = ? WHERE id = ?`).run(now, connectionId);
  return { acknowledged: true, checkpoint };
}

const SKEW_MS = 2000;
/**
 * One page of a change-log feed. Throws {status} errors (400 invalid, 404 unknown, 409 no
 * checkpoint, 410 cursor expired).
 */
export function readFeedV2(resource: ExportResource, opts: { app: CounterpartApp; connectionId: number; mode: FeedMode; cursor?: string | null; since?: string | null; limit?: number; now?: number }, db: DB = getDb()): FeedPageV2 {
  if (!(resource in EXPORT_RESOURCES)) throw bad("Unknown resource.", 404);
  const now = opts.now ?? Date.now();
  const nowS = new Date(now).toISOString();
  const limit = Math.min(200, Math.max(1, opts.limit ?? 100));
  const ctx: Ctx = { db, app: opts.app, connectionId: opts.connectionId, today: nowS.slice(0, 10) };
  const page: FeedPageV2 = { protocol: PROTOCOL_VERSION, resource, mode: opts.mode, items: [], tombstones: [], next_cursor: null, end_of_feed: true, checkpoint: null, snapshot: false, generated_at: nowS };
  const finish = (items: FeedItem[]) => (page.items = items.filter((i) => relayAllowed(opts.app, i.lineage, (i.provenance as { derived_from?: string[] }).derived_from ?? [])).map((i) => ({ ...i, version: crypto.createHash("sha256").update(JSON.stringify(i.data)).digest("hex").slice(0, 16) })));

  if (SNAPSHOT_ONLY.includes(resource)) {
    page.snapshot = true;
    if (resource === "goals") {
      const { active } = listChallenges(db);
      finish(active.map((g) => item(eosId("goal", String(g.id)), "goal", nowS, { title: g.title, metric: g.metric, target: g.target, current: g.current, window: g.window.label }, "recorded")));
      page.notice = "Your active goals and challenges (progress from recorded activity only).";
    } else {
      const legacy = readFeed(resource, { app: opts.app, connectionId: opts.connectionId, limit: 200 }, db);
      finish(legacy.items);
      page.notice = legacy.notice;
    }
    return page;
  }
  const def = INCREMENTAL[resource]!;
  page.notice = def.notice?.(ctx);
  const cur = opts.cursor ? decodeCursor(db, opts.connectionId, resource, opts.cursor, now) : null;
  if (cur && cur.m !== opts.mode) throw bad("This cursor belongs to a different mode.");

  if (opts.mode === "snapshot") {
    const point = cur ? { s: cur.s, t: cur.t } : { s: maxSeq(db), t: nowS };
    const rows = def.list(ctx, cur?.a ?? null, limit + 1);
    const more = rows.length > limit;
    const slice = rows.slice(0, limit);
    finish(slice.map(([, i]) => i));
    page.snapshot = true;
    if (more) {
      page.end_of_feed = false;
      page.next_cursor = encodeCursor(db, opts.connectionId, resource, { m: "snapshot", a: slice[slice.length - 1][0], s: point.s, t: point.t, e: now + CURSOR_TTL_MS });
    } else page.checkpoint = encodeCheckpoint(db, opts.connectionId, resource, { seq: point.s, at: point.t });
    return page;
  }

  // changes
  let since: Checkpoint;
  let upto: { s: number; t: string };
  if (cur) {
    since = { seq: cur.f ?? 0, at: cur.g ?? nowS };
    upto = { s: cur.s, t: cur.t };
  } else {
    let token = opts.since ?? null;
    if (!token || token === "acked") {
      const a = acknowledgedCheckpoint(db, opts.connectionId, resource);
      if (!a) throw bad("No checkpoint yet: take a snapshot first (mode=snapshot), then acknowledge its checkpoint.", 409);
      token = a.checkpoint;
    }
    since = decodeCheckpoint(db, opts.connectionId, resource, token);
    upto = { s: maxSeq(db), t: nowS };
  }
  const keys = new Set<string>();
  const changes = db.prepare(`SELECT resource_id, op FROM bridge_change WHERE resource = ? AND seq > ? AND seq <= ? ORDER BY seq`).all(resource, since.seq, upto.s) as { resource_id: string; op: string }[];
  for (const ch of changes) for (const k of def.expand ? def.expand(ctx, ch.resource_id, ch.op) : [ch.resource_id]) keys.add(k);
  if (def.touched) for (const k of def.touched(ctx, new Date(Date.parse(since.at) - SKEW_MS).toISOString(), upto.t)) keys.add(k);
  const ordered = [...keys].sort(cmp).filter((k) => !cur?.a || cmp(k, cur.a) > 0);
  const slice = ordered.slice(0, limit);
  const visible = slice.length ? def.resolve(ctx, slice) : new Map<string, FeedItem>();
  finish(slice.filter((k) => visible.has(k)).map((k) => visible.get(k)!));
  page.tombstones = slice.filter((k) => !visible.has(k)).map((k) => ({ id: def.idOf(ctx, k), deleted_at: nowS }));
  if (ordered.length > limit) {
    page.end_of_feed = false;
    page.next_cursor = encodeCursor(db, opts.connectionId, resource, { m: "changes", a: slice[slice.length - 1], s: upto.s, t: upto.t, f: since.seq, g: since.at, e: now + CURSOR_TTL_MS });
  } else page.checkpoint = encodeCheckpoint(db, opts.connectionId, resource, { seq: upto.s, at: upto.t });
  return page;
}
