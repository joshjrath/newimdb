import { getDb, type DB } from "../../db";
import { getWatchlistSelection } from "./connections";
import { APP_ID, eosId, EXPORT_RESOURCES, PROTOCOL_VERSION, type CounterpartApp, type ExportResource } from "./protocol";
import { researchSuggestions } from "./suggestions";

/**
 * Read-only export feeds. Fixed resources only (no arbitrary queries), minimal fields, cursor
 * pagination. Never included: private reviews and review text, ratings, notes, wiki notes you
 * haven't flagged, who you watched with / shared spaces, places, people, credentials.
 */
export interface FeedItem {
  id: string;
  type: string;
  updated_at: string | null;
  data: Record<string, unknown>;
  provenance: { origin_app: typeof APP_ID; authoritative: true; basis?: "recorded" | "estimated" | "planned" | "derived" };
  lineage: string[];
}
export interface FeedPage {
  protocol: string;
  resource: ExportResource;
  items: FeedItem[];
  tombstones: { id: string; deleted_at: string }[];
  next_cursor: string | null;
  snapshot: boolean;
  generated_at: string;
  notice?: string;
}

const enc = (c: { t: string; k: string }) => Buffer.from(JSON.stringify(c)).toString("base64url");
function dec(c: string | null | undefined): { t: string; k: string } | null {
  if (!c) return null;
  try {
    const o = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as { t?: unknown; k?: unknown };
    if (typeof o.t === "string" && typeof o.k === "string" && o.t.length < 40 && o.k.length < 200) return { t: o.t, k: o.k };
  } catch {}
  throw Object.assign(new Error("Invalid cursor."), { status: 400 });
}

type Row = Record<string, unknown> & { ts: string; k: string };
const title = (r: Row) => ({ id: eosId("title", String(r.media_uid)), title: r.media_title, kind: r.media_type });

/** Keyset-paged query over (ts, k). `sql` must select ts and k; it is wrapped, never interpolated with input. */
function paged(db: DB, sql: string, args: unknown[], cursor: { t: string; k: string } | null, limit: number): { rows: Row[]; next: string | null } {
  const rows = db.prepare(`SELECT * FROM (${sql}) WHERE ts IS NOT NULL AND (? IS NULL OR ts > ? OR (ts = ? AND k > ?)) ORDER BY ts, k LIMIT ?`).all(...(args as never[]), cursor?.t ?? null, cursor?.t ?? null, cursor?.t ?? null, cursor?.k ?? null, limit + 1) as Row[];
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  return { rows: page, next: more ? enc({ t: page[page.length - 1].ts, k: page[page.length - 1].k }) : null };
}

const base = (id: string, type: string, ts: string | null, data: Record<string, unknown>, basis?: FeedItem["provenance"]["basis"]): FeedItem => ({
  id, type, updated_at: ts, data, provenance: { origin_app: APP_ID, authoritative: true, ...(basis ? { basis } : {}) }, lineage: [APP_ID],
});

