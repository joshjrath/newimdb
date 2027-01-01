import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { researchSuggestions } from "../../s4/bridge/suggestions";
import { authorizedBridgeRecords } from "./permissions";
import { noteBridgeChange } from "./changes";
import { queueChange } from "../../s4/bridge/outbox";

/**
 * Entertainment OS ↔ Specular HQ (Workflow G). What goes to Specular HQ is narrow: franchise
 * interests, upcoming franchise releases, research possibilities and franchise research you
 * explicitly APPROVE here. Never ratings, watch history, journal or private preferences.
 * Everything is a suggestion: there is no assignee, deadline, schedule, production or publishing
 * action anywhere in this module, and nothing here writes to your plans, queue, goals, calendar
 * or notifications.
 *
 * Approvals are stored as an app setting (no new table; the schema is frozen at v35).
 */
export interface ApprovedResearch {
  key: string;
  franchise: string;
  title: string;
  release: string | null;
  precision: string;
  note: string;
  approvedAt: string;
  /** Apps whose data the suggestion was derived from (relay guard). */
  derivedFrom: string[];
  assignment: null;
}
const KEY = "bridge.research.approved";

export function approvedResearch(db: DB = getDb()): ApprovedResearch[] {
  const v = (db.prepare(`SELECT value FROM app_setting WHERE key = ?`).get(KEY) as { value: string } | undefined)?.value;
  try {
    const list = v ? (JSON.parse(v) as ApprovedResearch[]) : [];
    return Array.isArray(list) ? list.filter((x) => x && typeof x.key === "string").map((x) => ({ ...x, assignment: null })) : [];
  } catch {
    return [];
  }
}
function save(db: DB, list: ApprovedResearch[]) {
  db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(KEY, JSON.stringify(list.slice(0, 500)), nowIso());
}

/**
 * Approve a research suggestion for Specular HQ. It then appears in the `research` feed and, if a
 * Specular HQ connection holds entertainment.research.read, is queued as a signed notice.
 */
export function approveResearch(key: string, note = "", db: DB = getDb()) {
  const s = researchSuggestions(db).find((x) => x.key === key);
  if (!s) throw new RepoError("not_found", "That research suggestion isn't available any more.");
  return db.transaction(() => {
    const list = approvedResearch(db).filter((x) => x.key !== key);
    const a: ApprovedResearch = { key, franchise: s.franchise, title: s.title, release: s.release, precision: s.precision, note: note.trim().slice(0, 500), approvedAt: nowIso(), derivedFrom: s.why.includes("Specular HQ") ? ["specular_hq"] : [], assignment: null };
    save(db, [...list, a]);
    audit(db, "bridge_research_approve", "research", key, { franchise: s.franchise });
    noteBridgeChange("research", `approved:${key}`, "upsert", db);
    queueResearch(db, a, "upsert");
    return a;
  })();
}

export function unapproveResearch(key: string, db: DB = getDb()) {
  return db.transaction(() => {
    const list = approvedResearch(db);
    const a = list.find((x) => x.key === key);
    if (!a) return { removed: false };
    save(db, list.filter((x) => x.key !== key));
    audit(db, "bridge_research_unapprove", "research", key);
    noteBridgeChange("research", `approved:${key}`, "delete", db);
    queueResearch(db, a, "delete");
    return { removed: true };
  })();
}

function queueResearch(db: DB, a: ApprovedResearch, type: "upsert" | "delete") {
  const data = type === "upsert" ? { franchise: a.franchise, title: a.title, release: a.release, precision: a.precision, note: a.note, assignment: null, deadline: null, schedule: null, action: "none" } : null;
  return queueChange(db, "research", `eos:research:${a.key}`, type, data, { derivedFrom: a.derivedFrom });
}

/**
 * Work items from Specular HQ (research priorities, requests, content-development context). Kept
 * apart from personal data: they are shown only in their own "Work items" section, never in your
 * library, search results, recommendations or planner. Only actively authorised copies.
 */
export function specularWorkItems(db: DB = getDb()) {
  const pick = (kind: string) => authorizedBridgeRecords(kind, db).filter((r) => r.originApp === "specular_hq" || r.originApp === "mock");
  return {
    priorities: pick("research_priority").map((r) => ({ id: r.originId, kind: "research_priority" as const, provenance: r.provenance, receivedAt: r.receivedAt, ...(r.data as { topic: string; priority?: string; note?: string }) })),
    requests: pick("research_request").map((r) => ({ id: r.originId, kind: "research_request" as const, provenance: r.provenance, receivedAt: r.receivedAt, ...(r.data as { topic: string; franchise?: string; detail?: string; priority?: string }) })),
    context: pick("content_context").map((r) => ({ id: r.originId, kind: "content_context" as const, provenance: r.provenance, receivedAt: r.receivedAt, ...(r.data as { topic: string; summary: string; franchise?: string }) })),
    note: "Work items from Specular HQ. Suggestions and context only: nothing here is assigned to you, scheduled or published.",
  };
}
