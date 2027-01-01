import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, camel, mediaRef, newUid, now, one, requireKind, touchMedia, type Row } from "./util";

/** Game checklists: campaign milestones, chapters or missions, DLC (with its own completion) and achievements. */
export const MILESTONE_KINDS = ["milestone", "chapter", "mission", "dlc", "achievement"] as const;
export type MilestoneKind = (typeof MILESTONE_KINDS)[number];
export interface Milestone {
  id: number;
  uid: string;
  mediaId: number;
  kind: MilestoneKind;
  title: string;
  position: number;
  doneAt: string | null;
  percent: number | null;
  spoiler: boolean;
  note: string;
  source: string;
}
const map = (r: Row): Milestone => {
  const c = camel(r) as unknown as Milestone & { createdAt?: string };
  delete c.createdAt;
  return { ...c, spoiler: Boolean(r.spoiler) };
};
export const milestonesFor = (mediaId: number, db = getDb()): Milestone[] => all(db, `SELECT * FROM milestone WHERE media_id = ? ORDER BY kind, position, id`, mediaId).map(map);

export function addMilestones(mediaId: number, items: { kind: MilestoneKind; title: string; spoiler?: boolean }[], db = getDb()): Milestone[] {
  const m = mediaRef(db, mediaId);
  requireKind(m, ["game"], "Milestones");
  db.transaction(() => {
    const ins = db.prepare(`INSERT INTO milestone (uid, media_id, kind, title, position, spoiler, created_at) VALUES (?,?,?,?,?,?,?)`);
    for (const it of items) {
      const t = it.title.trim().slice(0, 200);
      if (!t) continue;
      const pos = Number(one<{ n: number }>(db, `SELECT COALESCE(MAX(position), -1) + 1 n FROM milestone WHERE media_id = ? AND kind = ?`, mediaId, it.kind)!.n);
      ins.run(newUid(), mediaId, it.kind, t, pos, it.spoiler ? 1 : 0, now());
    }
    audit(db, "add_milestones", "media", mediaId, { count: items.length });
  })();
  return milestonesFor(mediaId, db);
}

/** Tick/untick, set DLC completion, rename. Returns before/after for an exact undo. */
export function updateMilestone(id: number, patch: { done?: boolean; doneAt?: string | null; percent?: number | null; title?: string; spoiler?: boolean; note?: string; position?: number }, db = getDb()): { before: Milestone; after: Milestone } {
  const r = one(db, `SELECT * FROM milestone WHERE id = ?`, id);
  if (!r) throw new RepoError("not_found", "That item no longer exists.");
  const before = map(r);
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (patch.doneAt !== undefined) sets.push("done_at = ?"), vals.push(patch.doneAt);
  else if (patch.done !== undefined) sets.push("done_at = ?"), vals.push(patch.done ? (before.doneAt ?? now()) : null);
  if (patch.percent !== undefined) {
    if (patch.percent != null && (patch.percent < 0 || patch.percent > 100)) throw new RepoError("invalid", "Completion goes from 0 to 100%.");
    sets.push("percent = ?"), vals.push(patch.percent);
  }
  if (patch.title !== undefined) sets.push("title = ?"), vals.push(patch.title.trim().slice(0, 200) || before.title);
  if (patch.spoiler !== undefined) sets.push("spoiler = ?"), vals.push(patch.spoiler ? 1 : 0);
  if (patch.note !== undefined) sets.push("note = ?"), vals.push(patch.note);
  if (patch.position !== undefined) sets.push("position = ?"), vals.push(patch.position);
  if (sets.length) {
    db.prepare(`UPDATE milestone SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
    touchMedia(db, before.mediaId);
  }
  return { before, after: map(one(db, `SELECT * FROM milestone WHERE id = ?`, id)!) };
}
export function restoreMilestone(m: Milestone, db = getDb()) {
  db.prepare(`UPDATE milestone SET done_at = ?, percent = ?, title = ?, spoiler = ?, note = ?, position = ? WHERE id = ?`).run(m.doneAt, m.percent, m.title, m.spoiler ? 1 : 0, m.note, m.position, m.id);
}
/** Deletes a milestone; returns the stored row so the delete can be undone exactly. */
export function deleteMilestone(id: number, db = getDb()): Record<string, unknown> | null {
  const row = db.prepare(`SELECT * FROM milestone WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  db.prepare(`DELETE FROM milestone WHERE id = ?`).run(id);
  return row ?? null;
}
/** Undo of deleteMilestone (same id and uid). */
export function undeleteMilestone(row: Record<string, unknown>, db = getDb()) {
  const cols = Object.keys(row).filter((c) => /^[a-z_]+$/.test(c));
  db.prepare(`INSERT OR IGNORE INTO milestone (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => row[c] as never));
}
