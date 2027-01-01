import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import type { SubjectCard } from "../contracts";

/**
 * Resolve (subject, id) pairs to display cards. Shared by moments, memories, wiki and search.
 * Only basic identity is returned here; callers apply spoiler checks for anything positional.
 */
export type LinkSubject = "media" | "moment" | "person" | "franchise" | "character" | "plan" | "session" | "space" | "lore" | "memory" | "wiki" | "episode" | "unit" | "story_part" | "list";

const SQL: Partial<Record<LinkSubject, string>> = {
  media: `SELECT id, title, year AS subtitle, poster_url AS image, type AS mtype FROM media WHERE id IN (%)`,
  moment: `SELECT mo.id, mo.title, m.title AS subtitle, NULL AS image, m.type AS mtype FROM moment mo JOIN media m ON m.id = mo.media_id WHERE mo.id IN (%)`,
  person: `SELECT id, name AS title, NULL AS subtitle, NULL AS image, NULL AS mtype FROM person WHERE id IN (%)`,
  franchise: `SELECT id, name AS title, kind AS subtitle, poster_url AS image, NULL AS mtype FROM franchise WHERE id IN (%)`,
  character: `SELECT id, name AS title, version_label AS subtitle, image_url AS image, NULL AS mtype FROM character WHERE id IN (%)`,
  plan: `SELECT id, title, starts_on AS subtitle, NULL AS image, NULL AS mtype FROM plan_event WHERE id IN (%)`,
  session: `SELECT s.id, m.title AS title, substr(s.started_at, 1, 10) AS subtitle, NULL AS image, m.type AS mtype FROM activity_session s JOIN media m ON m.id = s.media_id WHERE s.id IN (%)`,
  space: `SELECT id, name AS title, NULL AS subtitle, NULL AS image, NULL AS mtype FROM space WHERE id IN (%)`,
  lore: `SELECT id, name AS title, kind AS subtitle, image_url AS image, NULL AS mtype FROM lore_entity WHERE id IN (%)`,
  memory: `SELECT id, title, on_day AS subtitle, NULL AS image, NULL AS mtype FROM memory WHERE id IN (%)`,
  wiki: `SELECT id, title, kind AS subtitle, NULL AS image, NULL AS mtype FROM wiki_note WHERE id IN (%)`,
  list: `SELECT id, name AS title, kind AS subtitle, cover_url AS image, NULL AS mtype FROM list WHERE id IN (%)`,
};

function href(subject: LinkSubject, id: number, r: { title: string; mtype: string | null; extra?: string | null }, db: DB): string | null {
  switch (subject) {
    case "media": return r.mtype ? mediaHref({ id, type: r.mtype as MediaType, title: r.title }) : null;
    case "moment": return `/moments?m=${id}`;
    case "franchise": return `/franchises/${id}`;
    case "character": return `/characters?c=${id}`;
    case "space": return `/together/${id}`;
    case "memory": return `/memories?m=${id}`;
    case "lore": return `/lore/${id}`;
    case "list": return `/lists/${id}`;
    case "plan": return `/calendar`;
    case "session": return `/diary`;
    case "wiki": {
      const s = db.prepare(`SELECT slug FROM wiki_note WHERE id = ?`).get(id) as { slug: string } | undefined;
      return s ? `/wiki/${encodeURIComponent(s.slug)}` : null;
    }
    default: return null;
  }
}

export function resolveSubjects(refs: { subject: LinkSubject; id: number }[], db: DB = getDb()): Map<string, SubjectCard> {
  const out = new Map<string, SubjectCard>();
  const by = new Map<LinkSubject, number[]>();
  for (const r of refs) by.set(r.subject, [...(by.get(r.subject) ?? []), r.id]);
  for (const [subject, ids] of by) {
    const sql = SQL[subject];
    if (!sql || !ids.length) continue;
    const uniq = [...new Set(ids)];
    const rows = db.prepare(sql.replace("%", uniq.map(() => "?").join(","))).all(...uniq) as { id: number; title: string; subtitle: string | number | null; image: string | null; mtype: string | null }[];
    for (const r of rows)
      out.set(`${subject}:${r.id}`, {
        subject: subject as SubjectCard["subject"],
        id: r.id,
        title: r.title,
        subtitle: r.subtitle == null ? null : String(r.subtitle),
        imageUrl: r.image,
        href: href(subject, r.id, r, db),
        mediaType: (r.mtype as MediaType) ?? null,
      });
  }
  return out;
}

/** Existence check for a link target (so links never point at nothing). */
export function subjectExists(subject: LinkSubject, id: number, db: DB = getDb()): boolean {
  return resolveSubjects([{ subject, id }], db).has(`${subject}:${id}`);
}
