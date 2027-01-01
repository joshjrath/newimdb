import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { getSettings } from "../../repo/eco/prefs";
import { positionsRevealed, rolesRevealed, type RoleRow } from "../../spoiler/guard";
import { progressFor, type Progress } from "../../spoiler/shield";
import { getSpoilerPrefs } from "../../spoiler/prefs";
import type { SubjectCard, SubjectKind, SubjectRef } from "../contracts";

/**
 * Depth area spoiler rules, applied on the SERVER before anything is sent to a browser.
 *
 * - Every decision is the guard's single rule (src/lib/spoiler/guard.ts positionsRevealed /
 *   rolesRevealed): structured reference first, legacy number second, and no position → shown only
 *   when the title is fully revealed (a completed airing show is not). Protagonists get NO exemption.
 * - Withheld data is omitted (name, image, description, first appearance), never masked in CSS.
 */
export function shieldOn(db: DB): boolean {
  try {
    return getSettings(db).spoilerShield !== false;
  } catch {
    return true;
  }
}

export interface RevealInput {
  mediaId: number;
  episodeId?: number | null;
  unitId?: number | null;
  segmentId?: number | null;
  /** Legacy numeric position (character_role.first_sort, arc.first_ep). */
  sort?: number | null;
  continuity?: string | null;
  /** Certainty of a structured first appearance. */
  certainty?: "exact" | "approximate" | "unknown" | null;
}

/** Batch reveal check — the guard's single rule (positionsRevealed). `shield=false` (setting off, or you asked to see spoilers) reveals all. */
export function revealPositions(inputs: RevealInput[], db: DB = getDb(), shield = shieldOn(db)): boolean[] {
  if (!shield) return inputs.map(() => true);
  return positionsRevealed(inputs.map((i) => ({ mediaId: i.mediaId, episodeId: i.episodeId ?? null, unitId: i.unitId ?? null, segmentId: i.segmentId ?? null, sort: i.sort ?? null, continuity: i.continuity ?? null, certainty: i.certainty ?? null })), { shield: true }, db);
}

// ---- characters ----------------------------------------------------------------------------

export interface AppearanceReveal {
  mediaId: number;
  revealed: boolean;
}
export interface CharacterReveal {
  visible: boolean;
  /** You rated, favourited or wrote about them: you've met them. */
  known: boolean;
  appearances: AppearanceReveal[];
}

/** Which characters may be shown (and which of their appearances' first-appearance data). */
export function characterVisibility(ids: number[] | null, db: DB = getDb(), shield = shieldOn(db)): Map<number, CharacterReveal> {
  const where = ids ? `WHERE c.id IN (SELECT value FROM json_each(?))` : "";
  const args = ids ? [JSON.stringify(ids)] : [];
  const chars = db.prepare(`SELECT c.id, c.rating, c.favorite, c.note FROM character c ${where}`).all(...args) as { id: number; rating: number | null; favorite: number; note: string }[];
  const roles = db
    .prepare(`SELECT cr.character_id, cr.media_id, cr.first_sort, cr.first_segment_id, cr.first_episode_id, cr.first_unit_id, cr.first_certainty, cr.continuity FROM character_role cr ${ids ? "WHERE cr.character_id IN (SELECT value FROM json_each(?))" : ""}`)
    .all(...args) as (RoleRow & { character_id: number })[];
  const rev = shield ? rolesRevealed(roles, { shield: true }, db) : roles.map(() => true);
  const byChar = new Map<number, AppearanceReveal[]>();
  roles.forEach((r, i) => byChar.set(r.character_id, [...(byChar.get(r.character_id) ?? []), { mediaId: r.media_id, revealed: rev[i] }]));
  const out = new Map<number, CharacterReveal>();
  // Sprint 05 preference (default on = the Sprint 04 behaviour): characters you rated, favourited or
  // wrote about are shown before their first appearance. Off: they follow the same rule as anyone.
  const knownShown = shield ? getSpoilerPrefs(db).showKnownCharacters : true;
  for (const c of chars) {
    const apps = byChar.get(c.id) ?? [];
    const known = c.rating != null || Number(c.favorite) === 1 || Boolean(c.note?.trim());
    // A character with no titles attached has nothing to spoil.
    const visible = !shield || (known && knownShown) || apps.length === 0 || apps.some((a) => a.revealed);
    out.set(c.id, { visible, known, appearances: apps });
  }
  return out;
}

