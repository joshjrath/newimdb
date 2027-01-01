import { getDb, nowIso, type DB } from "../../db";
import { nextStamp } from "../stamp";
import { RepoError } from "../../errors";
import { slugify } from "../../domain/text";
import { newUid } from "../../repo/eco/util";
import { deleteUndoable, type Undoable } from "../../repo/eco/exactDelete";
import type { SubjectCard } from "../contracts";
import { resolveSubjects, type LinkSubject } from "./subjects";
import { visibleMask, type Positioned } from "./visibility";
import { indexSubject, removeFromIndex } from "../search";

/**
 * Personal Wiki. Notes in a small, safe markup (no HTML is ever rendered from a note):
 *   # Heading / ## Sub   - list item   **bold**  _italic_  `code`  > quote   ||spoiler||
 *   [[character:12|Name]]  [[media:<uid or id>]]  [[wiki:<slug>]]  [[franchise:3]]  [[lore:5]]  [[moment:9]]
 *   [label](https://…)  (http/https only)
 * Links are kept in wiki_link so backlinks and "mentioned in" work. `verification` separates your
 * personal notes, theories and facts you verified externally. Notes tied to a later point of a story
 * (reveal_*) are withheld on the server until you get there.
 */
export const WIKI_KINDS = ["note", "lore", "theory", "interpretation", "review", "research", "timeline"] as const;
export type WikiKind = (typeof WIKI_KINDS)[number];
export const VERIFICATION = ["personal", "theory", "external"] as const;
export type Verification = (typeof VERIFICATION)[number];
export const VERIFICATION_LABEL: Record<Verification, string> = { personal: "Personal note", theory: "Theory", external: "Verified externally" };
const LINKABLE = ["media", "character", "franchise", "lore", "moment", "memory", "wiki", "person", "list"] as const;
type Linkable = (typeof LINKABLE)[number];

// ---- markup -----------------------------------------------------------------------------------

export type Inline =
  | { t: "text"; v: string }
  | { t: "b" | "i" | "code" | "spoiler"; v: string }
  | { t: "link"; subject: Linkable; ref: string; label: string; href?: string | null; missing?: boolean }
  | { t: "url"; href: string; label: string };
export type Block = { t: "h1" | "h2" | "h3" | "p" | "quote"; c: Inline[] } | { t: "ul"; items: Inline[][] };

