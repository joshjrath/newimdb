import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { TYPICAL_RUNTIME } from "../../analytics/ledger";
import type { MediaType } from "../../domain/types";
import type { Duration } from "../contracts";

/**
 * How long things take, always labelled by how it's known:
 *   verified  the runtime on record for the title (films: the film; TV/anime: one episode)
 *   user      your own estimate (duration_estimate)
 *   assumed   a typical screen length (film 110 min, TV episode 40, anime episode 24)
 *   unknown   no figure at all
 *
 * Games, books, manga and comics are NEVER given an assumed length: no completion time is
 * invented for them. Only your own estimate makes them plannable by time.
 */

export type EstimateScope = "main" | "full" | "per_unit";
export interface Estimate {
  mediaId: number;
  minutes: number;
  scope: EstimateScope;
  note: string;
  updatedAt: string;
}

const SCREEN = new Set<MediaType>(["movie", "tv", "anime"]);

export function getEstimate(mediaId: number, db: DB = getDb()): Estimate | null {
  const r = db.prepare(`SELECT media_id, minutes, scope, note, updated_at FROM duration_estimate WHERE media_id = ?`).get(mediaId) as
    | { media_id: number; minutes: number; scope: EstimateScope; note: string; updated_at: string }
    | undefined;
  return r ? { mediaId: r.media_id, minutes: r.minutes, scope: r.scope, note: r.note, updatedAt: r.updated_at } : null;
}

/** What a per-unit estimate means for each kind (shown next to the input). */
export const PER_UNIT_LABEL: Record<MediaType, string> = { movie: "per film", tv: "per episode", anime: "per episode", game: "per session", book: "per page", manga: "per chapter", comic: "per issue" };

/** Save your estimate. Returns the previous one so it can be put back exactly. */
export function setEstimate(input: { mediaId: number; minutes: number; scope: EstimateScope; note?: string }, db: DB = getDb()): { before: Estimate | null; after: Estimate } {
  const m = db.prepare(`SELECT id, type FROM media WHERE id = ?`).get(input.mediaId) as { id: number; type: MediaType } | undefined;
  if (!m) throw new RepoError("not_found", "That title doesn't exist.");
  if (!(input.minutes > 0) || !Number.isFinite(input.minutes) || input.minutes > 100_000) throw new RepoError("invalid", "An estimate is a positive number of minutes.");
  if (input.scope === "per_unit" && m.type === "game") throw new RepoError("invalid", "For games, estimate the main story or everything, not per session.");
  const before = getEstimate(input.mediaId, db);
  db.prepare(
    `INSERT INTO duration_estimate (media_id, minutes, scope, note, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(media_id) DO UPDATE SET minutes = excluded.minutes, scope = excluded.scope, note = excluded.note, updated_at = excluded.updated_at`,
  ).run(input.mediaId, Math.round(input.minutes * 10) / 10, input.scope, (input.note ?? "").slice(0, 500), nowIso());
  return { before, after: getEstimate(input.mediaId, db)! };
}

/** Put an estimate back as it was (or remove it if there was none). */
export function restoreEstimate(mediaId: number, before: Estimate | null, db: DB = getDb()) {
  if (!before) db.prepare(`DELETE FROM duration_estimate WHERE media_id = ?`).run(mediaId);
  else
    db.prepare(
      `INSERT INTO duration_estimate (media_id, minutes, scope, note, updated_at) VALUES (?,?,?,?,?)
       ON CONFLICT(media_id) DO UPDATE SET minutes = excluded.minutes, scope = excluded.scope, note = excluded.note, updated_at = excluded.updated_at`,
    ).run(mediaId, before.minutes, before.scope, before.note, before.updatedAt);
  return getEstimate(mediaId, db);
}

const fmt = (min: number) => {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
};
export const formatMinutes = fmt;

export function labelled(minutes: number | null, basis: Duration["basis"], what = ""): Duration {
  if (minutes == null || basis === "unknown") return { minutes: null, basis: "unknown", label: what ? `${what}: no length on record` : "No length on record" };
  const tag = basis === "verified" ? "runtime on record" : basis === "user" ? "your estimate" : "typical length, assumed";
  return { minutes: Math.round(minutes), basis, label: `${fmt(minutes)} (${tag})` };
}

/**
 * Length of ONE unit of a title: a film, an episode, a chapter/issue, a book page.
 * Games have no unit length (a session is as long as you choose).
 */
export function unitDuration(m: { id: number; type: MediaType; runtimeMin: number | null }, est: Estimate | null): Duration {
  if (m.type === "movie") {
    if (est) return labelled(est.minutes, "user"); // any estimate for a film is for the whole film
    if (m.runtimeMin && m.runtimeMin > 0) return labelled(m.runtimeMin, "verified");
    return labelled(TYPICAL_RUNTIME.movie, "assumed");
  }
  if (m.type === "tv" || m.type === "anime") {
    if (est?.scope === "per_unit") return labelled(est.minutes, "user");
    if (m.runtimeMin && m.runtimeMin > 0) return labelled(m.runtimeMin, "verified");
    return labelled(TYPICAL_RUNTIME[m.type], "assumed");
  }
  if ((m.type === "manga" || m.type === "comic" || m.type === "book") && est?.scope === "per_unit") return labelled(est.minutes, "user");
  return labelled(null, "unknown");
}

/**
 * What's left of a whole game or book by your estimate (scaled by recorded progress when known).
 * Null when you haven't given one: never a guessed completion time.
 */
export function remainingByEstimate(type: MediaType, est: Estimate | null, percentDone: number | null, pages: { total: number | null; at: number | null } = { total: null, at: null }): Duration | null {
  if (!est || SCREEN.has(type)) return null;
  if (est.scope === "per_unit") {
    if (type === "book" && pages.total) return labelled(est.minutes * Math.max(0, pages.total - (pages.at ?? 0)), "user");
    return null;
  }
  let left = est.minutes;
  if (type === "book" && pages.total && pages.at != null) left = est.minutes * Math.max(0, 1 - pages.at / pages.total);
  else if (percentDone != null) left = est.minutes * Math.max(0, 1 - percentDone / 100);
  return labelled(left, "user");
}
