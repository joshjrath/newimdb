import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";

/**
 * Gentle journal prompts, drawn only from things that really happened in your library:
 *   - you finished a series, season-long show, book, manga or game recently
 *   - you came back to something years after you first experienced it
 *   - you completed every title in a franchise
 * One at a time, never a notification, never required. Dismissing one is permanent (by key), and
 * a prompt disappears by itself once you've written an entry about that title since it happened.
 */
export interface JournalPrompt {
  key: string;
  kind: "finished" | "rewatch" | "franchise";
  text: string;
  /** Why this prompt is shown (the real activity it came from). */
  because: string;
  mediaId: number | null;
  franchiseId: number | null;
  href: string | null;
  at: string;
}

const DAY = 86_400_000;
const RECENT_DAYS = 21;

export function journalPrompts(db: DB = getDb(), now = Date.now()): JournalPrompt[] {
  const since = new Date(now - RECENT_DAYS * DAY).toISOString().slice(0, 10);
  const dismissed = new Set(db.prepare(`SELECT prompt_key FROM journal_prompt_dismissal`).pluck().all() as string[]);
  const answered = new Set(db.prepare(`SELECT prompt_key FROM journal_entry WHERE prompt_key IS NOT NULL AND deleted_at IS NULL`).pluck().all() as string[]);
  const wroteAbout = db.prepare(`SELECT 1 FROM journal_link l JOIN journal_entry e ON e.id = l.entry_id WHERE e.deleted_at IS NULL AND l.subject IN ('media','review') AND l.subject_id = ? AND e.created_at >= ? LIMIT 1`);
  const wroteAboutFranchise = db.prepare(`SELECT 1 FROM journal_link l JOIN journal_entry e ON e.id = l.entry_id WHERE e.deleted_at IS NULL AND l.subject = 'franchise' AND l.subject_id = ? AND e.created_at >= ? LIMIT 1`);
  const out: JournalPrompt[] = [];
  const keep = (p: JournalPrompt) => !dismissed.has(p.key) && !answered.has(p.key);

  // Finished recently (a completed title whose latest activity is within the window).
  const finished = db
    .prepare(
      `SELECT m.id, m.title, m.type, substr(COALESCE(r.last_watched_at, r.watched_on), 1, 10) AS at
         FROM review r JOIN media m ON m.id = r.media_id
        WHERE r.status = 'completed' AND m.type IN ('tv','anime','book','manga','comic','game')
          AND substr(COALESCE(r.last_watched_at, r.watched_on), 1, 10) >= ?
        ORDER BY at DESC LIMIT 10`,
    )
    .all(since) as { id: number; title: string; type: MediaType; at: string }[];
  const verb = (t: MediaType) => (t === "game" ? "played through" : t === "book" || t === "manga" || t === "comic" ? "finished reading" : "finished");
  for (const f of finished) {
    const p: JournalPrompt = { key: `finished:${f.id}:${f.at}`, kind: "finished", text: `You ${verb(f.type)} ${f.title}. What stayed with you?`, because: `Marked completed on ${f.at}`, mediaId: f.id, franchiseId: null, href: mediaHref({ id: f.id, type: f.type, title: f.title }), at: f.at };
    if (keep(p) && !wroteAbout.get(f.id, f.at)) out.push(p);
  }

  // A rewatch or re-read years after the first time.
  const rewatches = db
    .prepare(
      `SELECT m.id, m.title, m.type, w.watched_on AS at,
              (SELECT MIN(d) FROM (SELECT w2.watched_on AS d FROM watch_log w2 WHERE w2.media_id = w.media_id AND w2.id <> w.id AND w2.watched_on < w.watched_on
                                   UNION ALL SELECT r.watched_on FROM review r WHERE r.media_id = w.media_id AND r.watched_on < w.watched_on)) AS first
         FROM watch_log w JOIN media m ON m.id = w.media_id
        WHERE w.watched_on >= ?
        ORDER BY w.watched_on DESC LIMIT 20`,
    )
    .all(since) as { id: number; title: string; type: MediaType; at: string; first: string | null }[];
  for (const r of rewatches) {
    if (!r.first) continue;
    const years = Math.floor((Date.parse(r.at) - Date.parse(r.first)) / (365.25 * DAY));
    if (!(years >= 2)) continue;
    const p: JournalPrompt = { key: `rewatch:${r.id}:${r.at}`, kind: "rewatch", text: `You came back to ${r.title} after ${years} years. Did it feel different this time?`, because: `First recorded ${r.first.slice(0, 10)}, again on ${r.at.slice(0, 10)}`, mediaId: r.id, franchiseId: null, href: mediaHref({ id: r.id, type: r.type, title: r.title }), at: r.at.slice(0, 10) };
    if (keep(p) && !out.some((o) => o.key === p.key) && !wroteAbout.get(r.id, r.at.slice(0, 10))) out.push(p);
  }

  // A franchise where every title is now completed, the last one recently.
  const franchises = db
    .prepare(
      `SELECT f.id, f.name, COUNT(*) AS n,
              SUM(CASE WHEN r.status = 'completed' THEN 1 ELSE 0 END) AS done,
              MAX(substr(COALESCE(r.last_watched_at, r.watched_on), 1, 10)) AS at
         FROM franchise f JOIN franchise_member fm ON fm.franchise_id = f.id LEFT JOIN review r ON r.media_id = fm.media_id
        GROUP BY f.id HAVING n >= 2 AND done = n AND at >= ?`,
    )
    .all(since) as { id: number; name: string; n: number; at: string }[];
  for (const f of franchises) {
    const p: JournalPrompt = { key: `franchise:${f.id}:${f.at}`, kind: "franchise", text: `You've now completed all ${f.n} titles in ${f.name}. How does the whole journey look from here?`, because: `Every title in the franchise is completed (last on ${f.at})`, mediaId: null, franchiseId: f.id, href: `/franchises/${f.id}`, at: f.at };
    if (keep(p) && !wroteAboutFranchise.get(f.id, f.at)) out.push(p);
  }

  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** The one prompt to show now, if any. */
export const currentJournalPrompt = (db: DB = getDb()): JournalPrompt | null => journalPrompts(db)[0] ?? null;

/** Dismiss a prompt for good. */
export function dismissJournalPrompt(key: string, db: DB = getDb()) {
  if (!/^(finished|rewatch|franchise):\d+:[\d-]{4,10}$/.test(key)) throw new RepoError("invalid", "That isn't a journal prompt.");
  db.prepare(`INSERT OR IGNORE INTO journal_prompt_dismissal (prompt_key, dismissed_at) VALUES (?, ?)`).run(key, nowIso());
  return { dismissed: key };
}
