/**
 * Sprint 05: ids stored inside JSON columns, kept by stable reference in backups and fingerprints.
 *
 * - tournament_log.detail holds tournament_entrant ids (from, to, previousWinner, champion, order[],
 *   matches[].a/b/winner). An entrant is identified by (tournament, seed), so inside a log row (which
 *   already names its tournament) an entrant id becomes "#seed:<n>".
 * - matchup.factors holds story positions ({ mediaId, episodeId?, unitId? }) in aPos, bPos and each
 *   factor's position. They become { media: <uid>, episode: <title uid|segment position|number>,
 *   unit: <title uid|kind|continuity|number> }.
 *
 * An id that doesn't resolve is kept as "#orphan:<id>" (entrants) or dropped to null (positions: the
 * factor's own text still says what it meant). No "@/" imports: plain Node scripts use this too.
 */
import type Database from "better-sqlite3";

type DB = Database.Database;
type J = Record<string, unknown>;
const S = String.fromCharCode(31);

const ENTRANT_KEYS = ["from", "to", "previousWinner", "champion", "was"];

function parse(s: unknown): unknown {
  if (typeof s !== "string") return s;
  try { return JSON.parse(s); } catch { return undefined; }
}

function mapEntrants(detail: J, f: (v: unknown) => unknown): J {
  const o: J = { ...detail };
  for (const k of ENTRANT_KEYS) if (o[k] != null) o[k] = f(o[k]);
  if (Array.isArray(o.order)) o.order = o.order.map((v) => (v == null ? v : f(v)));
  if (Array.isArray(o.matches)) o.matches = (o.matches as J[]).map((m) => (m && typeof m === "object" ? { ...m, a: m.a == null ? m.a : f(m.a), b: m.b == null ? m.b : f(m.b), winner: m.winner == null ? m.winner : f(m.winner) } : m));
  return o;
}

/** tournament_log.detail → entrant ids as "#seed:<n>". Returns the input unchanged if it isn't JSON. */
export function tournamentDetailOut(db: DB, tournamentId: number, detail: unknown): unknown {
  const d = parse(detail);
  if (!d || typeof d !== "object" || Array.isArray(d)) return detail;
  const seed = db.prepare(`SELECT seed FROM tournament_entrant WHERE id = ? AND tournament_id = ?`);
  const out = mapEntrants(d as J, (v) => {
    if (typeof v !== "number") return v;
    const r = seed.get(v, tournamentId) as { seed: number } | undefined;
    return r ? `#seed:${r.seed}` : `#orphan:${Math.abs(v)}`;
  });
  return JSON.stringify(out);
}

/** The inverse of tournamentDetailOut, against the (restored) tournament's entrants. */
export function tournamentDetailIn(db: DB, tournamentId: number, detail: unknown): unknown {
  const d = parse(detail);
  if (!d || typeof d !== "object" || Array.isArray(d)) return detail;
  const byseed = db.prepare(`SELECT id FROM tournament_entrant WHERE tournament_id = ? AND seed = ? ORDER BY id LIMIT 1`);
  const out = mapEntrants(d as J, (v) => {
    if (typeof v !== "string") return v;
    let m = /^#seed:(-?\d+)$/.exec(v);
    if (m) return (byseed.get(tournamentId, Number(m[1])) as { id: number } | undefined)?.id ?? null;
    m = /^#orphan:(-?\d+)$/.exec(v);
    if (m) { const old = Number(m[1]); return db.prepare(`SELECT 1 FROM tournament_entrant WHERE id = ?`).get(old) ? -old : old; } // pointed nowhere: kept, never another entrant
    return v;
  });
  return JSON.stringify(out);
}

function mapPositions(st: J, f: (p: J) => J | null): J {
  const o: J = { ...st };
  for (const k of ["aPos", "bPos"]) if (o[k] && typeof o[k] === "object") o[k] = f(o[k] as J);
  if (Array.isArray(o.factors)) o.factors = (o.factors as J[]).map((x) => (x && typeof x === "object" && x.position && typeof x.position === "object" ? { ...x, position: f(x.position as J) } : x));
  return o;
}

/** matchup.factors → story positions by stable reference. */
export function matchupFactorsOut(db: DB, factors: unknown): unknown {
  const d = parse(factors);
  if (!d || typeof d !== "object") return factors;
  if (Array.isArray(d)) return factors; // legacy array form holds no positions at the top level
  const media = db.prepare(`SELECT uid FROM media WHERE id = ?`);
  const ep = db.prepare(`SELECT m.uid || char(31) || s.position || char(31) || e.number AS ref FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE e.id = ?`);
  const unit = db.prepare(`SELECT m.uid || char(31) || u.kind || char(31) || COALESCE(u.continuity, '') || char(31) || u.number AS ref FROM reading_unit u JOIN media m ON m.id = u.media_id WHERE u.id = ?`);
  const out = mapPositions(d as J, (p) => {
    if (typeof p.mediaId !== "number") return p;
    const m = (media.get(p.mediaId) as { uid: string } | undefined)?.uid;
    if (!m) return null;
    const o: J = { media: m };
    if (typeof p.episodeId === "number") o.episode = (ep.get(p.episodeId) as { ref: string } | undefined)?.ref ?? null;
    if (typeof p.unitId === "number") o.unit = (unit.get(p.unitId) as { ref: string } | undefined)?.ref ?? null;
    return o;
  });
  return JSON.stringify(out);
}

/** The inverse of matchupFactorsOut. A position whose title isn't in this library becomes null. */
export function matchupFactorsIn(db: DB, factors: unknown): unknown {
  const d = parse(factors);
  if (!d || typeof d !== "object" || Array.isArray(d)) return factors;
  const media = db.prepare(`SELECT id FROM media WHERE uid = ?`);
  const ep = db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE m.uid = ? AND s.position = ? AND e.number = ?`);
  const unit = db.prepare(`SELECT u.id FROM reading_unit u JOIN media m ON m.id = u.media_id WHERE m.uid = ? AND u.kind = ? AND COALESCE(u.continuity, '') = ? AND u.number = ?`);
  const out = mapPositions(d as J, (p) => {
    if (typeof p.media !== "string") return p;
    const mediaId = (media.get(p.media) as { id: number } | undefined)?.id;
    if (mediaId == null) return null;
    const o: J = { mediaId };
    if (typeof p.episode === "string") { const [u, pos, n] = p.episode.split(S); o.episodeId = (ep.get(u, Number(pos), Number(n)) as { id: number } | undefined)?.id ?? null; }
    else if ("episode" in p) o.episodeId = null;
    if (typeof p.unit === "string") { const [u, k, c, n] = p.unit.split(S); o.unitId = (unit.get(u, k, c, Number(n)) as { id: number } | undefined)?.id ?? null; }
    else if ("unit" in p) o.unitId = null;
    return o;
  });
  return JSON.stringify(out);
}
