import { getDb, type DB } from "../db";
import { RepoError } from "../errors";

/**
 * Spoiler preferences (Sprint 05). Stored in the existing `app_setting` table under `spoiler.*`
 * keys, so they travel with every backup that already carries settings. Reading never writes.
 *
 *  - `spoiler.showKnownCharacters` (default TRUE = the Sprint 04 behaviour): a character you rated,
 *    favourited or wrote a note about is listed (characters, Arena, leaderboards) even before their
 *    recorded first appearance. Turn it off to hide them like any other character.
 *  - `spoiler.adaptationReveal` (default FALSE = the Sprint 04 behaviour, adaptations never share
 *    progress): when on, progress in one work reveals the matching part of the other only through
 *    mappings you marked EXACT or your own ("user"). Approximate/unknown mappings never reveal.
 *  - `spoiler.finishedTitles`: titles you told us you finished although episode/chapter history is
 *    incomplete. For spoilers only, every RELEASED part counts as seen while the title's status is
 *    "completed". Nothing is marked watched and no watch date is invented.
 */
export interface SpoilerPrefs {
  showKnownCharacters: boolean;
  adaptationReveal: boolean;
  finishedTitles: number[];
}
const KEYS = { showKnownCharacters: "spoiler.showKnownCharacters", adaptationReveal: "spoiler.adaptationReveal", finishedTitles: "spoiler.finishedTitles" } as const;
export const SPOILER_PREF_DEFAULTS: SpoilerPrefs = { showKnownCharacters: true, adaptationReveal: false, finishedTitles: [] };

const read = (db: DB, key: string): unknown => {
  try {
    const v = (db.prepare(`SELECT value FROM app_setting WHERE key = ?`).get(key) as { value: string } | undefined)?.value;
    return v == null ? undefined : JSON.parse(v);
  } catch {
    return undefined;
  }
};
const write = (db: DB, key: string, value: unknown) =>
  db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(key, JSON.stringify(value), new Date().toISOString());

export function getSpoilerPrefs(db: DB = getDb()): SpoilerPrefs {
  const known = read(db, KEYS.showKnownCharacters);
  const adapt = read(db, KEYS.adaptationReveal);
  const fin = read(db, KEYS.finishedTitles);
  return {
    showKnownCharacters: typeof known === "boolean" ? known : SPOILER_PREF_DEFAULTS.showKnownCharacters,
    adaptationReveal: typeof adapt === "boolean" ? adapt : SPOILER_PREF_DEFAULTS.adaptationReveal,
    finishedTitles: Array.isArray(fin) ? [...new Set(fin.filter((x): x is number => Number.isInteger(x) && x > 0))] : [],
  };
}

export function setSpoilerPrefs(patch: { showKnownCharacters?: boolean; adaptationReveal?: boolean }, db: DB = getDb()): SpoilerPrefs {
  if (patch.showKnownCharacters !== undefined) write(db, KEYS.showKnownCharacters, !!patch.showKnownCharacters);
  if (patch.adaptationReveal !== undefined) write(db, KEYS.adaptationReveal, !!patch.adaptationReveal);
  return getSpoilerPrefs(db);
}

/** The per-title "I finished this" spoiler setting. Only allowed on a title marked completed. */
export function setTreatAsFinished(mediaId: number, on: boolean, db: DB = getDb()): { mediaId: number; on: boolean; before: boolean } {
  const m = db.prepare(`SELECT m.id, r.status FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.id = ?`).get(mediaId) as { id: number; status: string | null } | undefined;
  if (!m) throw new RepoError("not_found", "That title no longer exists.");
  if (on && m.status !== "completed") throw new RepoError("invalid", "Mark the title completed first. This setting only covers titles you've finished.");
  const cur = getSpoilerPrefs(db).finishedTitles;
  const before = cur.includes(mediaId);
  const next = on ? [...new Set([...cur, mediaId])] : cur.filter((x) => x !== mediaId);
  write(db, KEYS.finishedTitles, next.sort((a, b) => a - b));
  return { mediaId, on, before };
}

/** For progressFor: titles whose released parts all count as seen (status checked there). */
export function finishedTitleSet(db: DB): Set<number> {
  return new Set(getSpoilerPrefs(db).finishedTitles);
}