const LINK_RE = /\[\[([a-z_]+):([^\]|]+)(?:\|([^\]]+))?\]\]/g;

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  const re = /\[\[([a-z_]+):([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|\|\|([^|]+)\|\||`([^`]+)`|(?<![\p{L}\p{N}])_([^_]+)_(?![\p{L}\p{N}])/gu;
  let last = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(s)); ) {
    if (m.index > last) out.push({ t: "text", v: s.slice(last, m.index) });
    if (m[1]) {
      const subject = m[1] as Linkable;
      if ((LINKABLE as readonly string[]).includes(subject)) out.push({ t: "link", subject, ref: m[2].trim(), label: (m[3] ?? m[2]).trim() });
      else out.push({ t: "text", v: m[0] });
    } else if (m[4]) out.push({ t: "url", href: m[5], label: m[4] });
    else if (m[6]) out.push({ t: "b", v: m[6] });
    else if (m[7]) out.push({ t: "spoiler", v: m[7] });
    else if (m[8]) out.push({ t: "code", v: m[8] });
    else if (m[9]) out.push({ t: "i", v: m[9] });
    last = re.lastIndex;
  }
  if (last < s.length) out.push({ t: "text", v: s.slice(last) });
  return out;
}

export function parseBody(body: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: Inline[][] | null = null;
  const flush = () => {
    if (para.length) blocks.push({ t: "p", c: parseInline(para.join(" ")) });
    para = [];
    if (list) blocks.push({ t: "ul", items: list });
    list = null;
  };
  for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) { flush(); continue; }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) { flush(); blocks.push({ t: (["h1", "h2", "h3"] as const)[h[1].length - 1], c: parseInline(h[2]) }); continue; }
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (li) { if (para.length) { blocks.push({ t: "p", c: parseInline(para.join(" ")) }); para = []; } (list ??= []).push(parseInline(li[1])); continue; }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) { flush(); blocks.push({ t: "quote", c: parseInline(q[1]) }); continue; }
    if (list) { blocks.push({ t: "ul", items: list }); list = null; }
    para.push(line.trim());
  }
  flush();
  return blocks;
}

/** Resolve a link's ref (id, media uid, or wiki slug) to a numeric id. */
function resolveRef(db: DB, subject: Linkable, ref: string): number | null {
  if (subject === "wiki") return (db.prepare(`SELECT id FROM wiki_note WHERE slug = ?`).pluck().get(ref) as number | undefined) ?? (/^\d+$/.test(ref) ? ((db.prepare(`SELECT id FROM wiki_note WHERE id = ?`).pluck().get(Number(ref)) as number | undefined) ?? null) : null);
  if (subject === "media" && !/^\d+$/.test(ref)) return (db.prepare(`SELECT id FROM media WHERE uid = ?`).pluck().get(ref) as number | undefined) ?? null;
  return /^\d+$/.test(ref) ? Number(ref) : null;
}

export function extractLinks(body: string, db: DB): { subject: Linkable; id: number }[] {
  const out = new Map<string, { subject: Linkable; id: number }>();
  for (const m of body.matchAll(LINK_RE)) {
    const subject = m[1] as Linkable;
    if (!(LINKABLE as readonly string[]).includes(subject)) continue;
    const id = resolveRef(db, subject, m[2].trim());
    if (id != null) out.set(`${subject}:${id}`, { subject, id });
  }
  return [...out.values()];
}

// ---- notes ------------------------------------------------------------------------------------

export interface WikiInput {
  title: string;
  body?: string;
  slug?: string;
  kind?: WikiKind;
  verification?: Verification;
  subject?: { subject: Linkable; id: number } | null;
  revealMediaId?: number | null;
  revealEpisodeId?: number | null;
  revealUnitId?: number | null;
  tags?: string[];
  businessRelevant?: boolean;
}

interface Row { id: number; uid: string; slug: string; title: string; body: string; kind: WikiKind; verification: Verification; subject: string | null; subject_id: number | null; reveal_media_id: number | null; reveal_episode_id: number | null; reveal_unit_id: number | null; tags: string; business_relevant: number; created_at: string; updated_at: string }

export interface WikiNoteView {
  id: number;
  uid: string;
  slug: string;
  title: string;
  kind: WikiKind;
  verification: Verification;
  withheld: boolean;
  /** Raw text for editing (null when withheld). */
  body: string | null;
  blocks: Block[];
  subject: SubjectCard | null;
  reveal: { mediaId: number | null; episodeId: number | null; unitId: number | null; label: string | null };
  tags: string[];
  businessRelevant: boolean;
  backlinks: { id: number; slug: string; title: string }[];
  links: SubjectCard[];
  revisions: number;
  createdAt: string;
  updatedAt: string;
}

const historyOn = (db: DB) => (db.prepare(`SELECT value FROM app_setting WHERE key = 'wiki_history'`).pluck().get() as string | undefined) !== "off";
export function setWikiHistory(on: boolean, db: DB = getDb()) {
  db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES ('wiki_history', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(on ? "on" : "off", nowIso());
  return { history: on };
}
export const wikiHistoryEnabled = (db: DB = getDb()) => historyOn(db);

function uniqueSlug(db: DB, base: string, self?: number): string {
  const b = slugify(base).slice(0, 80) || "note";
  for (let i = 1; ; i++) {
    const s = i === 1 ? b : `${b}-${i}`;
    const hit = db.prepare(`SELECT id FROM wiki_note WHERE slug = ?`).pluck().get(s) as number | undefined;
    if (!hit || hit === self) return s;
  }
}
const cleanTags = (t: string[] | undefined) => [...new Set((t ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean))].slice(0, 20);

function checkReveal(db: DB, a: Pick<WikiInput, "revealMediaId" | "revealEpisodeId" | "revealUnitId">) {
  if ((a.revealEpisodeId || a.revealUnitId) && !a.revealMediaId) throw new RepoError("invalid", "Pick the title the spoiler point belongs to.");
  if (a.revealMediaId && !db.prepare(`SELECT 1 FROM media WHERE id = ?`).get(a.revealMediaId)) throw new RepoError("invalid", "That title doesn't exist.");
  if (a.revealEpisodeId && !db.prepare(`SELECT 1 FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ? AND s.media_id = ?`).get(a.revealEpisodeId, a.revealMediaId)) throw new RepoError("invalid", "That episode isn't part of the title.");
  if (a.revealUnitId && !db.prepare(`SELECT 1 FROM reading_unit WHERE id = ? AND media_id = ?`).get(a.revealUnitId, a.revealMediaId)) throw new RepoError("invalid", "That chapter isn't part of the title.");
}
function syncLinks(db: DB, id: number, body: string) {
  db.prepare(`DELETE FROM wiki_link WHERE note_id = ?`).run(id);
  const ins = db.prepare(`INSERT OR IGNORE INTO wiki_link (note_id, subject, subject_id) VALUES (?,?,?)`);
  for (const l of extractLinks(body, db)) if (!(l.subject === "wiki" && l.id === id)) ins.run(id, l.subject, l.id);
}

export function createWikiNote(a: WikiInput, db: DB = getDb()): WikiNoteView {
  if (!a.title.trim()) throw new RepoError("invalid", "Give the note a title.");
  checkReveal(db, a);
  const at = nowIso();
  const id = db.transaction(() => {
    const r = db
      .prepare(`INSERT INTO wiki_note (uid, slug, title, body, kind, verification, subject, subject_id, reveal_media_id, reveal_episode_id, reveal_unit_id, tags, business_relevant, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(newUid(), uniqueSlug(db, a.slug || a.title), a.title.trim(), a.body ?? "", a.kind ?? "note", a.verification ?? "personal", a.subject?.subject ?? null, a.subject?.id ?? null, a.revealMediaId ?? null, a.revealEpisodeId ?? null, a.revealUnitId ?? null, JSON.stringify(cleanTags(a.tags)), a.businessRelevant ? 1 : 0, at, at);
    const nid = Number(r.lastInsertRowid);
    syncLinks(db, nid, a.body ?? "");
    indexSubject(db, "wiki", nid);
    return nid;
  })();
  return getWikiNote(id, db, { shield: false })!;
}

