import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";

/**
 * Recommendation feedback (rec_feedback). Each choice is a row; undo stamps undone_at, so the
 * history stays and an undone choice stops affecting results. Nothing here edits a personal
 * record: "already experienced" hides the suggestion but does NOT mark anything as watched.
 *
 * Effects, applied by the recommender:
 *  - not_interested: hidden in every mode
 *  - dismiss: hidden in the mode where you dismissed it
 *  - experienced: hidden everywhere (log it yourself if you want it in your history)
 *  - less_like_this: hidden, and each of its genres/themes/creators gets −0.25★ (to −1★)
 *  - interested: +0.5★ and a "you said you're interested" reason
 *  - save: +0.25★, a "saved for later" reason, and listed under Saved
 */
export const FEEDBACK_KINDS = ["interested", "not_interested", "experienced", "less_like_this", "save", "dismiss"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_LABEL: Record<FeedbackKind, string> = {
  interested: "Interested",
  not_interested: "Not interested",
  experienced: "Already seen / played / read",
  less_like_this: "Less like this",
  save: "Save for later",
  dismiss: "Dismiss",
};

export interface FeedbackRow {
  id: number;
  uid: string;
  subjectKey: string;
  title: string;
  kind: FeedbackKind;
  mode: string | null;
  features: string[];
  createdAt: string;
}

export function activeFeedback(db: DB = getDb()): FeedbackRow[] {
  return (db.prepare(`SELECT id, uid, subject_key, title, kind, mode, features, created_at FROM rec_feedback WHERE undone_at IS NULL ORDER BY id`).all() as Record<string, unknown>[]).map((r) => {
    let features: string[] = [];
    try {
      features = JSON.parse(String(r.features ?? "[]"));
    } catch {}
    return { id: Number(r.id), uid: String(r.uid), subjectKey: String(r.subject_key), title: String(r.title), kind: r.kind as FeedbackKind, mode: (r.mode as string) ?? null, features, createdAt: String(r.created_at) };
  });
}

const KEY = /^(media:\d+|[a-z0-9_-]{2,20}:[A-Za-z0-9._-]{1,80})$/;

/**
 * Library titles are keyed by their stable uid in storage ('media:<uid>'), so feedback survives a
 * restore that renumbers ids; callers may pass 'media:<id>' and it is translated here.
 */
export function storageKey(db: DB, key: string): string {
  const m = /^media:(\d+)$/.exec(key);
  if (!m) return key;
  const r = db.prepare(`SELECT uid FROM media WHERE id = ?`).get(Number(m[1])) as { uid: string } | undefined;
  if (!r) throw new RepoError("not_found", "That title doesn't exist.");
  return `media:${r.uid}`;
}

export function giveFeedback(input: { key: string; kind: FeedbackKind; mode?: string | null; title?: string; features?: string[] }, db: DB = getDb()) {
  if (!KEY.test(input.key) && !/^media:[0-9a-f-]{36}$/.test(input.key)) throw new RepoError("invalid", "Unknown suggestion.");
  if (!(FEEDBACK_KINDS as readonly string[]).includes(input.kind)) throw new RepoError("invalid", "Unknown feedback.");
  const subject = storageKey(db, input.key);
  const features = input.kind === "less_like_this" ? (input.features ?? []).filter((f) => /^(genre|theme|creator|franchise|period|kind):.{1,80}$/.test(f)).slice(0, 12) : [];
  const uid = crypto.randomUUID();
  const { id } = db
    .prepare(`INSERT INTO rec_feedback (uid, subject_key, title, kind, mode, features, created_at) VALUES (?,?,?,?,?,?,?) RETURNING id`)
    .get(uid, subject, (input.title ?? "").slice(0, 200), input.kind, input.mode ?? null, features.length ? JSON.stringify(features) : null, nowIso()) as { id: number };
  return { id, uid };
}

export function undoFeedback(id: number, db: DB = getDb()) {
  const r = db.prepare(`UPDATE rec_feedback SET undone_at = ? WHERE id = ? AND undone_at IS NULL`).run(nowIso(), id);
  if (!r.changes) throw new RepoError("not_found", "Nothing to undo.");
  return { id };
}
export function redoFeedback(id: number, db: DB = getDb()) {
  const r = db.prepare(`UPDATE rec_feedback SET undone_at = NULL WHERE id = ? AND undone_at IS NOT NULL`).run(id);
  if (!r.changes) throw new RepoError("not_found", "Nothing to restore.");
  return { id };
}

/** Per subject: the effect of your latest active feedback of each kind. */
export function feedbackIndex(rows: FeedbackRow[]) {
  const hidden = new Set<string>();
  const hiddenIn = new Map<string, Set<string>>();
  const boost = new Map<string, { stars: number; reasons: string[] }>();
  const saved: FeedbackRow[] = [];
  for (const f of rows) {
    const k = f.subjectKey;
    if (f.kind === "not_interested" || f.kind === "experienced" || f.kind === "less_like_this") hidden.add(k);
    else if (f.kind === "dismiss") {
      const s = hiddenIn.get(k) ?? new Set<string>();
      s.add(f.mode ?? "*");
      hiddenIn.set(k, s);
    } else {
      const b = boost.get(k) ?? { stars: 0, reasons: [] };
      if (f.kind === "interested" && !b.reasons.includes("You said you're interested")) (b.stars += 0.5), b.reasons.push("You said you're interested");
      if (f.kind === "save" && !b.reasons.includes("You saved this for later")) (b.stars += 0.25), b.reasons.push("You saved this for later"), saved.push(f);
      boost.set(k, b);
    }
  }
  return {
    isHidden: (key: string, mode: string) => hidden.has(key) || Boolean(hiddenIn.get(key)?.has(mode) || hiddenIn.get(key)?.has("*")),
    boost: (key: string) => boost.get(key),
    saved,
  };
}
