import { getDb, type DB } from "../../db";
import { MEDIA_TYPES, type MediaType } from "../../domain/types";
import { RepoError } from "../../errors";
import { listCharacterItems, type Role } from "../../s4/depth/characters";
import { characterVisibility, loreVisible, resolveSubjectMap, shieldOn } from "../../s4/depth/reveal";
import type { SubjectRef } from "../../s4/contracts";

/**
 * Drafts and tournaments point at records you already have: titles, characters, franchises and
 * factions (lore entries of a faction/organization/team kind), or a custom entry you type.
 *
 * Spoiler rule: everything here goes through the depth area's single rule (characterVisibility /
 * loreVisible / resolveSubjectMap). A character the Spoiler Shield withholds is never offered in a
 * search, can't be picked, and if it's already part of a draft or bracket it is shown as an opaque
 * "Hidden character" placeholder — its name and artwork never leave the server. `reveal: true` is
 * the `?spoilers=1` path only.
 */

export const ENTITIES = ["media", "character", "franchise", "faction", "custom"] as const;
export type Entity = (typeof ENTITIES)[number];
export const FACTION_KINDS = ["faction", "organization", "team"] as const;

/** What a draft's pool (or a tournament entrant search) draws from. */
export const POOLS = ["character", "anime", "movie", "tv", "game", "reading", "media", "franchise", "faction", "mixed"] as const;
export type Pool = (typeof POOLS)[number];
export const POOL_LABEL: Record<Pool, string> = {
  character: "Characters", anime: "Anime", movie: "Movies", tv: "TV shows", game: "Games", reading: "Books, manga & comics",
  media: "Any title", franchise: "Franchises", faction: "Factions & teams", mixed: "Anything",
};
const POOL_KINDS: Partial<Record<Pool, MediaType[]>> = {
  anime: ["anime"], movie: ["movie"], tv: ["tv"], game: ["game"], reading: ["book", "manga", "comic"], media: [...MEDIA_TYPES],
};

export interface EntityRef {
  entity: Entity;
  entityId?: number | null;
  customLabel?: string | null;
}

/** A display card, already spoiler-checked. `withheld` cards carry no name, image or link. */
export interface PlayCard {
  entity: Entity;
  /** 0 when withheld (the real id never leaves the server). */
  entityId: number | null;
  title: string;
  subtitle: string | null;
  imageUrl: string | null;
  href: string | null;
  withheld: boolean;
  /** The record was deleted after it was added; the slot stays so history is intact. */
  missing?: boolean;
}

const subjectOf = (e: Entity): SubjectRef["subject"] | null => (e === "faction" ? "lore" : e === "custom" ? null : e);
const keyOf = (r: EntityRef) => `${r.entity}:${r.entityId ?? ""}:${(r.customLabel ?? "").trim().toLowerCase()}`;

/** Same thing? (custom entries compare by label, case-insensitively). */
export const sameRef = (a: EntityRef, b: EntityRef) => keyOf(a) === keyOf(b);

const MISSING_LABEL: Record<Entity, string> = { media: "Removed title", character: "Removed character", franchise: "Removed franchise", faction: "Removed faction", custom: "Custom entry" };

/** Resolve refs to spoiler-safe cards, in order. */
export function cardsFor(refs: EntityRef[], opts: { reveal?: boolean } = {}, db: DB = getDb()): PlayCard[] {
  const subj: SubjectRef[] = [];
  for (const r of refs) {
    const s = subjectOf(r.entity);
    if (s && r.entityId) subj.push({ subject: s, id: r.entityId });
  }
  const map = resolveSubjectMap(subj, db, { reveal: opts.reveal });
  return refs.map((r): PlayCard => {
    if (r.entity === "custom") return { entity: "custom", entityId: null, title: (r.customLabel ?? "").trim() || "Custom entry", subtitle: "Custom", imageUrl: null, href: null, withheld: false };
    const c = map.get(`${subjectOf(r.entity)}:${r.entityId}`);
    if (!c) return { entity: r.entity, entityId: r.entityId ?? null, title: MISSING_LABEL[r.entity], subtitle: null, imageUrl: null, href: null, withheld: false, missing: true };
    if (c.withheld) return { entity: r.entity, entityId: 0, title: r.entity === "character" ? "Hidden character" : r.entity === "faction" ? "Hidden faction" : c.title, subtitle: null, imageUrl: null, href: null, withheld: true };
    return { entity: r.entity, entityId: r.entityId ?? null, title: c.title, subtitle: c.subtitle ?? null, imageUrl: c.imageUrl ?? null, href: c.href ?? null, withheld: false };
  });
}

export interface Restriction {
  /** Characters only: a role on a title you've reached (e.g. antagonist for a villains draft). */
  role?: Role | null;
  /** Limit titles/characters to these formats. */
  kinds?: MediaType[] | null;
  /** Only things in this franchise. */
  franchiseId?: number | null;
}