export type WikiPatch = Partial<WikiInput> & { id: number; expectUpdatedAt?: string };
/** Save an edit. The previous text is kept as a revision (when history is on). Refuses stale edits. */
export function updateWikiNote(p: WikiPatch, db: DB = getDb()): WikiNoteView {
  const cur = db.prepare(`SELECT * FROM wiki_note WHERE id = ?`).get(p.id) as Row | undefined;
  if (!cur) throw new RepoError("not_found", "That note no longer exists.");
  if (p.expectUpdatedAt && p.expectUpdatedAt !== cur.updated_at) throw new RepoError("conflict", "This note was changed elsewhere since you opened it. Copy your text, reload, and apply it again.");
  const reveal = { revealMediaId: p.revealMediaId !== undefined ? p.revealMediaId : cur.reveal_media_id, revealEpisodeId: p.revealEpisodeId !== undefined ? p.revealEpisodeId : cur.reveal_episode_id, revealUnitId: p.revealUnitId !== undefined ? p.revealUnitId : cur.reveal_unit_id };
  checkReveal(db, reveal);
  const sets: string[] = [];
  const vals: unknown[] = [];
  const put = (c: string, v: unknown) => (sets.push(`${c} = ?`), vals.push(v));
  if (p.title !== undefined) {
    if (!p.title.trim()) throw new RepoError("invalid", "Give the note a title.");
    put("title", p.title.trim());
  }
  if (p.body !== undefined) put("body", p.body);
  if (p.slug !== undefined) put("slug", uniqueSlug(db, p.slug || p.title || cur.title, cur.id));
  if (p.kind !== undefined) put("kind", p.kind);
  if (p.verification !== undefined) put("verification", p.verification);
  if (p.subject !== undefined) (put("subject", p.subject?.subject ?? null), put("subject_id", p.subject?.id ?? null));
  if (p.revealMediaId !== undefined) put("reveal_media_id", p.revealMediaId);
  if (p.revealEpisodeId !== undefined) put("reveal_episode_id", p.revealEpisodeId);
  if (p.revealUnitId !== undefined) put("reveal_unit_id", p.revealUnitId);
  if (p.tags !== undefined) put("tags", JSON.stringify(cleanTags(p.tags)));
  if (p.businessRelevant !== undefined) put("business_relevant", p.businessRelevant ? 1 : 0);
  if (!sets.length) return getWikiNote(p.id, db, { shield: false })!;
  const at = nextStamp(cur.updated_at);
  db.transaction(() => {
    const textChanged = (p.body !== undefined && p.body !== cur.body) || (p.title !== undefined && p.title.trim() !== cur.title);
    if (textChanged && historyOn(db)) db.prepare(`INSERT INTO wiki_revision (note_id, title, body, saved_at) VALUES (?,?,?,?)`).run(cur.id, cur.title, cur.body, cur.updated_at);
    put("updated_at", at);
    db.prepare(`UPDATE wiki_note SET ${sets.join(", ")} WHERE id = ?`).run(...(vals as never[]), p.id);
    if (p.body !== undefined) syncLinks(db, p.id, p.body);
    indexSubject(db, "wiki", p.id);
  })();
  return getWikiNote(p.id, db, { shield: false })!;
}