// ---- generic subjects -------------------------------------------------------------------------

type R = Record<string, unknown>;
const mediaCard = (r: R) => ({ href: mediaHref({ id: Number(r.mid), type: r.type as MediaType, title: String(r.mtitle) }), mediaType: r.type as MediaType });

/**
 * Resolve subjects to display cards, omitting anything the Spoiler Shield withholds. Unknown /
 * deleted subjects are dropped. Order is preserved.
 */
export function resolveSubjects(refs: SubjectRef[], db: DB = getDb(), opts: { reveal?: boolean } = {}): SubjectCard[] {
  const cards = resolveSubjectMap(refs, db, opts);
  return refs.map((r) => cards.get(`${r.subject}:${r.id}`)).filter((c): c is SubjectCard => !!c);
}

/**
 * A withheld card as it may leave the server: an opaque placeholder. No id, name, image, link,
 * rating or role — only the kind ("Hidden character") and, for things placed in a title (episode,
 * arc, moment…), that title's name, which isn't a spoiler.
 */
export function publicCard(c: SubjectCard): SubjectCard {
  if (!c.withheld) return c;
  const keepSub = c.subject !== "character" && c.subject !== "lore";
  return { subject: c.subject, id: 0, title: c.title, subtitle: keepSub ? (c.subtitle ?? null) : null, imageUrl: null, href: null, mediaType: keepSub ? (c.mediaType ?? null) : null, withheld: true };
}

/**
 * Cards keyed by the REQUESTED `subject:id` (so callers can pair them with their own rows on the
 * server); the values are already public (withheld ones are opaque placeholders with id 0).
 */
export function resolveSubjectMap(refs: SubjectRef[], db: DB = getDb(), opts: { reveal?: boolean } = {}): Map<string, SubjectCard> {
  const out = new Map<string, SubjectCard>();
  for (const [k, c] of resolveInternal(refs, db, opts)) out.set(k, publicCard(c));
  return out;
}

