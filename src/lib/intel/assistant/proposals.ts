import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { DB } from "../../db";
import { RepoError } from "../../errors";
import { enqueue, LANE_LABEL, LANES, type Lane } from "../../repo/eco/queue";
import { createPlan } from "../../repo/eco/plans";
import { addToList } from "../../repo/lists";
import { audit } from "../../repo/audit";
import { nowIso } from "../../db";
import type { ProposalAction } from "./types";

/**
 * Proposed changes. The Assistant can only PROPOSE one of three additive actions (add to queue,
 * create a plan, add to a list). A proposal stores the exact preview; nothing changes until you
 * confirm it by token. Applying twice does nothing the second time. Every applied change records
 * what's needed to undo it exactly. Deleting, rating, changing progress, purchasing, renewing and
 * cancelling are not proposable at all.
 */

export const ALLOWED: readonly ProposalAction[] = ["queue.add", "plan.create", "list.add"] as const;
/** Things the Assistant refuses, with a reason, whatever is asked. */
export const FORBIDDEN: { re: RegExp; what: string }[] = [
  { re: /\b(delete|remove|erase|purge|wipe|clear|drop table|reset|reseed|destroy)\b/i, what: "delete anything" },
  { re: /\b(rate|rating|stars?|score)\b/i, what: "rate titles" },
  { re: /\b(mark\b.*\b(watched|seen|read|played|finished|complete|done|dropped)|progress|episodes? watched|set (the )?status|log (a )?(watch|session|play))\b/i, what: "change your progress or history" },
  { re: /\b(buy|purchase|order|pay)\b/i, what: "buy anything" },
  { re: /\b(renew|cancel|unsubscribe|subscribe)\b/i, what: "renew or cancel services" },
];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const ARGS = {
  "queue.add": z.object({ mediaId: z.number().int().positive(), lane: z.enum(LANES).default("up_next") }).strict(),
  "plan.create": z.object({ mediaId: z.number().int().positive(), startsOn: day, startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(), durationMin: z.number().int().positive().max(24 * 60).nullable().optional() }).strict(),
  "list.add": z.object({ listId: z.number().int().positive(), mediaIds: z.array(z.number().int().positive()).min(1).max(50) }).strict(),
} as const;

export interface Proposal {
  token: string;
  action: ProposalAction;
  args: Record<string, unknown>;
  summary: string;
  /** Exactly what will change, line by line. */
  preview: string[];
  status: "proposed" | "applied" | "cancelled" | "expired" | "failed";
  result: ApplyResult | null;
  createdAt: string;
  decidedAt: string | null;
}
export interface ApplyResult {
  message: string;
  href?: string;
  /** What undoing will do, or null once undone. */
  undo: { kind: "dequeue"; mediaId: number; prev: { lane: Lane; position: number } | null } | { kind: "delete-plan"; planId: number } | { kind: "unlist"; listId: number; mediaIds: number[] } | null;
  undone?: boolean;
}

const EXPIRE_MS = 24 * 60 * 60 * 1000;
const title = (db: DB, id: number) => {
  const r = db.prepare(`SELECT title, type FROM media WHERE id = ?`).get(id) as { title: string; type: string } | undefined;
  if (!r) throw new RepoError("not_found", "That title isn't in your library.");
  return r.title;
};