export function listRevisions(noteId: number, db: DB = getDb()) {
  return db.prepare(`SELECT id, title, length(body) AS chars, saved_at AS savedAt FROM wiki_revision WHERE note_id = ? ORDER BY saved_at DESC, id DESC LIMIT 100`).all(noteId) as { id: number; title: string; chars: number; savedAt: string }[];
}
export function getRevision(id: number, db: DB = getDb()) {
  return db.prepare(`SELECT id, note_id AS noteId, title, body, saved_at AS savedAt FROM wiki_revision WHERE id = ?`).get(id) as { id: number; noteId: number; title: string; body: string; savedAt: string } | undefined;
}
/** Bring back an older version. The current text is saved as a revision first, so nothing is lost. */
export function restoreRevision(revisionId: number, expectUpdatedAt: string | undefined, db: DB = getDb()): WikiNoteView {
  const r = getRevision(revisionId, db);
  if (!r) throw new RepoError("not_found", "That version no longer exists.");
  const cur = db.prepare(`SELECT title, body, updated_at FROM wiki_note WHERE id = ?`).get(r.noteId) as { title: string; body: string; updated_at: string } | undefined;
  if (!cur) throw new RepoError("not_found", "That note no longer exists.");
  return db.transaction(() => {
    if (!historyOn(db)) db.prepare(`INSERT INTO wiki_revision (note_id, title, body, saved_at) VALUES (?,?,?,?)`).run(r.noteId, cur.title, cur.body, cur.updated_at);
    return updateWikiNote({ id: r.noteId, title: r.title, body: r.body, expectUpdatedAt }, db);
  })();
}

export function deleteWikiNote(id: number, db: DB = getDb()): Undoable {
  const n = db.prepare(`SELECT title FROM wiki_note WHERE id = ?`).get(id) as { title: string } | undefined;
  if (!n) throw new RepoError("not_found", "That note no longer exists.");
  const r = deleteUndoable(db, "wiki_note", { id }, `Wiki note “${n.title}”`);
  removeFromIndex(db, "wiki", id);
  return r;
}

function positionOf(r: Row): Positioned {
  // Not tied to a story point → not a spoiler. Tied to a title only → withheld until you finish it.
  return r.reveal_media_id ? { mediaId: r.reveal_media_id, episodeId: r.reveal_episode_id, unitId: r.reveal_unit_id, spoiler: "auto" } : { mediaId: null, spoiler: "none" };
}

