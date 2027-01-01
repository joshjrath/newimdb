import type { DB } from "../../db";
import { mediaHref } from "../../domain/links";
import { MEDIA_TYPES, TYPE_LABEL, type MediaType } from "../../domain/types";
import { RepoError } from "../../errors";
import { RANKABLE_SQL } from "../../repo/rankings";
import { getSettings } from "../../repo/eco/prefs";
import { progressFor } from "../../spoiler/shield";
import { resolveSubjects } from "../../s4/depth/reveal";
import { positionsRevealed, roleRowsFor, rolesRevealed } from "../../spoiler/guard";
import { getSpoilerPrefs } from "../../spoiler/prefs";

/**
 * What can go into the Arena, per subject and scope. Only things you have experienced are
 * offered, so nothing here reveals what's ahead of you:
 *  - media: titles you can rank (a film you've seen; anything else finished or dropped)
 *  - segment: a season/cour whose episodes you've all watched (or the title is finished)
 *  - episode: an episode you watched
 *  - arc: an arc you've got past (or the title is finished)
 *  - character: a character you rated or favourited, or one the spoiler shield would show you
 *  - unit: a chapter/issue/volume you read
 *  - franchise: a franchise with at least one title you've experienced
 *  - story_part / moment / lore (Sprint 04): only those the Spoiler Shield reveals to you
 *    (see src/lib/s4/depth/reveal.ts). Characters get no "protagonist" exemption any more.
 */
export const ARENA_SUBJECTS = ["media", "character", "segment", "episode", "arc", "franchise", "unit", "story_part", "moment", "lore"] as const;
export type ArenaSubject = (typeof ARENA_SUBJECTS)[number];
export const ARENA_SUBJECT_LABEL: Record<ArenaSubject, string> = { media: "Titles", character: "Characters", segment: "Seasons", episode: "Episodes", arc: "Arcs", franchise: "Franchises", unit: "Chapters & issues", story_part: "Sagas & arcs", moment: "Moments", lore: "Factions & places" };

export interface Entity {
  id: number;
  label: string;
  sub: string | null;
  imageUrl: string | null;
  href: string | null;
  mediaId: number | null;
}

export function parseScope(subject: ArenaSubject, scope: string): { kind: "all" } | { kind: "type"; type: MediaType } | { kind: "franchise"; id: number } | { kind: "list"; id: number } | { kind: "media"; id: number } {
  if (!scope || scope === "all") return { kind: "all" };
  const [k, v] = scope.split(":");
  if (k === "kind" && (MEDIA_TYPES as readonly string[]).includes(v)) return { kind: "type", type: v as MediaType };
  const n = Number(v);
  if (Number.isInteger(n) && n > 0) {
    if (k === "franchise" && subject !== "franchise") return { kind: "franchise", id: n };
    if (k === "list" && subject === "media") return { kind: "list", id: n };
    if (k === "media" && subject !== "media" && subject !== "franchise") return { kind: "media", id: n };
  }
  throw new RepoError("invalid", "That arena filter isn't available.");
}

/** SQL fragment limiting media ids (alias m) to the scope. */
function mediaScope(s: ReturnType<typeof parseScope>): { sql: string; args: unknown[] } {
  switch (s.kind) {
    case "type": return { sql: ` AND m.type = ?`, args: [s.type] };
    case "franchise": return { sql: ` AND m.id IN (SELECT media_id FROM franchise_member WHERE franchise_id = ?)`, args: [s.id] };
    case "list": return { sql: ` AND m.id IN (SELECT media_id FROM list_item WHERE list_id = ?)`, args: [s.id] };
    case "media": return { sql: ` AND m.id = ?`, args: [s.id] };
    default: return { sql: "", args: [] };
  }
}

const rows = (db: DB, sql: string, args: unknown[]) => db.prepare(sql).all(...args) as Record<string, unknown>[];

