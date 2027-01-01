import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, camel, halfStar, mediaRef, newUid, now, one, type Row } from "./util";
import { deleteUndoable } from "./exactDelete";

/**
 * Franchises/universes and relations between works. A book and its film are RELATED (an
 * adaptation), never duplicates: nothing here merges titles. Provider-suggested relations are
 * stored apart from yours (source = 'provider'); hiding one is a correction you can undo.
 */
export type Relation = "sequel" | "prequel" | "spin_off" | "adaptation" | "source" | "remake" | "reboot" | "shared_universe" | "alternate" | "side_story" | "related" | "companion" | "alternate_timeline" | "user_defined";
export const RELATIONS: Relation[] = ["sequel", "prequel", "spin_off", "adaptation", "source", "remake", "reboot", "shared_universe", "alternate", "side_story", "related", "companion", "alternate_timeline", "user_defined"];
export const RELATION_LABEL: Record<Relation, string> = {
  sequel: "Sequel", prequel: "Prequel", spin_off: "Spin-off", adaptation: "Adaptation", source: "Source material", remake: "Remake",
  reboot: "Reboot", shared_universe: "Same universe", alternate: "Alternate version", side_story: "Side story", related: "Related",
  // Sprint 04 (migration 30)
  companion: "Companion", alternate_timeline: "Alternate timeline", user_defined: "Your link",
};
/** The reverse, shown from the other title's point of view. */
export const INVERSE: Record<Relation, Relation> = { sequel: "prequel", prequel: "sequel", spin_off: "source", adaptation: "source", source: "adaptation", remake: "source", reboot: "source", shared_universe: "shared_universe", alternate: "alternate", side_story: "source", related: "related", companion: "companion", alternate_timeline: "alternate_timeline", user_defined: "user_defined" };