type Row = Record<string, unknown>;

/**
 * Is this ref allowed in this pool under these restrictions, and visible? Throws a friendly
 * error otherwise. A hidden character gets the same "not found" message as a missing one, so the
 * error can't be used to probe whether a spoiler exists.
 */
export function assertEligible(pool: Pool, ref: EntityRef, rx: Restriction = {}, opts: { reveal?: boolean } = {}, db: DB = getDb()) {
  const shield = opts.reveal ? false : shieldOn(db);
  if (ref.entity === "custom") {
    if (!(ref.customLabel ?? "").trim()) throw new RepoError("invalid", "Give the custom entry a name.");
    if (pool !== "mixed") throw new RepoError("invalid", "Custom entries are allowed in an “Anything” pool only.");
    return;
  }
  if (!ref.entityId) throw new RepoError("invalid", "Pick something from your library.");
  const okPool =
    pool === "mixed" ||
    (pool === "character" && ref.entity === "character") ||
    (pool === "franchise" && ref.entity === "franchise") ||
    (pool === "faction" && ref.entity === "faction") ||
    (POOL_KINDS[pool] && ref.entity === "media");
  if (!okPool) throw new RepoError("invalid", `This draft's pool is ${POOL_LABEL[pool].toLowerCase()}.`);
  const notFound = () => new RepoError("not_found", "That isn't in your library (or it's hidden by the Spoiler Shield).");
  const id = ref.entityId;
  switch (ref.entity) {
    case "media": {
      const m = db.prepare(`SELECT id, type FROM media WHERE id = ?`).get(id) as { id: number; type: MediaType } | undefined;
      if (!m) throw notFound();
      const kinds = rx.kinds?.length ? rx.kinds : POOL_KINDS[pool];
      if (kinds && !kinds.includes(m.type)) throw new RepoError("invalid", "That format isn't allowed in this draft.");
      if (rx.franchiseId && !db.prepare(`SELECT 1 FROM franchise_member WHERE franchise_id = ? AND media_id = ?`).get(rx.franchiseId, id)) throw new RepoError("invalid", "That title isn't in this draft's franchise.");
      return;
    }
    case "character": {
      if (!db.prepare(`SELECT 1 FROM character WHERE id = ?`).get(id)) throw notFound();
      const v = characterVisibility([id], db, shield).get(id);
      if (!v || !v.visible) throw notFound();
      if (rx.role || rx.kinds?.length || rx.franchiseId) {
        // Same rule as the character list's filters: only appearances on titles you've reached count.
        const revealed = new Set(v.appearances.filter((a) => a.revealed).map((a) => a.mediaId));
        const apps = (db.prepare(`SELECT cr.media_id, cr.role, m.type FROM character_role cr JOIN media m ON m.id = cr.media_id WHERE cr.character_id = ?`).all(id) as { media_id: number; role: string; type: MediaType }[]).filter((a) => revealed.has(a.media_id));
        if (rx.role && !apps.some((a) => a.role === rx.role)) throw new RepoError("invalid", `This draft only allows ${rx.role} characters.`);
        if (rx.kinds?.length && !apps.some((a) => rx.kinds!.includes(a.type))) throw new RepoError("invalid", "That character isn't from a format this draft allows.");
        if (rx.franchiseId) {
          const inFr = ok(db, `SELECT 1 FROM character WHERE id = ? AND franchise_id = ?`, id, rx.franchiseId) || apps.some((a) => ok(db, `SELECT 1 FROM franchise_member WHERE franchise_id = ? AND media_id = ?`, rx.franchiseId, a.media_id));
          if (!inFr) throw new RepoError("invalid", "That character isn't in this draft's franchise.");
        }
      }
      return;
    }
    case "franchise":
      if (!db.prepare(`SELECT 1 FROM franchise WHERE id = ?`).get(id)) throw notFound();
      if (rx.franchiseId && rx.franchiseId !== id) throw new RepoError("invalid", "Only this draft's franchise is allowed.");
      return;
    case "faction": {
      const r = db.prepare(`SELECT id, kind, franchise_id, reveal_media_id, reveal_episode_id, reveal_unit_id FROM lore_entity WHERE id = ?`).get(id) as Row | undefined;
      if (!r || !(FACTION_KINDS as readonly string[]).includes(String(r.kind))) throw notFound();
      if (!loreVisible([r], db, shield)[0]) throw notFound();
      if (rx.franchiseId && Number(r.franchise_id) !== rx.franchiseId) throw new RepoError("invalid", "That faction isn't in this draft's franchise.");
      return;
    }
  }
}
const ok = (db: DB, sql: string, ...a: unknown[]) => !!db.prepare(sql).get(...a);

export interface Candidate extends PlayCard {
  entityId: number;
}