/** The exact preview, read from the current state (nothing is written). */
export function previewFor(db: DB, action: ProposalAction, raw: unknown): { args: Record<string, unknown>; summary: string; preview: string[] } {
  if (!ALLOWED.includes(action)) throw new RepoError("invalid", "The Assistant can't do that. It can only add to your queue, create a plan or add to a list.");
  if (action === "queue.add") {
    const a = ARGS["queue.add"].parse(raw);
    const t = title(db, a.mediaId);
    const cur = db.prepare(`SELECT lane, position FROM queue_item WHERE media_id = ? AND space_id IS NULL`).get(a.mediaId) as { lane: Lane; position: number } | undefined;
    const pos = Number((db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 n FROM queue_item WHERE space_id IS NULL AND lane = ?`).get(a.lane) as { n: number }).n);
    const preview = cur
      ? cur.lane === a.lane
        ? [`“${t}” is already in ${LANE_LABEL[a.lane]}. It will move to the end of that lane (position ${pos + 1}).`]
        : [`Move “${t}” from ${LANE_LABEL[cur.lane]} to ${LANE_LABEL[a.lane]}, at position ${pos + 1}.`]
      : [`Add “${t}” to your queue in ${LANE_LABEL[a.lane]}, at position ${pos + 1}.`];
    preview.push("Nothing else changes. You can undo this.");
    return { args: a, summary: `${cur ? "Move" : "Add"} ${t} to ${LANE_LABEL[a.lane]}`, preview };
  }
  if (action === "plan.create") {
    const a = ARGS["plan.create"].parse(raw);
    const t = title(db, a.mediaId);
    return {
      args: a,
      summary: `Plan ${t} on ${a.startsOn}${a.startTime ? ` at ${a.startTime}` : ""}`,
      preview: [`Create a calendar plan: “${t}” on ${a.startsOn}${a.startTime ? ` at ${a.startTime}` : " (no time)"}${a.durationMin ? `, ${a.durationMin} min` : ""}.`, "It's a plan only: no progress or history is recorded. You can undo this."],
    };
  }
  const a = ARGS["list.add"].parse(raw);
  const list = db.prepare(`SELECT name, kind FROM list WHERE id = ?`).get(a.listId) as { name: string; kind: string } | undefined;
  if (!list) throw new RepoError("not_found", "That list no longer exists.");
  if (list.kind !== "manual") throw new RepoError("invalid", "That list fills itself from rules, so titles can't be added by hand.");
  const have = new Set((db.prepare(`SELECT media_id FROM list_item WHERE list_id = ?`).all(a.listId) as { media_id: number }[]).map((r) => r.media_id));
  const add = [...new Set(a.mediaIds)].filter((m) => !have.has(m));
  const names = add.map((m) => title(db, m));
  return {
    args: { listId: a.listId, mediaIds: add },
    summary: `Add ${add.length} to ${list.name}`,
    preview: add.length ? [...names.map((n) => `Add “${n}” to the list “${list.name}”.`), "You can undo this."] : [`Everything is already on “${list.name}”: nothing will change.`],
  };
}

const newToken = () => randomBytes(18).toString("base64url");

export function propose(db: DB, action: string, raw: unknown): Proposal {
  if (!ALLOWED.includes(action as ProposalAction)) throw new RepoError("invalid", "The Assistant can't do that. It can only add to your queue, create a plan or add to a list.");
  const p = previewFor(db, action as ProposalAction, raw);
  const token = newToken();
  db.prepare(`INSERT INTO assistant_proposal (token, action, args, summary, preview, status, created_at) VALUES (?,?,?,?,?, 'proposed', ?)`).run(token, action, JSON.stringify(p.args), p.summary, JSON.stringify(p.preview), nowIso());
  return getProposal(db, token);
}

type Raw = { token: string; action: string; args: string; summary: string; preview: string; status: Proposal["status"]; result: string | null; created_at: string; decided_at: string | null };
export function getProposal(db: DB, token: string): Proposal {
  const r = db.prepare(`SELECT * FROM assistant_proposal WHERE token = ?`).get(token) as Raw | undefined;
  if (!r) throw new RepoError("not_found", "That suggestion no longer exists.");
  return { token: r.token, action: r.action as ProposalAction, args: JSON.parse(r.args), summary: r.summary, preview: JSON.parse(r.preview), status: r.status, result: r.result ? JSON.parse(r.result) : null, createdAt: r.created_at, decidedAt: r.decided_at };
}

/**
 * Apply a proposal you confirmed. `confirm` must be literally true. Idempotent: a second call
 * returns the first result without changing anything. The preview is re-checked first; if the
 * library changed since it was shown, nothing is applied and you're asked to review it again.
 */
export function apply(db: DB, token: string, confirm: boolean): Proposal {
  if (confirm !== true) throw new RepoError("invalid", "Confirm the preview first.");
  return db.transaction(() => {
    const p = getProposal(db, token);
    if (p.status === "applied") return p;
    if (p.status !== "proposed") throw new RepoError("conflict", `This suggestion was ${p.status}; ask again for a fresh one.`);
    if (Date.now() - Date.parse(p.createdAt) > EXPIRE_MS) {
      db.prepare(`UPDATE assistant_proposal SET status = 'expired', decided_at = ? WHERE token = ?`).run(nowIso(), token);
      throw new RepoError("conflict", "This suggestion expired; ask again for a fresh one.");
    }
    const fresh = previewFor(db, p.action, p.args);
    if (JSON.stringify(fresh.preview) !== JSON.stringify(p.preview)) throw new RepoError("conflict", "Your library changed since this preview was made. Review the new preview before confirming.");
    let result: ApplyResult;
    if (p.action === "queue.add") {
      const a = ARGS["queue.add"].parse(p.args);
      const prev = (db.prepare(`SELECT lane, position FROM queue_item WHERE media_id = ? AND space_id IS NULL`).get(a.mediaId) as { lane: Lane; position: number } | undefined) ?? null;
      enqueue(a.mediaId, a.lane, {}, db);
      result = { message: `${title(db, a.mediaId)} is in ${LANE_LABEL[a.lane]}.`, href: "/queue", undo: { kind: "dequeue", mediaId: a.mediaId, prev } };
    } else if (p.action === "plan.create") {
      const a = ARGS["plan.create"].parse(p.args);
      const plan = createPlan({ mediaId: a.mediaId, startsOn: a.startsOn, startTime: a.startTime ?? null, durationMin: a.durationMin ?? null, note: "Suggested by the Assistant" }, db);
      result = { message: `Planned ${plan.title} on ${a.startsOn}.`, href: `/calendar?day=${a.startsOn}`, undo: { kind: "delete-plan", planId: plan.id } };
    } else {
      const a = ARGS["list.add"].parse(p.args);
      if (a.mediaIds.length) addToList(a.listId, a.mediaIds, db);
      result = { message: `Added ${a.mediaIds.length} to the list.`, href: `/lists/${a.listId}`, undo: a.mediaIds.length ? { kind: "unlist", listId: a.listId, mediaIds: a.mediaIds } : null };
    }
    db.prepare(`UPDATE assistant_proposal SET status = 'applied', result = ?, decided_at = ? WHERE token = ?`).run(JSON.stringify(result), nowIso(), token);
    audit(db, "assistant_apply", "assistant_proposal", null, { token, action: p.action });
    return getProposal(db, token);
  })();
}

export function cancel(db: DB, token: string): Proposal {
  const p = getProposal(db, token);
  if (p.status === "proposed") db.prepare(`UPDATE assistant_proposal SET status = 'cancelled', decided_at = ? WHERE token = ?`).run(nowIso(), token);
  return getProposal(db, token);
}

/**
 * Undo an applied proposal exactly: remove only the row it created (or put the queue entry back
 * where it was). Idempotent. Refuses if the created thing has since been edited by you.
 */
export function undo(db: DB, token: string): Proposal {
  return db.transaction(() => {
    const p = getProposal(db, token);
    if (p.status !== "applied" || !p.result) throw new RepoError("conflict", "Only an applied suggestion can be undone.");
    const u = p.result.undo;
    if (p.result.undone || !u) return p;
    if (u.kind === "dequeue") {
      if (u.prev) db.prepare(`UPDATE queue_item SET lane = ?, position = ?, updated_at = ? WHERE media_id = ? AND space_id IS NULL`).run(u.prev.lane, u.prev.position, nowIso(), u.mediaId);
      else db.prepare(`DELETE FROM queue_item WHERE media_id = ? AND space_id IS NULL`).run(u.mediaId);
    } else if (u.kind === "delete-plan") {
      const row = db.prepare(`SELECT created_at, updated_at, done_at FROM plan_event WHERE id = ?`).get(u.planId) as { created_at: string; updated_at: string; done_at: string | null } | undefined;
      if (row && (row.updated_at !== row.created_at || row.done_at)) throw new RepoError("conflict", "You've edited that plan since, so it wasn't removed. Delete it from the calendar if you want.");
      if (row) db.prepare(`DELETE FROM plan_event WHERE id = ?`).run(u.planId);
    } else {
      const del = db.prepare(`DELETE FROM list_item WHERE list_id = ? AND media_id = ?`);
      for (const m of u.mediaIds) del.run(u.listId, m);
    }
    const result: ApplyResult = { ...p.result, undone: true };
    db.prepare(`UPDATE assistant_proposal SET result = ? WHERE token = ?`).run(JSON.stringify(result), token);
    audit(db, "assistant_undo", "assistant_proposal", null, { token, action: p.action });
    return getProposal(db, token);
  })();
}

/** If the question itself asks for a forbidden change, say so plainly. */
export function forbiddenRequest(q: string): string | null {
  // Only imperative requests ("delete X", "rate it 5"), not questions about records ("what did I rate…").
  const imperative = /^(please |can you |could you |would you |go ahead and |i want you to |assistant,? )?(delete|remove|erase|purge|wipe|clear|reset|rate|mark|set|log|buy|purchase|order|pay|renew|cancel|unsubscribe|subscribe|change|update)\b/i.test(q.trim());
  if (/^(please )?give\b.*\b\d(\.5)?\s*(stars?|★)/i.test(q.trim())) return "rate titles";
  if (!imperative) return null;
  const hit = FORBIDDEN.find((f) => f.re.test(q));
  return hit ? hit.what : null;
}
