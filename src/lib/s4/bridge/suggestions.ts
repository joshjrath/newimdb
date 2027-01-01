import { getDb, type DB } from "../../db";
import { authorizedBridgeRecords } from "../../s5/bridge/permissions";

/**
 * Suggestions built from copies other apps sent. Read-only: nothing here writes to your plans,
 * queue, goals, notifications or calendar. You act on a suggestion yourself, if you want to.
 */
/**
 * Sprint 05: only ACTIVELY AUTHORISED copies (connection active, scope granted right now) are used.
 * Withdrawn copies (retained historical or hidden) never influence suggestions.
 */
export function leisureWindows(db: DB = getDb()) {
  return authorizedBridgeRecords<{ weekday?: number | null; date?: string | null; start: string; end: string; tz: string; note?: string; valid_until?: string }>("leisure_window", db).map((r) => ({ id: r.originId, origin: r.originApp, provenance: r.provenance, ...r.data }));
}
export function vacations(db: DB = getDb()) {
  return authorizedBridgeRecords<{ from: string; to: string; label?: string }>("vacation", db).map((r) => ({ id: r.originId, origin: r.originApp, provenance: r.provenance, ...r.data }));
}
export function researchPriorities(db: DB = getDb()) {
  return authorizedBridgeRecords<{ topic: string; priority?: string; note?: string }>("research_priority", db).map((r) => ({ id: r.originId, origin: r.originApp, provenance: r.provenance, ...r.data }));
}
/** Specular HQ research requests (work items): topics also count for research suggestions. */
function researchRequestTopics(db: DB) {
  return authorizedBridgeRecords<{ topic: string; franchise?: string }>("research_request", db).map((r) => (r.data.franchise || r.data.topic).toLowerCase());
}

export interface ResearchSuggestion {
  key: string;
  franchise: string;
  title: string;
  release: string | null;
  precision: string;
  why: string;
  /** Always null: suggestions never assign anyone or create tasks. */
  assignment: null;
}

/**
 * "A franchise you follow has a release coming → maybe worth researching." Matches upcoming releases
 * against Specular HQ's research topics and franchises you linked to business-relevant notes.
 */
export function researchSuggestions(db: DB = getDb()): ResearchSuggestion[] {
  const topics = [...researchPriorities(db).map((t) => t.topic.toLowerCase()), ...researchRequestTopics(db)];
  const hasWiki = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='wiki_note'`).get();
  const rows = db.prepare(`
    SELECT e.uid, e.date, e.precision, m.title, f.name AS franchise, f.id AS fid
    FROM release_event e JOIN media m ON m.id = e.media_id JOIN franchise_member fm ON fm.media_id = m.id JOIN franchise f ON f.id = fm.franchise_id
    WHERE e.status <> 'cancelled' AND (e.date IS NULL OR e.date >= ?) ORDER BY e.date LIMIT 200`).all(new Date().toISOString().slice(0, 10)) as { uid: string; date: string | null; precision: string; title: string; franchise: string; fid: number }[];
  const flagged = new Set(hasWiki ? (db.prepare(`SELECT subject_id FROM wiki_note WHERE business_relevant = 1 AND subject = 'franchise'`).all() as { subject_id: number }[]).map((r) => r.subject_id) : []);
  const out: ResearchSuggestion[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const topic = topics.find((t) => r.franchise.toLowerCase().includes(t) || t.includes(r.franchise.toLowerCase()));
    if (!topic && !flagged.has(r.fid)) continue;
    const key = `${r.uid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, franchise: r.franchise, title: r.title, release: r.date, precision: r.precision, why: topic ? `Matches the research topic "${topic}" from Specular HQ.` : "You flagged this franchise as business-relevant.", assignment: null });
  }
  return out;
}