/**
 * Search your library for things to pick. Only visible records are ever returned (the Spoiler
 * Shield applies before matching, so a hidden name can't be found by typing it).
 */
export function searchCandidates(pool: Pool, q = "", rx: Restriction = {}, opts: { reveal?: boolean; limit?: number; exclude?: EntityRef[] } = {}, db: DB = getDb()): Candidate[] {
  const limit = Math.min(Math.max(opts.limit ?? 24, 1), 60);
  const term = q.trim();
  const like = `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const shield = opts.reveal ? false : shieldOn(db);
  const out: Candidate[] = [];
  const wants = (e: Entity) => pool === "mixed" || (e === "media" ? !!POOL_KINDS[pool] : pool === e);

  if (wants("character")) {
    const kind = rx.kinds?.length === 1 ? rx.kinds[0] : undefined;
    const list = listCharacterItems({ q: term || undefined, role: rx.role ?? undefined, kind, franchiseId: rx.franchiseId ?? undefined, reveal: opts.reveal, pageSize: rx.kinds && rx.kinds.length > 1 ? 200 : limit }, db);
    for (const c of list.items) {
      if (rx.kinds && rx.kinds.length > 1 && !c.titles.some((t) => rx.kinds!.includes(t.type))) continue;
      out.push({ entity: "character", entityId: c.id, title: c.name, subtitle: c.titles[0]?.title ?? (c.versionLabel || null), imageUrl: c.imageUrl, href: `/characters/${c.id}`, withheld: false });
    }
  }
  if (wants("media")) {
    const kinds = rx.kinds?.length ? rx.kinds : (POOL_KINDS[pool] ?? [...MEDIA_TYPES]);
    const fr = rx.franchiseId ? `AND m.id IN (SELECT media_id FROM franchise_member WHERE franchise_id = ${Number(rx.franchiseId)})` : "";
    const rows = db
      .prepare(`SELECT m.id, m.title, m.year, m.type, m.poster_url FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.type IN (SELECT value FROM json_each(?)) AND m.title LIKE ? ESCAPE '\\' ${fr} ORDER BY r.rating IS NULL, r.rating DESC, m.title COLLATE NOCASE LIMIT ?`)
      .all(JSON.stringify(kinds), like, limit) as Row[];
    const cards = cardsFor(rows.map((r) => ({ entity: "media" as const, entityId: Number(r.id) })), { reveal: opts.reveal }, db);
    cards.forEach((c) => c.entityId && out.push(c as Candidate));
  }
  if (wants("franchise")) {
    const rows = db.prepare(`SELECT id FROM franchise WHERE name LIKE ? ESCAPE '\\' ${rx.franchiseId ? `AND id = ${Number(rx.franchiseId)}` : ""} ORDER BY rating IS NULL, rating DESC, name COLLATE NOCASE LIMIT ?`).all(like, limit) as Row[];
    cardsFor(rows.map((r) => ({ entity: "franchise" as const, entityId: Number(r.id) })), {}, db).forEach((c) => c.entityId && out.push(c as Candidate));
  }
  if (wants("faction")) {
    const rows = db
      .prepare(`SELECT id, name, kind, image_url, franchise_id, reveal_media_id, reveal_episode_id, reveal_unit_id FROM lore_entity WHERE kind IN ('faction','organization','team') ${rx.franchiseId ? `AND franchise_id = ${Number(rx.franchiseId)}` : ""} ORDER BY name COLLATE NOCASE`)
      .all() as Row[];
    const vis = loreVisible(rows, db, shield);
    const low = term.toLowerCase();
    rows.forEach((r, i) => {
      if (!vis[i] || (low && !String(r.name).toLowerCase().includes(low))) return;
      out.push({ entity: "faction", entityId: Number(r.id), title: String(r.name), subtitle: String(r.kind), imageUrl: (r.image_url as string) ?? null, href: `/lore/${r.id}`, withheld: false });
    });
  }
  const excluded = new Set((opts.exclude ?? []).map(keyOf));
  return out.filter((c) => !excluded.has(keyOf(c))).slice(0, pool === "mixed" ? limit * 2 : limit);
}

export function parseRef(r: Row): EntityRef {
  return { entity: r.entity as Entity, entityId: (r.entity_id as number) ?? null, customLabel: (r.custom_label as string) ?? null };
}

export function cleanRef(r: EntityRef): EntityRef {
  if (!(ENTITIES as readonly string[]).includes(r.entity)) throw new RepoError("invalid", "Unknown kind of entry.");
  if (r.entity === "custom") {
    const label = (r.customLabel ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!label) throw new RepoError("invalid", "Give the custom entry a name.");
    return { entity: "custom", entityId: null, customLabel: label };
  }
  if (!r.entityId) throw new RepoError("invalid", "Pick something from your library.");
  return { entity: r.entity, entityId: r.entityId, customLabel: null };
}