function toViews(rows: Row[], db: DB, opts: { shield?: boolean; full?: boolean }): WikiNoteView[] {
  const mask = visibleMask(rows.map(positionOf), db, { shield: opts.shield });
  const subjects = resolveSubjects(rows.filter((r) => r.subject && r.subject_id).map((r) => ({ subject: r.subject as LinkSubject, id: r.subject_id! })), db);
  const revealLabel = db.prepare(`SELECT m.title || COALESCE((SELECT ' · E' || e.number FROM episode e WHERE e.id = ?), '') || COALESCE((SELECT ' · ' || u.kind || ' ' || u.number FROM reading_unit u WHERE u.id = ?), '') FROM media m WHERE m.id = ?`).pluck();
  return rows.map((r, k) => {
    const shown = mask[k];
    let blocks: Block[] = [];
    let links: SubjectCard[] = [];
    let backlinks: WikiNoteView["backlinks"] = [];
    if (shown && opts.full) {
      blocks = parseBody(r.body);
      const found = db.prepare(`SELECT subject, subject_id FROM wiki_link WHERE note_id = ?`).all(r.id) as { subject: LinkSubject; subject_id: number }[];
      const cards = resolveSubjects(found.map((f) => ({ subject: f.subject, id: f.subject_id })), db);
      links = found.map((f) => cards.get(`${f.subject}:${f.subject_id}`)).filter((c): c is SubjectCard => !!c);
      withhold(blocks, db, opts.shield);
      const bl = db.prepare(`SELECT w.* FROM wiki_link l JOIN wiki_note w ON w.id = l.note_id WHERE l.subject = 'wiki' AND l.subject_id = ? ORDER BY w.title COLLATE NOCASE`).all(r.id) as Row[];
      const blMask = visibleMask(bl.map(positionOf), db, { shield: opts.shield });
      backlinks = bl.filter((_, i) => blMask[i]).map((b) => ({ id: b.id, slug: b.slug, title: b.title }));
    }
    return {
      id: r.id, uid: r.uid, slug: r.slug,
      title: shown ? r.title : "Hidden note",
      kind: r.kind, verification: r.verification, withheld: !shown,
      body: shown && opts.full ? r.body : null,
      blocks,
      subject: r.subject && r.subject_id ? (subjects.get(`${r.subject}:${r.subject_id}`) ?? null) : null,
      reveal: { mediaId: r.reveal_media_id, episodeId: shown ? r.reveal_episode_id : null, unitId: shown ? r.reveal_unit_id : null, label: r.reveal_media_id && shown ? ((revealLabel.get(r.reveal_episode_id, r.reveal_unit_id, r.reveal_media_id) as string | undefined) ?? null) : null },
      tags: shown ? (JSON.parse(r.tags) as string[]) : [],
      businessRelevant: Boolean(r.business_relevant),
      backlinks, links,
      revisions: opts.full ? (db.prepare(`SELECT COUNT(*) FROM wiki_revision WHERE note_id = ?`).pluck().get(r.id) as number) : 0,
      createdAt: r.created_at, updatedAt: r.updated_at,
    };
  });
}

