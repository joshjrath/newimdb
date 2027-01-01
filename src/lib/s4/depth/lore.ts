import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { deleteUndoable } from "../../repo/eco/exactDelete";
import { all, mediaRef, newUid, now, one } from "../../repo/eco/util";
import type { SubjectCard } from "../contracts";
import { loreVisible, resolveSubjectMap, shieldOn } from "./reveal";

/**
 * Factions, organizations, teams, locations, powers, items and events — structured, linked to
 * characters, titles and each other. Spoiler-aware: an entity (or a single link) with a reveal
 * point beyond your progress is withheld on the server.
 */
export const LORE_KINDS = ["faction", "organization", "team", "location", "power", "item", "event", "other"] as const;
export type LoreKind = (typeof LORE_KINDS)[number];
export const LORE_LABEL: Record<LoreKind, string> = { faction: "Faction", organization: "Organization", team: "Team", location: "Location", power: "Power", item: "Item", event: "Event", other: "Other" };

const parseList = (s: unknown): string[] => {
  try {
    const v = JSON.parse(String(s ?? "[]"));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

export interface LoreItem {
  id: number;
  kind: LoreKind;
  name: string;
  aliases: string[];
  imageUrl: string | null;
  franchise: { id: number; name: string } | null;
  links: number;
}
export function listLore(opts: { kind?: LoreKind; franchiseId?: number; q?: string; reveal?: boolean } = {}, db: DB = getDb()): { items: LoreItem[]; hidden: number } {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.kind) where.push(`e.kind = ?`), args.push(opts.kind);
  if (opts.franchiseId) where.push(`e.franchise_id = ?`), args.push(opts.franchiseId);
  const rows = all<Record<string, unknown>>(
    db,
    `SELECT e.*, f.name AS fname, (SELECT COUNT(*) FROM lore_link l WHERE l.entity_id = e.id) AS links FROM lore_entity e LEFT JOIN franchise f ON f.id = e.franchise_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY f.name COLLATE NOCASE, e.kind, e.name COLLATE NOCASE LIMIT 2000`,
    ...args,
  );
  const vis = loreVisible(rows, db, opts.reveal ? false : shieldOn(db));
  const term = opts.q?.trim().toLowerCase() ?? "";
  const shown = rows.filter((_, i) => vis[i]).filter((r) => !term || String(r.name).toLowerCase().includes(term) || parseList(r.aliases).some((a) => a.toLowerCase().includes(term)));
  return {
    items: shown.map((r) => ({ id: Number(r.id), kind: r.kind as LoreKind, name: String(r.name), aliases: parseList(r.aliases), imageUrl: (r.image_url as string) ?? null, franchise: r.franchise_id ? { id: Number(r.franchise_id), name: String(r.fname) } : null, links: Number(r.links) })),
    hidden: vis.filter((v) => !v).length,
  };
}

export interface LoreView {
  id: number;
  hidden: false;
  kind: LoreKind;
  name: string;
  aliases: string[];
  description: string;
  imageUrl: string | null;
  note: string;
  franchise: { id: number; name: string } | null;
  reveal: { mediaId: number | null; episodeId: number | null; unitId: number | null };
  links: { id: number; relation: string; note: string; card: SubjectCard }[];
  /** Links pointing here from other entities ("part of", "located in"…). */
  backlinks: { id: number; relation: string; card: SubjectCard }[];
  withheld: number;
}
export function getLore(id: number, opts: { reveal?: boolean } = {}, db: DB = getDb()): LoreView | { hidden: true } {
  const r = one<Record<string, unknown>>(db, `SELECT e.*, f.name AS fname FROM lore_entity e LEFT JOIN franchise f ON f.id = e.franchise_id WHERE e.id = ?`, id);
  if (!r) throw new RepoError("not_found", "That entry no longer exists.");
  const shield = opts.reveal ? false : shieldOn(db);
  // Withheld: nothing about the entry (not even its id) — the page already knows which URL it is.
  if (!loreVisible([r], db, shield)[0]) return { hidden: true };
  const linkRows = all<Record<string, unknown>>(db, `SELECT id, subject, subject_id, relation, note, reveal_episode_id, reveal_unit_id FROM lore_link WHERE entity_id = ? ORDER BY subject, relation, id`, id);
  const linkVis = loreVisible(linkRows, db, shield);
  let withheld = 0;
  const ok = linkRows.filter((_, i) => (linkVis[i] ? true : (withheld++, false)));
  const cardOf = resolveSubjectMap(ok.map((l) => ({ subject: l.subject as "character" | "media" | "lore", id: Number(l.subject_id) })), db, { reveal: !shield });
  const links = ok.flatMap((l) => {
    const card = cardOf.get(`${l.subject}:${l.subject_id}`);
    if (!card || card.withheld) return card?.withheld ? (withheld++, []) : [];
    return [{ id: Number(l.id), relation: String(l.relation), note: String(l.note ?? ""), card }];
  });
  const backRows = all<Record<string, unknown>>(db, `SELECT l.id, l.entity_id, l.relation, l.reveal_episode_id, l.reveal_unit_id FROM lore_link l WHERE l.subject = 'lore' AND l.subject_id = ?`, id);
  const backVis = loreVisible(backRows, db, shield);
  const backCards = resolveSubjectMap(backRows.map((b) => ({ subject: "lore" as const, id: Number(b.entity_id) })), db, { reveal: !shield });
  const backlinks = backRows.flatMap((b, i) => {
    const card = backCards.get(`lore:${b.entity_id}`);
    if (!backVis[i] || !card || card.withheld) return (withheld++, []);
    return [{ id: Number(b.id), relation: String(b.relation), card }];
  });
  return {
    id, hidden: false, kind: r.kind as LoreKind, name: String(r.name), aliases: parseList(r.aliases), description: String(r.description ?? ""), imageUrl: (r.image_url as string) ?? null, note: String(r.note ?? ""),
    franchise: r.franchise_id ? { id: Number(r.franchise_id), name: String(r.fname) } : null,
    reveal: { mediaId: (r.reveal_media_id as number) ?? null, episodeId: (r.reveal_episode_id as number) ?? null, unitId: (r.reveal_unit_id as number) ?? null },
    links, backlinks, withheld,
  };
}

export interface LoreInput {
  kind: LoreKind;
  name: string;
  aliases?: string[];
  description?: string;
  imageUrl?: string | null;
  franchiseId?: number | null;
  revealMediaId?: number | null;
  revealEpisodeId?: number | null;
  revealUnitId?: number | null;
  note?: string;
}
function checkReveal(db: DB, i: Partial<LoreInput>) {
  if (i.revealMediaId) mediaRef(db, i.revealMediaId);
  if (i.revealEpisodeId && !one(db, `SELECT 1 FROM episode WHERE id = ?`, i.revealEpisodeId)) throw new RepoError("not_found", "That episode no longer exists.");
  if (i.revealUnitId && !one(db, `SELECT 1 FROM reading_unit WHERE id = ?`, i.revealUnitId)) throw new RepoError("not_found", "That chapter no longer exists.");
  if (i.franchiseId && !one(db, `SELECT 1 FROM franchise WHERE id = ?`, i.franchiseId)) throw new RepoError("not_found", "That franchise no longer exists.");
}
export function addLore(i: LoreInput, db: DB = getDb()) {
  const name = i.name.trim().slice(0, 200);
  if (!name) throw new RepoError("invalid", "Give it a name.");
  checkReveal(db, i);
  const r = db.prepare(
    `INSERT INTO lore_entity (uid, franchise_id, kind, name, aliases, description, image_url, reveal_media_id, reveal_episode_id, reveal_unit_id, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`,
  ).get(newUid(), i.franchiseId ?? null, i.kind, name, JSON.stringify((i.aliases ?? []).map((a) => a.trim()).filter(Boolean).slice(0, 30)), (i.description ?? "").slice(0, 10000), i.imageUrl ?? null, i.revealMediaId ?? null, i.revealEpisodeId ?? null, i.revealUnitId ?? null, (i.note ?? "").slice(0, 10000), now(), now()) as { id: number };
  audit(db, "lore_add", "lore", r.id, { kind: i.kind });
  return { id: r.id };
}
export function updateLore(id: number, patch: Partial<LoreInput>, db: DB = getDb()) {
  const before = one<Record<string, unknown>>(db, `SELECT * FROM lore_entity WHERE id = ?`, id);
  if (!before) throw new RepoError("not_found", "That entry no longer exists.");
  checkReveal(db, patch);
  const cols: Record<string, string> = { kind: "kind", name: "name", aliases: "aliases", description: "description", imageUrl: "image_url", franchiseId: "franchise_id", revealMediaId: "reveal_media_id", revealEpisodeId: "reveal_episode_id", revealUnitId: "reveal_unit_id", note: "note" };
  const ent = Object.entries(patch).filter(([k, v]) => k in cols && v !== undefined);
  if (patch.name !== undefined && !patch.name.trim()) throw new RepoError("invalid", "Give it a name.");
  if (ent.length) db.prepare(`UPDATE lore_entity SET ${ent.map(([k]) => `${cols[k]} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...ent.map(([k, v]) => (k === "aliases" ? JSON.stringify(v) : v)), now(), id);
  return { before };
}
export const deleteLore = (id: number, db: DB = getDb()) => deleteUndoable(db, "lore_entity", { id }, "lore entry");

export function linkLore(i: { entityId: number; subject: "character" | "media" | "lore"; subjectId: number; relation?: string; revealEpisodeId?: number | null; revealUnitId?: number | null; note?: string }, db: DB = getDb()) {
  if (!one(db, `SELECT 1 FROM lore_entity WHERE id = ?`, i.entityId)) throw new RepoError("not_found", "That entry no longer exists.");
  const table = { character: "character", media: "media", lore: "lore_entity" }[i.subject];
  if (!one(db, `SELECT 1 FROM ${table} WHERE id = ?`, i.subjectId)) throw new RepoError("not_found", "That no longer exists.");
  if (i.subject === "lore" && i.subjectId === i.entityId) throw new RepoError("invalid", "An entry can't link to itself.");
  const rel = (i.relation ?? "member").trim().slice(0, 60) || "member";
  const r = db.prepare(`INSERT OR IGNORE INTO lore_link (entity_id, subject, subject_id, relation, reveal_episode_id, reveal_unit_id, note, created_at) VALUES (?,?,?,?,?,?,?,?) RETURNING id`).get(
    i.entityId, i.subject, i.subjectId, rel, i.revealEpisodeId ?? null, i.revealUnitId ?? null, (i.note ?? "").slice(0, 2000), now(),
  ) as { id: number } | undefined;
  if (!r) throw new RepoError("conflict", "That link already exists.");
  return { id: r.id };
}
export const unlinkLore = (id: number, db: DB = getDb()) => deleteUndoable(db, "lore_link", { id }, "lore link");

/** Lore for a title page: entities linked to the title or its characters (spoiler-safe). */
export function loreForMedia(mediaId: number, db: DB = getDb()): LoreItem[] {
  const ids = all<{ id: number }>(
    db,
    `SELECT DISTINCT e.id FROM lore_entity e JOIN lore_link l ON l.entity_id = e.id
      WHERE (l.subject = 'media' AND l.subject_id = ?) OR (l.subject = 'character' AND l.subject_id IN (SELECT character_id FROM character_role WHERE media_id = ?))
         OR e.franchise_id IN (SELECT franchise_id FROM franchise_member WHERE media_id = ?)`,
    mediaId, mediaId, mediaId,
  ).map((r) => r.id);
  if (!ids.length) return [];
  const all_ = listLore({}, db).items;
  const set = new Set(ids);
  return all_.filter((i) => set.has(i.id));
}
