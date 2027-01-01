import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import type { HistoryKind, HistorySource, HistorySubject } from "../contracts";

export interface HistoryInput {
  kind: HistoryKind;
  subject: HistorySubject;
  subjectId?: number | null;
  mediaId?: number | null;
  before?: unknown;
  after?: unknown;
  /** When it happened. Defaults to now; a retrospective entry must say source: 'retrospective'. */
  occurredAt?: string;
  source?: HistorySource;
  note?: string;
}

const hasTable = (db: DB) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='history_event'`).get();

/**
 * Append one Time Machine event. Append-only and best effort: it never throws into the caller's
 * write (a history failure must not block saving a rating), and it never edits earlier events.
 * Call it inside the same transaction as the change it describes where possible.
 */
let suppressed = 0;
/**
 * Run `fn` without recording history. For restores: re-creating records from a backup is not
 * something that happened to them, so it must never write (fabricate) Time Machine events; the
 * backup's own history rows are restored as they were.
 */
export function withoutHistory<T>(fn: () => T): T {
  suppressed++;
  try {
    return fn();
  } finally {
    suppressed--;
  }
}

export function recordHistory(input: HistoryInput, db: DB = getDb()): void {
  try {
    if (suppressed || !hasTable(db)) return;
    const j = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
    if (input.before !== undefined && j(input.before) === j(input.after) && input.kind.endsWith("_changed")) return;
    const now = nowIso();
    db.prepare(
      `INSERT INTO history_event (uid, occurred_at, recorded_at, kind, subject, subject_id, media_id, before_json, after_json, source, note) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(crypto.randomUUID(), input.occurredAt ?? now, now, input.kind, input.subject, input.subjectId ?? null, input.mediaId ?? null, j(input.before), j(input.after), input.source ?? "recorded", (input.note ?? "").slice(0, 2000));
  } catch {
    /* history is additive; never break the real write */
  }
}