/** Resolve inline links for display; a link to a note/moment you may not see yet becomes plain "hidden". */
function withhold(blocks: Block[], db: DB, shield?: boolean) {
  const inl: Extract<Inline, { t: "link" }>[] = [];
  for (const b of blocks) for (const line of b.t === "ul" ? b.items : [b.c]) for (const i of line) if (i.t === "link") inl.push(i);
  if (!inl.length) return;
  const ids = inl.map((i) => ({ i, id: resolveRef(db, i.subject, i.ref) }));
  const cards = resolveSubjects(ids.filter((x) => x.id != null).map((x) => ({ subject: x.i.subject as LinkSubject, id: x.id! })), db);
  // Links to wiki notes and moments carry their own spoiler point.
  const wikiRows = ids.filter((x) => x.i.subject === "wiki" && x.id != null);
  const wikiMask = visibleMask(wikiRows.map((x) => positionOf(db.prepare(`SELECT * FROM wiki_note WHERE id = ?`).get(x.id) as Row)), db, { shield });
  const momRows = ids.filter((x) => x.i.subject === "moment" && x.id != null);
  const momMask = visibleMask(momRows.map((x) => { const m = db.prepare(`SELECT media_id, episode_id, unit_id, spoiler FROM moment WHERE id = ?`).get(x.id) as { media_id: number; episode_id: number | null; unit_id: number | null; spoiler: "auto" } | undefined; return m ? { mediaId: m.media_id, episodeId: m.episode_id, unitId: m.unit_id, spoiler: m.spoiler } : { mediaId: null, spoiler: "none" as const }; }), db, { shield });
  for (const x of ids) {
    const card = x.id != null ? cards.get(`${x.i.subject}:${x.id}`) : undefined;
    x.i.href = card?.href ?? null;
    x.i.missing = !card;
  }
  wikiRows.forEach((x, k) => { if (!wikiMask[k]) (x.i.href = null), (x.i.label = "hidden note"); });
  momRows.forEach((x, k) => { if (!momMask[k]) (x.i.href = null), (x.i.label = "hidden moment"); });
}

export function getWikiNote(id: number, db: DB = getDb(), opts: { shield?: boolean } = {}): WikiNoteView | null {
  const r = db.prepare(`SELECT * FROM wiki_note WHERE id = ?`).get(id) as Row | undefined;
  return r ? toViews([r], db, { ...opts, full: true })[0] : null;
}
export function getWikiBySlug(slug: string, db: DB = getDb()): WikiNoteView | null {
  const r = db.prepare(`SELECT * FROM wiki_note WHERE slug = ?`).get(slug) as Row | undefined;
  return r ? toViews([r], db, { full: true })[0] : null;
}

export interface WikiQuery { kind?: WikiKind; verification?: Verification; tag?: string; subject?: { subject: Linkable; id: number }; q?: string; limit?: number; offset?: number }
export function listWikiNotes(q: WikiQuery = {}, db: DB = getDb()): { items: WikiNoteView[]; total: number; withheld: number; tags: string[] } {
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.kind) (where.push(`kind = ?`), args.push(q.kind));
  if (q.verification) (where.push(`verification = ?`), args.push(q.verification));
  if (q.tag) (where.push(`EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)`), args.push(q.tag.toLowerCase()));
  // About this subject, or mentioning it.
  if (q.subject) (where.push(`((subject = ? AND subject_id = ?) OR EXISTS (SELECT 1 FROM wiki_link l WHERE l.note_id = wiki_note.id AND l.subject = ? AND l.subject_id = ?))`), args.push(q.subject.subject, q.subject.id, q.subject.subject, q.subject.id));
  if (q.q?.trim()) {
    const like = `%${q.q.trim().replace(/[%_]/g, (c) => "\\" + c)}%`;
    where.push(`(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')`);
    args.push(like, like);
  }
  const rows = db.prepare(`SELECT * FROM wiki_note ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY updated_at DESC, id DESC`).all(...args) as Row[];
  const views = toViews(rows, db, { full: false });
  const shown = views.filter((v) => !v.withheld);
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  const offset = Math.max(q.offset ?? 0, 0);
  return { items: shown.slice(offset, offset + limit), total: shown.length, withheld: views.length - shown.length, tags: [...new Set(shown.flatMap((v) => v.tags))].sort() };
}

/** Business-relevant notes (the bridge's research export reads this; nothing else leaves the app). */
export function businessRelevantNotes(db: DB = getDb()) {
  return db.prepare(`SELECT uid AS externalId, title, kind, verification, tags, updated_at AS updatedAt FROM wiki_note WHERE business_relevant = 1 ORDER BY updated_at`).all() as { externalId: string; title: string; kind: WikiKind; verification: Verification; tags: string; updatedAt: string }[];
}