export function candidates(db: DB, subject: ArenaSubject, scope: string): Entity[] {
  const s = parseScope(subject, scope);
  const ms = mediaScope(s);
  switch (subject) {
    case "media":
      return rows(db, `SELECT m.id, m.type, m.title, m.year, m.poster_url FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE ${RANKABLE_SQL}${ms.sql} ORDER BY m.title COLLATE NOCASE`, ms.args).map((r) => ({
        id: Number(r.id), label: String(r.title), sub: [TYPE_LABEL[r.type as MediaType], r.year].filter(Boolean).join(" · "), imageUrl: (r.poster_url as string) ?? null,
        href: mediaHref({ id: Number(r.id), type: r.type as MediaType, title: String(r.title) }), mediaId: Number(r.id),
      }));
    case "segment":
      return rows(db, `SELECT s.id, s.label, m.id AS mid, m.type, m.title, m.poster_url FROM segment s JOIN media m ON m.id = s.media_id LEFT JOIN review r ON r.media_id = m.id
          WHERE (r.status = 'completed' OR (EXISTS (SELECT 1 FROM episode e WHERE e.segment_id = s.id)
                 AND NOT EXISTS (SELECT 1 FROM episode e LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE e.segment_id = s.id AND COALESCE(a.state, 'unwatched') <> 'watched')))${ms.sql}
          ORDER BY m.title COLLATE NOCASE, s.position`, ms.args).map((r) => ({
        id: Number(r.id), label: `${r.title} · ${r.label}`, sub: TYPE_LABEL[r.type as MediaType], imageUrl: (r.poster_url as string) ?? null,
        href: mediaHref({ id: Number(r.mid), type: r.type as MediaType, title: String(r.title) }), mediaId: Number(r.mid),
      }));
    case "episode":
      return rows(db, `SELECT e.id, e.number, e.title AS etitle, s.label, m.id AS mid, m.type, m.title, m.poster_url FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id
          JOIN episode_assessment a ON a.episode_id = e.id WHERE a.state = 'watched'${ms.sql} ORDER BY m.title COLLATE NOCASE, s.position, e.number`, ms.args).map((r) => ({
        id: Number(r.id), label: r.etitle ? String(r.etitle) : `Episode ${r.number}`, sub: `${r.title} · ${r.label} · E${r.number}`, imageUrl: (r.poster_url as string) ?? null,
        href: mediaHref({ id: Number(r.mid), type: r.type as MediaType, title: String(r.title) }), mediaId: Number(r.mid),
      }));
    case "unit":
      return rows(db, `SELECT u.id, u.kind, u.number, u.title AS utitle, COALESCE(u.cover_url, m.poster_url) AS img, m.id AS mid, m.type, m.title FROM reading_unit u JOIN media m ON m.id = u.media_id
          JOIN reading_mark k ON k.unit_id = u.id WHERE k.state = 'read'${ms.sql} ORDER BY m.title COLLATE NOCASE, u.sort_key`, ms.args).map((r) => ({
        id: Number(r.id), label: `${r.title} ${r.kind} ${r.number}`, sub: (r.utitle as string) ?? null, imageUrl: (r.img as string) ?? null,
        href: mediaHref({ id: Number(r.mid), type: r.type as MediaType, title: String(r.title) }), mediaId: Number(r.mid),
      }));
    case "arc": {
      const list = rows(db, `SELECT a.id, a.name, a.last_ep, COALESCE(a.scope, 'episode') AS scope, m.id AS mid, m.type, m.title, m.poster_url FROM arc a JOIN media m ON m.id = a.media_id WHERE 1=1${ms.sql} ORDER BY m.title COLLATE NOCASE, a.first_ep`, ms.args);
      // The guard's rule: an episode arc is placed at its LAST episode (ranked only once you've seen
      // all of it); other arcs have no episode position and wait until the title is fully revealed.
      const ok = positionsRevealed(list.map((r) => ({ mediaId: Number(r.mid), sort: r.scope === "episode" ? Number(r.last_ep) : null })), { shield: true }, db);
      return list.filter((_, i) => ok[i]).map((r) => ({
        id: Number(r.id), label: String(r.name), sub: String(r.title), imageUrl: (r.poster_url as string) ?? null,
        href: mediaHref({ id: Number(r.mid), type: r.type as MediaType, title: String(r.title) }), mediaId: Number(r.mid),
      }));
    }
    case "character": {
      const list = rows(db, `SELECT c.id, c.name, c.image_url, c.rating, c.favorite, cr.role, cr.first_sort, m.id AS mid, m.title FROM character c JOIN character_role cr ON cr.character_id = c.id JOIN media m ON m.id = cr.media_id WHERE 1=1${ms.sql} ORDER BY c.name COLLATE NOCASE`, ms.args);
      const shield = safeShield(db);
      // Structured first appearances (or the legacy number); roles are never assumed safe.
      const roles = roleRowsFor(list.map((r) => ({ characterId: Number(r.id), mediaId: Number(r.mid) })), db);
      const ok = rolesRevealed(list.map((r) => roles.get(`${r.id}:${r.mid}`) ?? { media_id: Number(r.mid), first_sort: (r.first_sort as number | null) ?? null }), { shield }, db);
      const prog = progressFor(list.map((r) => Number(r.mid)), db);
      const out = new Map<number, Entity>();
      const knownShown = !shield || getSpoilerPrefs(db).showKnownCharacters;
      // Revealed rows first, so a card's subtitle never names a title where they're still hidden.
      const order = list.map((_, i) => i).sort((a, b) => Number(ok[b]) - Number(ok[a]));
      order.forEach((i) => {
        const r = list[i];
        const id = Number(r.id);
        if (out.has(id)) return;
        // You rated or favourited them yourself: you've met them.
        const known = knownShown && (r.rating != null || Number(r.favorite) === 1);
        const p = prog.get(Number(r.mid));
        const started = Boolean(p?.started || p?.finished);
        const visible = known || (started && ok[i]);
        if (visible) out.set(id, { id, label: String(r.name), sub: ok[i] ? String(r.title) : null, imageUrl: (r.image_url as string) ?? null, href: `/characters/${id}`, mediaId: Number(r.mid) });
      });
      return [...out.values()];
    }
    case "story_part":
    case "moment":
    case "lore": {
      const table = { story_part: "story_part", moment: "moment", lore: "lore_entity" }[subject];
      const mcol = subject === "lore" ? "reveal_media_id" : "media_id";
      const ids = rows(db, `SELECT x.id FROM ${table} x LEFT JOIN media m ON m.id = x.${mcol} WHERE 1=1${s.kind === "all" ? "" : ms.sql}`, s.kind === "all" ? [] : ms.args).map((r) => ({ subject, id: Number(r.id) }));
      return resolveSubjects(ids, db)
        .filter((c) => !c.withheld)
        .map((c) => ({ id: c.id, label: c.title, sub: c.subtitle ?? null, imageUrl: c.imageUrl ?? null, href: c.href ?? null, mediaId: null }));
    }
    case "franchise":
      return rows(db, `SELECT f.id, f.name, f.kind, f.poster_url FROM franchise f WHERE EXISTS (SELECT 1 FROM franchise_member fm JOIN media m ON m.id = fm.media_id LEFT JOIN review r ON r.media_id = m.id WHERE fm.franchise_id = f.id AND ${RANKABLE_SQL}) ORDER BY f.name COLLATE NOCASE`, []).map((r) => ({
        id: Number(r.id), label: String(r.name), sub: String(r.kind), imageUrl: (r.poster_url as string) ?? null, href: `/franchises/${r.id}`, mediaId: null,
      }));
  }
}

function safeShield(db: DB) {
  try {
    return getSettings(db).spoilerShield !== false;
  } catch {
    return true;
  }
}

/** Scopes offered for a subject (filters in the UI). */
export function scopesFor(db: DB, subject: ArenaSubject): { value: string; label: string }[] {
  const out = [{ value: "all", label: "Everything" }];
  if (subject === "media") {
    for (const r of rows(db, `SELECT m.type, COUNT(*) n FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE ${RANKABLE_SQL} GROUP BY m.type HAVING n >= 2 ORDER BY n DESC`, []))
      out.push({ value: `kind:${r.type}`, label: `${TYPE_LABEL[r.type as MediaType]}s only` });
    for (const r of rows(db, `SELECT id, name FROM list ORDER BY name COLLATE NOCASE LIMIT 30`, [])) out.push({ value: `list:${r.id}`, label: `List: ${r.name}` });
  }
  if (subject !== "franchise") for (const r of rows(db, `SELECT id, name FROM franchise ORDER BY name COLLATE NOCASE LIMIT 30`, [])) out.push({ value: `franchise:${r.id}`, label: `Franchise: ${r.name}` });
  return out;
}
