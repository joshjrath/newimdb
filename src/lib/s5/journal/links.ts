import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { resolveSubjectMap } from "../../s4/depth/reveal";
import { resolveSubjects as resolveMemorySubjects } from "../../s4/memory/subjects";
import { visibleMask } from "../../s4/memory/visibility";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { S5_ROUTES } from "../contracts";

/**
 * What a journal entry can point at. An entry LINKS to these records; it never copies them, so a
 * moment, memory or wiki note stays the one place its words live.
 */
export const JOURNAL_LINK_SUBJECTS = ["media", "franchise", "character", "moment", "memory", "wiki", "review", "award", "ranking", "tournament", "draft"] as const;
export type JournalLinkSubject = (typeof JOURNAL_LINK_SUBJECTS)[number];
export const LINK_LABEL: Record<JournalLinkSubject, string> = {
  media: "Title", franchise: "Franchise", character: "Character", moment: "Moment", memory: "Memory", wiki: "Wiki note",
  review: "Review", award: "Awards", ranking: "Ranking", tournament: "Tournament", draft: "Draft",
};

export interface JournalLinkCard {
  subject: JournalLinkSubject;
  id: number;
  title: string;
  subtitle: string | null;
  imageUrl: string | null;
  href: string | null;
  /** Hidden by the Spoiler Shield: only the kind is shown, never the name. */
  withheld: boolean;
}

/** Existence check (the table each subject lives in). Reviews are keyed by their title's id. */
const EXISTS: Record<JournalLinkSubject, string> = {
  media: `SELECT 1 FROM media WHERE id = ?`,
  franchise: `SELECT 1 FROM franchise WHERE id = ?`,
  character: `SELECT 1 FROM character WHERE id = ?`,
  moment: `SELECT 1 FROM moment WHERE id = ?`,
  memory: `SELECT 1 FROM memory WHERE id = ?`,
  wiki: `SELECT 1 FROM wiki_note WHERE id = ?`,
  review: `SELECT 1 FROM review WHERE media_id = ?`,
  award: `SELECT 1 FROM award_ceremony WHERE id = ?`,
  ranking: `SELECT 1 FROM ranking_board WHERE id = ?`,
  tournament: `SELECT 1 FROM tournament WHERE id = ? AND deleted_at IS NULL`,
  draft: `SELECT 1 FROM draft WHERE id = ? AND deleted_at IS NULL`,
};

export function assertLinkable(db: DB, subject: JournalLinkSubject, id: number) {
  if (!db.prepare(EXISTS[subject]).get(id)) throw new RepoError("invalid", `That ${LINK_LABEL[subject].toLowerCase()} doesn't exist (it may have been deleted).`);
}

/**
 * Resolve links to display cards, applying the Spoiler Shield on the server: a character or
 * moment you haven't reached becomes "Hidden character" with no name, image or link. Links to
 * records that no longer exist are dropped (the link row stays, so restoring the record brings
 * the link back).
 */