function resolveInternal(refs: SubjectRef[], db: DB, opts: { reveal?: boolean }): Map<string, SubjectCard> {
  const shield = opts.reveal ? false : shieldOn(db);
  const by = new Map<SubjectKind, number[]>();
  for (const r of refs) by.set(r.subject, [...(by.get(r.subject) ?? []), r.id]);
  const cards = new Map<string, SubjectCard>();
  const put = (c: SubjectCard) => cards.set(`${c.subject}:${c.id}`, c);
  const q = (sql: string, ids: number[]) => db.prepare(sql).all(JSON.stringify(ids)) as R[];
  const IN = `IN (SELECT value FROM json_each(?))`;

  for (const [subject, ids] of by) {
    switch (subject) {
      case "media":
        for (const r of q(`SELECT id AS mid, type, title AS mtitle, year, poster_url FROM media WHERE id ${IN}`, ids))
          put({ subject, id: Number(r.mid), title: String(r.mtitle), subtitle: r.year ? String(r.year) : null, imageUrl: (r.poster_url as string) ?? null, ...mediaCard(r) });
        break;
      case "character": {
        const vis = characterVisibility(ids, db, shield);
        for (const r of q(`SELECT c.id, c.name, c.image_url, (SELECT m.title FROM character_role cr JOIN media m ON m.id = cr.media_id WHERE cr.character_id = c.id ORDER BY m.year LIMIT 1) AS mtitle FROM character c WHERE c.id ${IN}`, ids)) {
          const v = vis.get(Number(r.id));
          if (v && !v.visible) put({ subject, id: Number(r.id), title: "Hidden character", subtitle: null, imageUrl: null, href: null, withheld: true });
          else put({ subject, id: Number(r.id), title: String(r.name), subtitle: (r.mtitle as string) ?? null, imageUrl: (r.image_url as string) ?? null, href: `/characters/${r.id}` });
        }
        break;
      }
      case "franchise":
        for (const r of q(`SELECT id, name, kind, poster_url FROM franchise WHERE id ${IN}`, ids)) put({ subject, id: Number(r.id), title: String(r.name), subtitle: String(r.kind), imageUrl: (r.poster_url as string) ?? null, href: `/franchises/${r.id}` });
        break;
      case "segment":
        for (const r of q(`SELECT s.id, s.label, m.id AS mid, m.type, m.title AS mtitle, m.poster_url FROM segment s JOIN media m ON m.id = s.media_id WHERE s.id ${IN}`, ids))
          put({ subject, id: Number(r.id), title: `${r.mtitle} · ${r.label}`, subtitle: null, imageUrl: (r.poster_url as string) ?? null, ...mediaCard(r) });
        break;
      case "episode": {
        const rows = q(`SELECT e.id, e.number, e.title AS etitle, s.label, m.id AS mid, m.type, m.title AS mtitle, m.poster_url FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE e.id ${IN}`, ids);
        const rev = revealPositions(rows.map((r) => ({ mediaId: Number(r.mid), episodeId: Number(r.id) })), db, shield);
        rows.forEach((r, i) => put({ subject, id: Number(r.id), title: rev[i] && r.etitle ? String(r.etitle) : `Episode ${r.number}`, subtitle: `${r.mtitle} · ${r.label}`, imageUrl: (r.poster_url as string) ?? null, withheld: !rev[i], ...mediaCard(r) }));
        break;
      }
      case "unit": {
        const rows = q(`SELECT u.id, u.kind, u.number, u.title AS utitle, COALESCE(u.cover_url, m.poster_url) AS img, m.id AS mid, m.type, m.title AS mtitle FROM reading_unit u JOIN media m ON m.id = u.media_id WHERE u.id ${IN}`, ids);
        const rev = revealPositions(rows.map((r) => ({ mediaId: Number(r.mid), unitId: Number(r.id) })), db, shield);
        rows.forEach((r, i) => put({ subject, id: Number(r.id), title: `${r.kind} ${r.number}${rev[i] && r.utitle ? ` · ${r.utitle}` : ""}`, subtitle: String(r.mtitle), imageUrl: (r.img as string) ?? null, withheld: !rev[i], ...mediaCard(r) }));
        break;
      }
      case "arc": {
        const rows = q(`SELECT a.id, a.name, a.first_ep, m.id AS mid, m.type, m.title AS mtitle, m.poster_url FROM arc a JOIN media m ON m.id = a.media_id WHERE a.id ${IN}`, ids);
        const rev = revealPositions(rows.map((r) => ({ mediaId: Number(r.mid), sort: Number(r.first_ep) })), db, shield);
        rows.forEach((r, i) => put({ subject, id: Number(r.id), title: rev[i] ? String(r.name) : "Hidden arc", subtitle: String(r.mtitle), imageUrl: (r.poster_url as string) ?? null, withheld: !rev[i], ...mediaCard(r) }));
        break;
      }
      case "story_part": {
        const rows = q(
          `SELECT p.id, p.name, p.kind, p.media_id AS mid, m.type, m.title AS mtitle, m.poster_url,
                  (SELECT from_episode_id FROM story_part_range WHERE part_id = p.id ORDER BY position LIMIT 1) AS ep,
                  (SELECT from_unit_id FROM story_part_range WHERE part_id = p.id ORDER BY position LIMIT 1) AS unit
             FROM story_part p LEFT JOIN media m ON m.id = p.media_id WHERE p.id ${IN}`, ids);
        const rev = revealPositions(rows.map((r) => ({ mediaId: Number(r.mid ?? 0), episodeId: (r.ep as number) ?? null, unitId: (r.unit as number) ?? null })), db, shield);
        rows.forEach((r, i) => {
          const ok = rev[i] || (!shield);
          put({ subject, id: Number(r.id), title: ok ? String(r.name) : `Hidden ${r.kind}`, subtitle: (r.mtitle as string) ?? null, imageUrl: (r.poster_url as string) ?? null, withheld: !ok, ...(r.mid ? mediaCard(r) : { href: null }) });
        });
        break;
      }
      case "lore": {
        const rows = q(`SELECT id, name, kind, image_url, reveal_media_id, reveal_episode_id, reveal_unit_id FROM lore_entity WHERE id ${IN}`, ids);
        const vis = loreVisible(rows, db, shield);
        rows.forEach((r, i) => put(vis[i]
          ? { subject, id: Number(r.id), title: String(r.name), subtitle: String(r.kind), imageUrl: (r.image_url as string) ?? null, href: `/lore/${r.id}` }
          : { subject, id: Number(r.id), title: `Hidden ${r.kind}`, subtitle: null, imageUrl: null, href: null, withheld: true }));
        break;
      }
      case "moment": {
        const rows = q(`SELECT mo.id, mo.title, mo.spoiler, mo.episode_id, mo.unit_id, m.id AS mid, m.type, m.title AS mtitle, m.poster_url FROM moment mo JOIN media m ON m.id = mo.media_id WHERE mo.id ${IN}`, ids);
        const rev = revealPositions(rows.map((r) => ({ mediaId: Number(r.mid), episodeId: (r.episode_id as number) ?? null, unitId: (r.unit_id as number) ?? null })), db, shield);
        rows.forEach((r, i) => {
          const ok = r.spoiler === "none" || rev[i];
          put({ subject, id: Number(r.id), title: ok ? String(r.title) : "Hidden moment", subtitle: String(r.mtitle), imageUrl: (r.poster_url as string) ?? null, withheld: !ok, ...mediaCard(r) });
        });
        break;
      }
      case "game_item": {
        const rows = q(`SELECT g.id, g.title, g.kind, g.spoiler, g.state, m.id AS mid, m.type, m.title AS mtitle, m.poster_url FROM game_item g JOIN media m ON m.id = g.media_id WHERE g.id ${IN}`, ids);
        const prog = progressFor(rows.map((r) => Number(r.mid)), db);
        for (const r of rows) {
          const ok = !shield || !Number(r.spoiler) || r.state === "done" || prog.get(Number(r.mid))?.revealAll;
          put({ subject, id: Number(r.id), title: ok ? String(r.title) : `Hidden ${r.kind}`, subtitle: String(r.mtitle), imageUrl: (r.poster_url as string) ?? null, withheld: !ok, ...mediaCard(r) });
        }
        break;
      }
      case "theme_song":
        for (const r of q(`SELECT t.id, t.title, t.kind, t.artist, m.id AS mid, m.type, m.title AS mtitle, m.poster_url FROM theme_song t JOIN media m ON m.id = t.media_id WHERE t.id ${IN}`, ids))
          put({ subject, id: Number(r.id), title: String(r.title), subtitle: `${r.mtitle} · ${r.kind}${r.artist ? ` · ${r.artist}` : ""}`, imageUrl: (r.poster_url as string) ?? null, ...mediaCard(r) });
        break;
      default:
        break;
    }
  }
  return cards;
}

