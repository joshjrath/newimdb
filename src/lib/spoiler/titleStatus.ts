import { getDb, type DB } from "../db";
import { progressFor } from "./shield";
import { getSpoilerPrefs } from "./prefs";

/**
 * How the Spoiler Shield reads one title, in words, for the title page ("Why are things hidden?").
 * Read-only. `canTreatAsFinished` offers the "I finished this" setting exactly when it would help:
 * the title is marked completed but per-episode/chapter history has gaps.
 */
export interface TitleSpoilerStatus {
  mediaId: number;
  shield: boolean;
  completed: boolean;
  /** Per-episode/chapter marks exist. */
  tracked: boolean;
  frontier: number | null;
  total: number;
  /** Completed, but the marks stop short of the end (only the contiguous run counts). */
  completionUnverified: boolean;
  treatedAsFinished: boolean;
  revealAll: boolean;
  canTreatAsFinished: boolean;
  viaAdaptation: { mediaId: number; title: string; upTo: number } | null;
  /** One or two sentences explaining what is shown. */
  explanation: string;
}

export function titleSpoilerStatus(mediaId: number, db: DB = getDb()): TitleSpoilerStatus {
  const p = progressFor([mediaId], db).get(mediaId);
  let shield = true;
  try {
    shield = (JSON.parse((db.prepare(`SELECT value FROM app_setting WHERE key = 'spoilerShield'`).get() as { value: string } | undefined)?.value ?? "true") as boolean) !== false;
  } catch {
    shield = true;
  }
  const prefs = getSpoilerPrefs(db);
  const completed = Boolean(p?.finished);
  const treated = Boolean(p?.treatedAsFinished) && prefs.finishedTitles.includes(mediaId);
  const via = p?.viaAdaptation ? { ...p.viaAdaptation, title: ((db.prepare(`SELECT title FROM media WHERE id = ?`).get(p.viaAdaptation.mediaId) as { title: string } | undefined)?.title ?? "its adaptation") } : null;
  const unverified = Boolean(p?.completionUnverified);
  const explanation = !shield
    ? "The Spoiler Shield is off: everything is shown."
    : treated
      ? "You said you finished this: every released episode or chapter counts as seen for spoilers. Nothing was marked watched and no dates were added."
      : p?.revealAll
        ? "You've finished this, so nothing on it is hidden."
        : unverified
          ? `Marked completed, but your episode/chapter marks stop at ${p?.frontier ?? 0} of ${p?.total ?? 0}. Only that unbroken run counts, so later characters, moments and episode titles stay hidden.`
          : via
            ? `Revealed up to position ${via.upTo} through your exact mappings with ${via.title}.`
            : p?.frontier
              ? `Shown up to where you've got without a gap (${p.frontier} of ${p.total}). Anything later stays hidden.`
              : "Nothing after the start is shown until you begin.";
  return {
    mediaId, shield, completed, tracked: Boolean(p?.tracked), frontier: p?.frontier ?? null, total: p?.total ?? 0, completionUnverified: unverified,
    treatedAsFinished: treated, revealAll: Boolean(p?.revealAll), canTreatAsFinished: completed && (unverified || treated), viaAdaptation: via, explanation,
  };
}