export interface RelationView {
  id: number;
  relation: Relation;
  /** As read from this title: "Dune (book) → adaptation → Dune (film)" reads "Adaptation" from the book. */
  direction: "out" | "in";
  other: { id: number; title: string; type: string; year: number | null; posterUrl: string | null; status: string | null };
  source: "user" | "provider";
  provider: string | null;
  hidden: boolean;
  note: string;
  /** The row as stored (for an exact undo of a delete). */
  stored: { fromId: number; toId: number; relation: Relation };
}
export function relationsFor(mediaId: number, opts: { includeHidden?: boolean } = {}, db = getDb()): RelationView[] {
  const rows = all(
    db,
    `SELECT r.*, CASE WHEN r.from_media_id = ? THEN 'out' ELSE 'in' END AS direction, m.id AS oid, m.title, m.type, m.year, m.poster_url, rv.status
     FROM media_relation r JOIN media m ON m.id = CASE WHEN r.from_media_id = ? THEN r.to_media_id ELSE r.from_media_id END LEFT JOIN review rv ON rv.media_id = m.id
     WHERE (r.from_media_id = ? OR r.to_media_id = ?) ${opts.includeHidden ? "" : "AND r.hidden = 0"} ORDER BY r.source = 'user' DESC, m.year, m.title`,
    mediaId, mediaId, mediaId, mediaId,
  );
  // A user relation wins over the same provider relation; show one.
  const seen = new Set<string>();
  const out: RelationView[] = [];
  for (const r of rows) {
    const rel = (r.direction === "out" ? r.relation : INVERSE[r.relation as Relation]) as Relation;
    const k = `${r.oid}:${rel}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ id: Number(r.id), relation: rel, direction: r.direction as "out" | "in", other: { id: Number(r.oid), title: String(r.title), type: String(r.type), year: (r.year as number) ?? null, posterUrl: (r.poster_url as string) ?? null, status: (r.status as string) ?? null }, source: r.source as "user", provider: (r.provider as string) ?? null, hidden: Boolean(r.hidden), note: String(r.note ?? ""), stored: { fromId: Number(r.from_media_id), toId: Number(r.to_media_id), relation: r.relation as Relation } });
  }
  return out;
}
export function addRelation(fromId: number, toId: number, relation: Relation, opts: { note?: string; source?: "user" | "provider"; provider?: string | null } = {}, db = getDb()): RelationView[] {
  if (fromId === toId) throw new RepoError("invalid", "A title can't be related to itself.");
  if (!RELATIONS.includes(relation)) throw new RepoError("invalid", "Unknown relationship.");
  mediaRef(db, fromId);
  mediaRef(db, toId);
  db.prepare(`INSERT INTO media_relation (from_media_id, to_media_id, relation, source, provider, note, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(from_media_id, to_media_id, relation, source) DO UPDATE SET hidden = 0, note = excluded.note`).run(
    fromId, toId, relation, opts.source ?? "user", opts.provider ?? null, opts.note ?? "", now(),
  );
  audit(db, "add_relation", "media", fromId, { to: toId, relation, source: opts.source ?? "user" });
  return relationsFor(fromId, {}, db);
}
/** Your relations are deleted; a provider's is hidden (so a refresh doesn't bring it back). */
export function removeRelation(id: number, db = getDb()) {
  const r = one(db, `SELECT * FROM media_relation WHERE id = ?`, id);
  if (!r) return;
  if (r.source === "provider") db.prepare(`UPDATE media_relation SET hidden = 1 WHERE id = ?`).run(id);
  else db.prepare(`DELETE FROM media_relation WHERE id = ?`).run(id);
  audit(db, r.source === "provider" ? "hide_relation" : "remove_relation", "media", Number(r.from_media_id), { id });
}
export const unhideRelation = (id: number, db = getDb()) => void db.prepare(`UPDATE media_relation SET hidden = 0 WHERE id = ?`).run(id);

// ---- franchises -------------------------------------------------------------------------

export interface FranchiseMember {
  mediaId: number;
  title: string;
  type: string;
  year: number | null;
  posterUrl: string | null;
  status: string | null;
  rating: number | null;
  orderPosition: number | null;
  orderSource: "user" | "provider" | null;
  continuity: string | null;
  note: string;
  source: "user" | "provider";
}
export interface Franchise {
  id: number;
  uid: string;
  name: string;
  kind: "franchise" | "universe" | "series";
  description: string;
  posterUrl: string | null;
  rating: number | null;
  note: string;
  members: FranchiseMember[];
  /** Per kind: how many you've finished of how many are in it (counts per kind, never added across kinds). */
  progress: { type: string; done: number; total: number }[];
}
function load(db: ReturnType<typeof getDb>, r: Row): Franchise {
  const members = all(
    db,
    `SELECT fm.*, m.title, m.type, m.year, m.poster_url, rv.status, rv.rating FROM franchise_member fm JOIN media m ON m.id = fm.media_id LEFT JOIN review rv ON rv.media_id = m.id WHERE fm.franchise_id = ? ORDER BY fm.order_position IS NULL, fm.order_position, m.year, m.title`,
    r.id,
  ).map((x) => {
    const c = camel(x) as unknown as FranchiseMember & { franchiseId?: number; addedAt?: string };
    delete c.franchiseId;
    delete c.addedAt;
    return c;
  });
  const by = new Map<string, { done: number; total: number }>();
  for (const m of members) {
    const p = by.get(m.type) ?? { done: 0, total: 0 };
    p.total++;
    if (m.status === "completed") p.done++;
    by.set(m.type, p);
  }
  const f = camel(r) as unknown as Franchise & { createdAt?: string; updatedAt?: string };
  delete f.createdAt;
  delete f.updatedAt;
  return { ...f, members, progress: [...by].map(([type, p]) => ({ type, ...p })) };
}
export const listFranchises = (db = getDb()): Franchise[] => all(db, `SELECT * FROM franchise ORDER BY name COLLATE NOCASE`).map((r) => load(db, r));
export function getFranchise(id: number, db = getDb()): Franchise {
  const r = one(db, `SELECT * FROM franchise WHERE id = ?`, id);
  if (!r) throw new RepoError("not_found", "That franchise no longer exists.");
  return load(db, r);
}
export const franchisesOf = (mediaId: number, db = getDb()) => all<{ id: number; name: string; kind: string }>(db, `SELECT f.id, f.name, f.kind FROM franchise f JOIN franchise_member fm ON fm.franchise_id = f.id WHERE fm.media_id = ? ORDER BY f.name`, mediaId);

export function createFranchise(input: { name: string; kind?: Franchise["kind"]; description?: string; mediaIds?: number[] }, db = getDb()): Franchise {
  const name = input.name.trim().slice(0, 200);
  if (!name) throw new RepoError("invalid", "Give it a name.");
  const id = db.transaction(() => {
    const { id } = db.prepare(`INSERT INTO franchise (uid, name, kind, description, created_at, updated_at) VALUES (?,?,?,?,?,?) RETURNING id`).get(newUid(), name, input.kind ?? "franchise", input.description ?? "", now(), now()) as { id: number };
    for (const m of input.mediaIds ?? []) addMember(id, m, {}, db);
    audit(db, "create_franchise", "franchise", id, { name });
    return id;
  })();
  return getFranchise(id, db);
}
export function updateFranchise(id: number, patch: { name?: string; kind?: Franchise["kind"]; description?: string; posterUrl?: string | null; rating?: number | null; note?: string }, db = getDb()): Franchise {
  getFranchise(id, db);
  if (patch.rating !== undefined) halfStar(patch.rating);
  const cols: Record<string, string> = { name: "name", kind: "kind", description: "description", posterUrl: "poster_url", rating: "rating", note: "note" };
  const ent = Object.entries(patch).filter(([k]) => k in cols);
  if (ent.length) db.prepare(`UPDATE franchise SET ${ent.map(([k]) => `${cols[k]} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...ent.map(([, v]) => v), now(), id);
  return getFranchise(id, db);
}
export function deleteFranchise(id: number, db = getDb()) {
  const r = deleteUndoable(db, "franchise", { id }, "franchise");
  audit(db, "delete_franchise", "franchise", id, null);
  return r;
}
export function addMember(franchiseId: number, mediaId: number, opts: { continuity?: string | null; note?: string; source?: "user" | "provider" } = {}, db = getDb()) {
  mediaRef(db, mediaId);
  db.prepare(`INSERT OR IGNORE INTO franchise_member (franchise_id, media_id, continuity, note, source, added_at) VALUES (?,?,?,?,?,?)`).run(franchiseId, mediaId, opts.continuity ?? null, opts.note ?? "", opts.source ?? "user", now());
  db.prepare(`UPDATE franchise SET updated_at = ? WHERE id = ?`).run(now(), franchiseId);
}
/** Removes a title from a franchise; Undo puts it back in its exact position. */
export function removeMember(franchiseId: number, mediaId: number, db = getDb()) {
  return deleteUndoable(db, "franchise_member", { franchise_id: franchiseId, media_id: mediaId }, "franchise member");
}
/** Your viewing/reading order. Titles not listed keep no position (shown after, by year). */
export function setOrder(franchiseId: number, mediaIds: number[], db = getDb()): Franchise {
  db.transaction(() => {
    db.prepare(`UPDATE franchise_member SET order_position = NULL, order_source = NULL WHERE franchise_id = ?`).run(franchiseId);
    const up = db.prepare(`UPDATE franchise_member SET order_position = ?, order_source = 'user' WHERE franchise_id = ? AND media_id = ?`);
    mediaIds.forEach((m, i) => up.run(i, franchiseId, m));
  })();
  return getFranchise(franchiseId, db);
}
export function updateMember(franchiseId: number, mediaId: number, patch: { continuity?: string | null; note?: string }, db = getDb()) {
  if (patch.continuity !== undefined) db.prepare(`UPDATE franchise_member SET continuity = ? WHERE franchise_id = ? AND media_id = ?`).run(patch.continuity, franchiseId, mediaId);
  if (patch.note !== undefined) db.prepare(`UPDATE franchise_member SET note = ? WHERE franchise_id = ? AND media_id = ?`).run(patch.note, franchiseId, mediaId);
}