export function readFeed(resource: ExportResource, opts: { app: CounterpartApp; connectionId: number; cursor?: string | null; limit?: number }, db: DB = getDb()): FeedPage {
  if (!(resource in EXPORT_RESOURCES)) throw Object.assign(new Error("Unknown resource."), { status: 404 });
  const limit = Math.min(200, Math.max(1, opts.limit ?? 100));
  const cursor = dec(opts.cursor);
  const now = new Date().toISOString();
  const out: FeedPage = { protocol: PROTOCOL_VERSION, resource, items: [], tombstones: [], next_cursor: null, snapshot: false, generated_at: now };
  const has = (t: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(t);
  const M = `m.uid AS media_uid, m.title AS media_title, m.type AS media_type`;
  switch (resource) {
    case "activity": {
      // Personal sessions only (shared-space sessions count only if you also logged them as yours), without notes.
      const p = paged(db, `
        SELECT s.updated_at AS ts, 's:' || s.uid AS k, s.uid, s.kind, s.started_at, s.ended_at, s.duration_min, s.unit, ${M} FROM activity_session s JOIN media m ON m.id = s.media_id WHERE s.space_id IS NULL OR s.also_personal = 1
        UNION ALL
        SELECT w.created_at AS ts, 'w:' || w.id AS k, NULL, 'watch', w.watched_on, NULL, NULL, NULL, ${M} FROM watch_log w JOIN media m ON m.id = w.media_id`, [], cursor, limit);
      out.items = p.rows.map((r) => base(eosId("activity", r.k), "activity", r.ts, { title: title(r), kind: r.kind, started: r.started_at, ended: r.ended_at, minutes: r.duration_min ?? null }, r.duration_min != null ? "recorded" : undefined));
      out.next_cursor = p.next;
      break;
    }
    case "time": {
      const p = paged(db, `SELECT substr(started_at, 1, 10) AS ts, substr(started_at, 1, 10) AS k, ROUND(SUM(duration_min), 1) AS minutes, COUNT(*) AS sessions FROM activity_session WHERE duration_min IS NOT NULL AND (space_id IS NULL OR also_personal = 1) GROUP BY substr(started_at, 1, 10)`, [], cursor, limit);
      out.items = p.rows.map((r) => base(eosId("time", r.k), "recorded_time", r.ts, { day: r.k, minutes: r.minutes, sessions: r.sessions }, "recorded"));
      out.next_cursor = p.next;
      out.notice = "Recorded time only (timers and logged durations, by UTC day). Estimated runtimes are never included.";
      break;
    }
    case "completions": {
      const p = paged(db, `SELECT r.updated_at AS ts, m.uid AS k, r.watched_on, ${M} FROM review r JOIN media m ON m.id = r.media_id WHERE r.status = 'completed'`, [], cursor, limit);
      out.items = p.rows.map((r) => base(eosId("completion", r.k), "completion", r.ts, { title: title(r), completed_on: r.watched_on ?? null }));
      out.next_cursor = p.next;
      break;
    }
    case "watchlist": {
      const sel = getWatchlistSelection(opts.connectionId, db);
      if (!sel.queue && !sel.lists.length) {
        out.notice = "No watchlists are selected for this connection.";
        break;
      }
      const lists = sel.lists.length ? sel.lists : [-1];
      const p = paged(db, `
        SELECT q.updated_at AS ts, 'q:' || m.uid AS k, 'queue' AS list, q.lane, q.position, ${M} FROM queue_item q JOIN media m ON m.id = q.media_id WHERE ? = 1 AND q.space_id IS NULL
        UNION ALL
        SELECT li.added_at AS ts, 'l:' || l.id || ':' || m.uid AS k, l.name, NULL, li.position, ${M} FROM list_item li JOIN list l ON l.id = li.list_id JOIN media m ON m.id = li.media_id WHERE l.id IN (${lists.map(() => "?").join(",")})`, [sel.queue ? 1 : 0, ...lists], cursor, limit);
      out.items = p.rows.map((r) => base(eosId("watchlist", r.k), "watchlist_item", r.ts, { title: title(r), list: r.list, lane: r.lane ?? null, position: r.position }));
      out.next_cursor = p.next;
      break;
    }
    case "franchises": {
      const business = opts.app === "specular_hq";
      const p = business
        ? paged(db, has("wiki_note") ? `SELECT f.updated_at AS ts, f.uid AS k, f.name, f.kind, (SELECT COUNT(*) FROM franchise_member fm WHERE fm.franchise_id = f.id) AS titles FROM franchise f WHERE EXISTS (SELECT 1 FROM wiki_note w WHERE w.business_relevant = 1 AND w.subject = 'franchise' AND w.subject_id = f.id)` : `SELECT NULL AS ts, NULL AS k WHERE 0`, [], cursor, limit)
        : paged(db, `SELECT f.updated_at AS ts, f.uid AS k, f.name, f.kind, (SELECT COUNT(*) FROM franchise_member fm WHERE fm.franchise_id = f.id) AS titles FROM franchise f WHERE f.rating >= 4`, [], cursor, limit);
      out.items = p.rows.map((r) => base(eosId("franchise", r.k), business ? "business_franchise_interest" : "favourite_franchise", r.ts, { name: r.name, kind: r.kind, titles: r.titles }));
      out.next_cursor = p.next;
      out.notice = business ? "Franchises you linked to research notes flagged as business-relevant. Enjoyment data is not included." : "Franchises you rated 4★ or higher.";
      break;
    }
    case "interests": {
      const rows = db.prepare(`SELECT j.value AS genre, COUNT(*) AS n FROM media m JOIN review r ON r.media_id = m.id, json_each(m.genres) j WHERE r.status = 'completed' OR r.rating >= 4 GROUP BY j.value ORDER BY n DESC, j.value LIMIT 25`).all() as { genre: string; n: number }[];
      out.items = rows.map((r) => base(eosId("interest", r.genre.toLowerCase()), "interest", now, { name: r.genre, weight: Math.round((r.n / (rows[0]?.n || 1)) * 100) / 100 }, "derived"));
      out.snapshot = true;
      break;
    }
    case "memories": {
      if (!has("memory")) break;
      // Only memories you explicitly approved for Ash HQ. No places, no people.
      const p = paged(db, `SELECT updated_at AS ts, uid AS k, id, title, body, kind, date_precision, on_day, to_day FROM memory WHERE share_ash = 1`, [], cursor, limit);
      const links = db.prepare(`SELECT m.uid, m.title, m.type FROM memory_link l JOIN media m ON m.id = l.subject_id WHERE l.memory_id = ? AND l.subject = 'media'`);
      out.items = p.rows.map((r) => base(eosId("memory", r.k), "memory", r.ts, {
        title: r.title, body: r.body, kind: r.kind, date_precision: r.date_precision, on_day: r.on_day ?? null, to_day: r.to_day ?? null,
        titles: (links.all(r.id) as { uid: string; title: string; type: string }[]).map((t) => ({ id: eosId("title", t.uid), title: t.title, kind: t.type })),
      }));
      out.next_cursor = p.next;
      out.tombstones = (db.prepare(`SELECT resource_id, created_at FROM bridge_event WHERE direction = 'out' AND type = 'delete' AND resource = 'memories' AND (connection_id = ? OR connection_id IS NULL) AND created_at > ? ORDER BY created_at LIMIT 500`).all(opts.connectionId, cursor?.t ?? "") as { resource_id: string; created_at: string }[]).map((t) => ({ id: t.resource_id, deleted_at: t.created_at }));
      break;
    }
    case "releases": {
      const today = now.slice(0, 10);
      const p = paged(db, `SELECT e.updated_at AS ts, e.uid AS k, e.kind, e.title AS event_title, e.date, e.precision, e.status, ${M} FROM release_event e JOIN media m ON m.id = e.media_id WHERE e.status <> 'cancelled' AND (e.date IS NULL OR e.date >= ?)`, [today], cursor, limit);
      out.items = p.rows.map((r) => base(eosId("release", r.k), "release", r.ts, { title: title(r), event: r.event_title, kind: r.kind, date: r.date ?? null, precision: r.precision, status: r.status }));
      out.next_cursor = p.next;
      out.notice = "Dates carry their precision; 'tba' and month/year precision are never turned into exact days.";
      break;
    }
    case "recommendations": {
      const rows = db.prepare(`SELECT key, type, data, score, computed_at FROM recommendation ORDER BY score DESC LIMIT 50`).all() as { key: string; type: string; data: string; score: number; computed_at: string }[];
      out.items = rows.map((r) => {
        let d: { title?: string; year?: number } = {};
        try {
          d = JSON.parse(r.data);
        } catch {}
        return base(eosId("recommendation", r.key), "recommendation", r.computed_at, { title: d.title ?? null, year: d.year ?? null, kind: r.type, score: Math.round(r.score * 100) / 100 }, "derived");
      });
      out.snapshot = true;
      break;
    }
    case "stats": {
      const byType = db.prepare(`SELECT m.type, COUNT(*) n FROM review r JOIN media m ON m.id = r.media_id WHERE r.status = 'completed' GROUP BY m.type`).all() as { type: string; n: number }[];
      const rec = (db.prepare(`SELECT ROUND(COALESCE(SUM(duration_min), 0), 1) AS m FROM activity_session WHERE space_id IS NULL OR also_personal = 1`).get() as { m: number }).m;
      out.items = [base(eosId("stats", "summary"), "stats", now, { completed_by_kind: Object.fromEntries(byType.map((r) => [r.type, r.n])), recorded_minutes: rec, titles: (db.prepare(`SELECT COUNT(*) n FROM media`).get() as { n: number }).n }, "recorded")];
      out.snapshot = true;
      break;
    }
    case "research": {
      if (has("wiki_note")) {
        const p = paged(db, `SELECT updated_at AS ts, uid AS k, title, body, kind, verification, tags FROM wiki_note WHERE business_relevant = 1`, [], cursor, limit);
        out.items = p.rows.map((r) => base(eosId("wiki", r.k), "research_note", r.ts, { title: r.title, body: r.body, kind: r.kind, verification: r.verification, tags: safeJson(r.tags) }));
        out.next_cursor = p.next;
      }
      // Suggestions only: no assignee, no task, no production or publishing action.
      if (!cursor) out.items.push(...researchSuggestions(db).map((s) => base(eosId("suggestion", s.key), "research_suggestion", now, { ...s, assignment: null, action: "none" }, "derived")));
      out.notice = "Research material you flagged as business-relevant, plus suggestions. Nothing here is an assignment.";
      break;
    }
  }
  return out;
}
const safeJson = (s: unknown) => {
  try {
    return JSON.parse(String(s ?? "[]"));
  } catch {
    return [];
  }
};