/** Lore entity visible? No reveal point → visible (you wrote it, or it carries no plot). */
export function loreVisible(rows: R[], db: DB = getDb(), shield = shieldOn(db)): boolean[] {
  const inputs = rows.map((r) => ({ mediaId: Number(r.reveal_media_id ?? 0), episodeId: (r.reveal_episode_id as number) ?? null, unitId: (r.reveal_unit_id as number) ?? null }));
  const needs = inputs.map((i) => i.mediaId > 0 || i.episodeId != null || i.unitId != null);
  // An episode/unit reveal point implies its title.
  for (const [k, i] of inputs.entries()) {
    if (!i.mediaId && i.episodeId) i.mediaId = Number((db.prepare(`SELECT s.media_id m FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ?`).get(i.episodeId) as { m: number } | undefined)?.m ?? 0);
    if (!i.mediaId && i.unitId) i.mediaId = Number((db.prepare(`SELECT media_id m FROM reading_unit WHERE id = ?`).get(i.unitId) as { m: number } | undefined)?.m ?? 0);
  }
  const rev = revealPositions(inputs.map((i) => (i.episodeId || i.unitId ? i : { mediaId: i.mediaId, sort: null })), db, shield);
  // Only a title as reveal point (no episode/unit): it can't be placed, so it waits until you finish it.
  return inputs.map((_, k) => !needs[k] || rev[k]);
}

export type { Progress };