export function resolveJournalLinks(refs: { subject: JournalLinkSubject; id: number }[], db: DB = getDb(), opts: { reveal?: boolean } = {}): Map<string, JournalLinkCard> {
  const out = new Map<string, JournalLinkCard>();
  const by = new Map<JournalLinkSubject, number[]>();
  for (const r of refs) by.set(r.subject, [...(by.get(r.subject) ?? []), r.id]);
  const put = (c: Omit<JournalLinkCard, "withheld"> & { withheld?: boolean }) => out.set(`${c.subject}:${c.id}`, { ...c, withheld: Boolean(c.withheld) });
  const IN = (ids: number[]) => `(${ids.map(() => "?").join(",")})`;

  // Titles, franchises, characters, moments: the depth area's spoiler-aware resolver.
  const depthRefs = (["media", "franchise", "character", "moment"] as const).flatMap((s) => (by.get(s) ?? []).map((id) => ({ subject: s, id })));
  if (depthRefs.length) {
    const cards = resolveSubjectMap(depthRefs, db, { reveal: opts.reveal });
    for (const r of depthRefs) {
      const c = cards.get(`${r.subject}:${r.id}`);
      if (c) put({ subject: r.subject, id: r.id, title: c.title, subtitle: c.withheld ? null : (c.subtitle ?? null), imageUrl: c.withheld ? null : (c.imageUrl ?? null), href: c.withheld ? null : (c.href ?? null), withheld: c.withheld });
    }
  }
  const memIds = by.get("memory") ?? [];
  if (memIds.length) {
    const cards = resolveMemorySubjects(memIds.map((id) => ({ subject: "memory" as const, id })), db);
    for (const id of memIds) {
      const c = cards.get(`memory:${id}`);
      if (c) put({ subject: "memory", id, title: c.title, subtitle: c.subtitle ?? null, imageUrl: null, href: c.href ?? null });
    }
  }
  const wikiIds = by.get("wiki") ?? [];
  if (wikiIds.length) {
    const rows = db.prepare(`SELECT id, slug, title, kind, reveal_media_id, reveal_episode_id, reveal_unit_id FROM wiki_note WHERE id IN ${IN(wikiIds)}`).all(...wikiIds) as { id: number; slug: string; title: string; kind: string; reveal_media_id: number | null; reveal_episode_id: number | null; reveal_unit_id: number | null }[];
    const mask = visibleMask(rows.map((r) => (r.reveal_media_id ? { mediaId: r.reveal_media_id, episodeId: r.reveal_episode_id, unitId: r.reveal_unit_id, spoiler: "auto" as const } : { mediaId: null, spoiler: "none" as const })), db, { shield: opts.reveal ? false : undefined });
    rows.forEach((r, k) =>
      put(mask[k] ? { subject: "wiki", id: r.id, title: r.title, subtitle: r.kind, imageUrl: null, href: `/wiki/${encodeURIComponent(r.slug)}` } : { subject: "wiki", id: r.id, title: "Hidden note", subtitle: null, imageUrl: null, href: null, withheld: true }),
    );
  }
  const revIds = by.get("review") ?? [];
  if (revIds.length) {
    const rows = db.prepare(`SELECT m.id, m.title, m.type, m.year, m.poster_url FROM review r JOIN media m ON m.id = r.media_id WHERE r.media_id IN ${IN(revIds)}`).all(...revIds) as { id: number; title: string; type: MediaType; year: number | null; poster_url: string | null }[];
    for (const r of rows) put({ subject: "review", id: r.id, title: `Your review of ${r.title}`, subtitle: r.year ? String(r.year) : null, imageUrl: r.poster_url, href: mediaHref({ id: r.id, type: r.type, title: r.title }) });
  }
  const simple = (subject: JournalLinkSubject, sql: string, href: (id: number) => string) => {
    const ids = by.get(subject) ?? [];
    if (!ids.length) return;
    for (const r of db.prepare(sql.replace("%", IN(ids))).all(...ids) as { id: number; title: string; sub: string | number | null }[])
      put({ subject, id: r.id, title: r.title, subtitle: r.sub == null ? null : String(r.sub), imageUrl: null, href: href(r.id) });
  };
  simple("award", `SELECT id, name AS title, year AS sub FROM award_ceremony WHERE id IN %`, (id) => `/awards/${id}`);
  simple("ranking", `SELECT id, name AS title, subject AS sub FROM ranking_board WHERE id IN %`, (id) => `/rankings?view=boards&board=${id}`);
  simple("tournament", `SELECT id, name AS title, status AS sub FROM tournament WHERE deleted_at IS NULL AND id IN %`, (id) => `${S5_ROUTES.tournaments}/${id}`);
  simple("draft", `SELECT id, name AS title, status AS sub FROM draft WHERE deleted_at IS NULL AND id IN %`, (id) => `${S5_ROUTES.drafts}/${id}`);
  return out;
}

/** Recent records you can link that the global search doesn't cover (awards, tournaments, drafts). */
export function extraLinkTargets(db: DB = getDb()): { subject: JournalLinkSubject; id: number; title: string }[] {
  const q = (subject: JournalLinkSubject, sql: string) => (db.prepare(sql).all() as { id: number; title: string }[]).map((r) => ({ subject, id: r.id, title: r.title }));
  return [
    ...q("award", `SELECT id, name AS title FROM award_ceremony ORDER BY updated_at DESC LIMIT 20`),
    ...q("tournament", `SELECT id, name AS title FROM tournament WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 20`),
    ...q("draft", `SELECT id, name AS title FROM draft WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 20`),
  ];
}
