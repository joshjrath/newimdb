import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { nextStamp } from "../../s4/stamp";
import { newUid } from "../../repo/eco/util";
import { deleteUndoable, type Undoable } from "../../repo/eco/exactDelete";
import { recordHistory } from "../history/record";
import { noteBridgeChange } from "../bridge/changes";
import { parseJournal, plainText, type JBlock } from "./markup";
import { assertLinkable, JOURNAL_LINK_SUBJECTS, resolveJournalLinks, type JournalLinkCard, type JournalLinkSubject } from "./links";

/**
 * Entertainment Journal — chronological, personal reflections and experiences.
 *
 * How it differs from its neighbours (and links to them rather than duplicating them):
 *   Moments      one memorable scene, fight, quote or ending
 *   Memory Vault a significant personal memory (a cinema trip, a first, a convention)
 *   Wiki         organised knowledge, lore and theories
 *   Journal      what you thought and felt, dated, in your own words, over time
 *
 * Private always. Only an excerpt you explicitly approve (share_excerpt) can leave the app, to
 * Ash HQ through the bridge feed; the whole journal, attachments and links never do.
 */

export const JOURNAL_DATE_PRECISIONS = ["day", "month", "year", "approximate", "unknown"] as const;
export type JournalDatePrecision = (typeof JOURNAL_DATE_PRECISIONS)[number];
/** Suggestions only; any short tag is accepted. */
export const MOOD_SUGGESTIONS = ["moved", "thrilled", "comforted", "nostalgic", "heartbroken", "inspired", "unsettled", "amused", "conflicted", "awestruck", "cosy", "disappointed"] as const;
export const EXCERPT_MAX = 500;
export const MAX_ATTACHMENTS = 20;
export const MAX_LINKS = 50;

export interface JournalInput {
  title?: string;
  body?: string;
  datePrecision?: JournalDatePrecision;
  /** YYYY-MM-DD (day), YYYY-MM (month), YYYY (year), any of those (approximate), null (unknown). */
  entryDate?: string | null;
  moods?: string[];
  favourite?: boolean;
  links?: { subject: JournalLinkSubject; id: number }[];
  /** The gentle prompt this entry answers, if any. */
  promptKey?: string | null;
}

export interface JournalAttachment { id: number; url: string; caption: string; createdAt: string }
export interface JournalSummary {
  id: number;
  uid: string;
  title: string;
  excerpt: string;
  entryDate: string | null;
  datePrecision: JournalDatePrecision;
  when: string;
  moods: string[];
  favourite: boolean;
  shared: boolean;
  links: JournalLinkCard[];
  cover: string | null;
  attachments: number;
  createdAt: string;
  updatedAt: string;
}
export interface JournalEntryView extends JournalSummary {
  body: string;
  blocks: JBlock[];
  attachmentsList: JournalAttachment[];
  shareExcerpt: string | null;
  shareApprovedAt: string | null;
  promptKey: string | null;
  revisions: number;
}

interface Row {
  id: number; uid: string; title: string; body: string; entry_date: string | null; date_precision: JournalDatePrecision; moods: string;
  favourite: number; share_excerpt: string | null; share_approved_at: string | null; prompt_key: string | null; created_at: string; updated_at: string; deleted_at: string | null;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const isDay = (s: string) => /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s) && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;
const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const isYear = (s: string) => /^\d{4}$/.test(s);

/** Validate a date for its precision. Never completes, rounds or invents any part of a date. */
export function normalizeEntryDate(p: JournalDatePrecision, raw: string | null | undefined): string | null {
  const d = raw?.trim() || null;
  const bad = (m: string) => new RepoError("invalid", m);
  switch (p) {
    case "unknown":
      if (d) throw bad("An entry with an unknown date has no date — choose a precision to add one.");
      return null;
    case "day":
      if (!d || !isDay(d)) throw bad("Give the date as YYYY-MM-DD.");
      return d;
    case "month":
      if (!d || !isMonth(d)) throw bad("Give the month as YYYY-MM.");
      return d;
    case "year":
      if (!d || !isYear(d)) throw bad("Give the year as YYYY.");
      return d;
    case "approximate":
      if (!d || !(isDay(d) || isMonth(d) || isYear(d))) throw bad("Give an approximate date as YYYY-MM-DD, YYYY-MM or YYYY.");
      return d;
  }
}

/** The date exactly as precisely as it was recorded ("2019" never becomes "1 January 2019"). */
export function describeEntryDate(p: JournalDatePrecision, d: string | null): string {
  if (p === "unknown" || !d) return "Date unknown";
  const fmt = (s: string) => (isDay(s) ? `${Number(s.slice(8, 10))} ${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}` : isMonth(s) ? `${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}` : s);
  return p === "approximate" ? `Around ${fmt(d)}` : fmt(d);
}

const cleanMoods = (m: string[] | undefined) => [...new Set((m ?? []).map((x) => x.trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 12);
const normalizeWs = (s: string) => s.replace(/\s+/g, " ").trim();

function requireRow(db: DB, id: number): Row {
  const r = db.prepare(`SELECT * FROM journal_entry WHERE id = ? AND deleted_at IS NULL`).get(id) as Row | undefined;
  if (!r) throw new RepoError("not_found", "That journal entry no longer exists.");
  return r;
}

function setLinks(db: DB, entryId: number, links: JournalInput["links"]) {
  if (!links) return;
  const uniq = [...new Map(links.map((l) => [`${l.subject}:${l.id}`, l])).values()];
  if (uniq.length > MAX_LINKS) throw new RepoError("invalid", `An entry can link to at most ${MAX_LINKS} records.`);
  for (const l of uniq) {
    if (!(JOURNAL_LINK_SUBJECTS as readonly string[]).includes(l.subject)) throw new RepoError("invalid", "That kind of record can't be linked.");
    assertLinkable(db, l.subject, l.id);
  }
  db.prepare(`DELETE FROM journal_link WHERE entry_id = ?`).run(entryId);
  const ins = db.prepare(`INSERT OR IGNORE INTO journal_link (entry_id, subject, subject_id) VALUES (?,?,?)`);
  for (const l of uniq) ins.run(entryId, l.subject, l.id);
}

function mediaOfLinks(db: DB, entryId: number): number | null {
  return (db.prepare(`SELECT subject_id FROM journal_link WHERE entry_id = ? AND subject IN ('media','review') ORDER BY rowid LIMIT 1`).pluck().get(entryId) as number | undefined) ?? null;
}

export function createJournalEntry(a: JournalInput, db: DB = getDb()): JournalEntryView {
  const title = (a.title ?? "").trim();
  const body = a.body ?? "";
  if (!title && !body.trim()) throw new RepoError("invalid", "Write something, or give the entry a title.");
  const precision = a.datePrecision ?? (a.entryDate ? "day" : "unknown");
  const date = normalizeEntryDate(precision, a.entryDate);
  const at = nowIso();
  const id = db.transaction(() => {
    const r = db
      .prepare(`INSERT INTO journal_entry (uid, title, body, entry_date, date_precision, moods, favourite, prompt_key, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(newUid(), title, body, date, precision, JSON.stringify(cleanMoods(a.moods)), a.favourite ? 1 : 0, a.promptKey?.slice(0, 120) || null, at, at);
    const eid = Number(r.lastInsertRowid);
    setLinks(db, eid, a.links);
    recordHistory({ kind: "journal_written", subject: "journal", subjectId: eid, mediaId: mediaOfLinks(db, eid), after: { title, datePrecision: precision, entryDate: date } }, db);
    return eid;
  })();
  return getJournalEntry(id, db)!;
}

export type JournalPatch = JournalInput & { id: number; expectUpdatedAt?: string };

/**
 * Save an edit. The previous title and text are kept as a revision whenever they change, and the
 * save is refused if the entry was changed elsewhere since you opened it (stale-edit protection).
 */
export function updateJournalEntry(p: JournalPatch, db: DB = getDb()): JournalEntryView {
  const cur = requireRow(db, p.id);
  if (p.expectUpdatedAt && p.expectUpdatedAt !== cur.updated_at) throw new RepoError("conflict", "This entry was changed elsewhere since you opened it. Copy your text, reload, and apply it again.");
  const sets: string[] = [];
  const vals: unknown[] = [];
  const put = (c: string, v: unknown) => (sets.push(`${c} = ?`), vals.push(v));
  const title = p.title !== undefined ? p.title.trim() : cur.title;
  const body = p.body !== undefined ? p.body : cur.body;
  if (!title && !body.trim()) throw new RepoError("invalid", "Write something, or give the entry a title.");
  if (p.title !== undefined) put("title", title);
  if (p.body !== undefined) put("body", body);
  if (p.datePrecision !== undefined || p.entryDate !== undefined) {
    const precision = p.datePrecision ?? cur.date_precision;
    put("date_precision", precision);
    put("entry_date", normalizeEntryDate(precision, p.entryDate !== undefined ? p.entryDate : cur.entry_date));
  }
  if (p.moods !== undefined) put("moods", JSON.stringify(cleanMoods(p.moods)));
  if (p.favourite !== undefined) put("favourite", p.favourite ? 1 : 0);
  if (!sets.length && !p.links) return getJournalEntry(p.id, db)!;
  const at = nextStamp(cur.updated_at);
  db.transaction(() => {
    const textChanged = title !== cur.title || body !== cur.body;
    if (textChanged) db.prepare(`INSERT INTO journal_revision (entry_id, title, body, saved_at) VALUES (?,?,?,?)`).run(cur.id, cur.title, cur.body, cur.updated_at);
    put("updated_at", at);
    db.prepare(`UPDATE journal_entry SET ${sets.join(", ")} WHERE id = ?`).run(...(vals as never[]), p.id);
    setLinks(db, p.id, p.links);
  })();
  return getJournalEntry(p.id, db)!;
}

export function setJournalFavourite(id: number, favourite: boolean, db: DB = getDb()) {
  const cur = requireRow(db, id);
  if (Boolean(cur.favourite) === favourite) return getJournalEntry(id, db)!;
  db.prepare(`UPDATE journal_entry SET favourite = ?, updated_at = ? WHERE id = ?`).run(favourite ? 1 : 0, nextStamp(cur.updated_at), id);
  return getJournalEntry(id, db)!;
}

// ---- revisions ----------------------------------------------------------------------------------

export function listJournalRevisions(entryId: number, db: DB = getDb()) {
  requireRow(db, entryId);
  return db.prepare(`SELECT id, title, length(body) AS chars, saved_at AS savedAt FROM journal_revision WHERE entry_id = ? ORDER BY saved_at DESC, id DESC LIMIT 200`).all(entryId) as { id: number; title: string; chars: number; savedAt: string }[];
}
export function getJournalRevision(id: number, db: DB = getDb()) {
  const r = db.prepare(`SELECT r.id, r.entry_id AS entryId, r.title, r.body, r.saved_at AS savedAt FROM journal_revision r JOIN journal_entry e ON e.id = r.entry_id WHERE r.id = ? AND e.deleted_at IS NULL`).get(id) as { id: number; entryId: number; title: string; body: string; savedAt: string } | undefined;
  return r ? { ...r, blocks: parseJournal(r.body) } : null;
}
/** Bring back an older version. The current text becomes a revision first, so nothing is lost. */
export function restoreJournalRevision(revisionId: number, expectUpdatedAt: string | undefined, db: DB = getDb()): JournalEntryView {
  const r = getJournalRevision(revisionId, db);
  if (!r) throw new RepoError("not_found", "That version no longer exists.");
  return updateJournalEntry({ id: r.entryId, title: r.title, body: r.body, expectUpdatedAt }, db);
}

// ---- attachments --------------------------------------------------------------------------------

/** Only files stored through the app's own upload endpoint (type and size checked there). */
const UPLOAD_URL = /^\/api\/uploads\/[0-9a-f-]{36}\.(jpg|png|webp|gif|avif)$/;

export function addJournalAttachment(entryId: number, url: string, caption = "", db: DB = getDb()): JournalAttachment[] {
  const cur = requireRow(db, entryId);
  if (!UPLOAD_URL.test(url)) throw new RepoError("invalid", "Attach an image uploaded here (JPEG, PNG, WebP, GIF or AVIF, under 10 MB).");
  const n = db.prepare(`SELECT COUNT(*) FROM journal_attachment WHERE entry_id = ?`).pluck().get(entryId) as number;
  if (n >= MAX_ATTACHMENTS) throw new RepoError("invalid", `An entry can have at most ${MAX_ATTACHMENTS} images.`);
  db.transaction(() => {
    db.prepare(`INSERT INTO journal_attachment (entry_id, url, caption, created_at) VALUES (?,?,?,?)`).run(entryId, url, caption.trim().slice(0, 300), nowIso());
    db.prepare(`UPDATE journal_entry SET updated_at = ? WHERE id = ?`).run(nextStamp(cur.updated_at), entryId);
  })();
  return attachmentsOf(db, entryId);
}
export function removeJournalAttachment(attachmentId: number, db: DB = getDb()): Undoable {
  const a = db.prepare(`SELECT a.entry_id FROM journal_attachment a JOIN journal_entry e ON e.id = a.entry_id WHERE a.id = ? AND e.deleted_at IS NULL`).get(attachmentId) as { entry_id: number } | undefined;
  if (!a) throw new RepoError("not_found", "That image is no longer attached.");
  return deleteUndoable(db, "journal_attachment", { id: attachmentId }, "Journal image");
}
const attachmentsOf = (db: DB, entryId: number) =>
  db.prepare(`SELECT id, url, caption, created_at AS createdAt FROM journal_attachment WHERE entry_id = ? ORDER BY id`).all(entryId) as JournalAttachment[];

// ---- sharing an excerpt with Ash HQ --------------------------------------------------------------

/**
 * Approve one excerpt of an entry for Ash HQ. The excerpt must be text from the entry itself (so a
 * share never carries anything you didn't write there), at most EXCERPT_MAX characters, and needs
 * `confirm: true` — the screen shows the exact text first. Nothing else of the entry is shared.
 */
export function approveJournalExcerpt(id: number, excerpt: string, confirm: boolean, db: DB = getDb()): JournalEntryView {
  const cur = requireRow(db, id);
  const ex = normalizeWs(excerpt);
  if (!ex) throw new RepoError("invalid", "Choose the words you want to share.");
  if (ex.length > EXCERPT_MAX) throw new RepoError("invalid", `An excerpt can be at most ${EXCERPT_MAX} characters.`);
  const source = normalizeWs(`${cur.title}\n${plainText(cur.body)}`);
  if (!source.includes(ex)) throw new RepoError("invalid", "The excerpt must be words from this entry.");
  if (!confirm) throw new RepoError("needs_confirmation", "This exact text will be shared with Ash HQ once it's connected. Confirm to continue.", { excerpt: ex });
  db.transaction(() => {
    db.prepare(`UPDATE journal_entry SET share_excerpt = ?, share_approved_at = ?, updated_at = ? WHERE id = ?`).run(ex, nowIso(), nextStamp(cur.updated_at), id);
    noteBridgeChange("journal_excerpt", id, "upsert", db);
  })();
  return getJournalEntry(id, db)!;
}
/** Withdraw approval: the excerpt is cleared and connected apps are told to delete it. */
export function withdrawJournalExcerpt(id: number, db: DB = getDb()): JournalEntryView {
  const cur = requireRow(db, id);
  if (cur.share_excerpt == null && cur.share_approved_at == null) return getJournalEntry(id, db)!;
  db.transaction(() => {
    db.prepare(`UPDATE journal_entry SET share_excerpt = NULL, share_approved_at = NULL, updated_at = ? WHERE id = ?`).run(nextStamp(cur.updated_at), id);
    noteBridgeChange("journal_excerpt", id, "delete", db);
  })();
  return getJournalEntry(id, db)!;
}

/** Approved excerpts only — what a bridge feed may read. Never the body, links or attachments. */
export function approvedJournalExcerpts(db: DB = getDb()): { entryId: number; uid: string; excerpt: string; entryDate: string | null; datePrecision: JournalDatePrecision; approvedAt: string }[] {
  return db.prepare(`SELECT id AS entryId, uid, share_excerpt AS excerpt, entry_date AS entryDate, date_precision AS datePrecision, share_approved_at AS approvedAt FROM journal_entry WHERE deleted_at IS NULL AND share_excerpt IS NOT NULL AND share_approved_at IS NOT NULL ORDER BY share_approved_at, id`).all() as never;
}

// ---- delete (recoverable) --------------------------------------------------------------------------

/**
 * Delete an entry through the app's exact, recoverable delete: it appears in Recently Deleted with
 * its links, revisions and attachments, and restores with the same ids. A shared excerpt is
 * withdrawn from connected apps at once.
 */
export function deleteJournalEntry(id: number, db: DB = getDb()): Undoable {
  const cur = requireRow(db, id);
  return db.transaction(() => {
    const r = deleteUndoable(db, "journal_entry", { id }, `Journal entry “${cur.title || describeEntryDate(cur.date_precision, cur.entry_date)}”`);
    if (cur.share_excerpt != null) noteBridgeChange("journal_excerpt", id, "delete", db);
    return r;
  })();
}

// ---- reading --------------------------------------------------------------------------------------

function summaries(rows: Row[], db: DB, opts: { reveal?: boolean } = {}): JournalSummary[] {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const IN = `(${ids.map(() => "?").join(",")})`;
  const links = db.prepare(`SELECT entry_id, subject, subject_id FROM journal_link WHERE entry_id IN ${IN} ORDER BY rowid`).all(...ids) as { entry_id: number; subject: JournalLinkSubject; subject_id: number }[];
  const cards = resolveJournalLinks(links.map((l) => ({ subject: l.subject, id: l.subject_id })), db, opts);
  const atts = db.prepare(`SELECT entry_id, url FROM journal_attachment WHERE entry_id IN ${IN} ORDER BY id`).all(...ids) as { entry_id: number; url: string }[];
  return rows.map((r) => {
    const mine = links.filter((l) => l.entry_id === r.id).map((l) => cards.get(`${l.subject}:${l.subject_id}`)).filter((c): c is JournalLinkCard => !!c);
    const myAtts = atts.filter((a) => a.entry_id === r.id);
    const text = plainText(r.body).replace(/\s+/g, " ").trim();
    return {
      id: r.id, uid: r.uid, title: r.title,
      excerpt: text.length > 240 ? text.slice(0, 237).trimEnd() + "…" : text,
      entryDate: r.entry_date, datePrecision: r.date_precision, when: describeEntryDate(r.date_precision, r.entry_date),
      moods: JSON.parse(r.moods) as string[],
      favourite: Boolean(r.favourite),
      shared: r.share_excerpt != null,
      links: mine,
      cover: myAtts[0]?.url ?? mine.find((c) => c.imageUrl && !c.withheld)?.imageUrl ?? null,
      attachments: myAtts.length,
      createdAt: r.created_at, updatedAt: r.updated_at,
    };
  });
}

export function getJournalEntry(id: number, db: DB = getDb(), opts: { reveal?: boolean } = {}): JournalEntryView | null {
  const r = db.prepare(`SELECT * FROM journal_entry WHERE id = ? AND deleted_at IS NULL`).get(id) as Row | undefined;
  if (!r) return null;
  const s = summaries([r], db, opts)[0];
  return {
    ...s,
    body: r.body,
    blocks: parseJournal(r.body),
    attachmentsList: attachmentsOf(db, id),
    shareExcerpt: r.share_excerpt,
    shareApprovedAt: r.share_approved_at,
    promptKey: r.prompt_key,
    revisions: db.prepare(`SELECT COUNT(*) FROM journal_revision WHERE entry_id = ?`).pluck().get(id) as number,
  };
}

export interface JournalQuery {
  q?: string;
  mood?: string;
  favourite?: boolean;
  shared?: boolean;
  year?: string;
  precision?: JournalDatePrecision;
  subject?: { subject: JournalLinkSubject; id: number };
  /** Entries linked to this title directly, or through its review, moments or characters. */
  mediaId?: number;
  sort?: "date" | "recent";
  limit?: number;
  offset?: number;
}

export function listJournalEntries(q: JournalQuery = {}, db: DB = getDb()): { items: JournalSummary[]; total: number; moods: string[]; years: string[] } {
  const where: string[] = ["deleted_at IS NULL"];
  const args: unknown[] = [];
  if (q.q?.trim()) {
    const like = `%${q.q.trim().replace(/[\\%_]/g, (c) => "\\" + c)}%`;
    where.push(`(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM json_each(moods) WHERE value LIKE ? ESCAPE '\\'))`);
    args.push(like, like, like);
  }
  if (q.mood) (where.push(`EXISTS (SELECT 1 FROM json_each(moods) WHERE value = ?)`), args.push(q.mood.toLowerCase()));
  if (q.favourite) where.push(`favourite = 1`);
  if (q.shared) where.push(`share_excerpt IS NOT NULL`);
  if (q.year && /^\d{4}$/.test(q.year)) (where.push(`substr(entry_date, 1, 4) = ?`), args.push(q.year));
  if (q.precision) (where.push(`date_precision = ?`), args.push(q.precision));
  if (q.subject) (where.push(`EXISTS (SELECT 1 FROM journal_link l WHERE l.entry_id = journal_entry.id AND l.subject = ? AND l.subject_id = ?)`), args.push(q.subject.subject, q.subject.id));
  if (q.mediaId) {
    where.push(`EXISTS (SELECT 1 FROM journal_link l WHERE l.entry_id = journal_entry.id AND (
      (l.subject IN ('media','review') AND l.subject_id = ?)
      OR (l.subject = 'moment' AND l.subject_id IN (SELECT id FROM moment WHERE media_id = ?))))`);
    args.push(q.mediaId, q.mediaId);
  }
  const W = `WHERE ${where.join(" AND ")}`;
  const total = db.prepare(`SELECT COUNT(*) FROM journal_entry ${W}`).pluck().get(...args) as number;
  const limit = Math.min(Math.max(q.limit ?? 30, 1), 200);
  const offset = Math.max(q.offset ?? 0, 0);
  // Chronological: newest entry date first; undated entries after dated ones, by when written.
  const order = q.sort === "recent" ? `updated_at DESC, id DESC` : `entry_date IS NULL, entry_date DESC, created_at DESC, id DESC`;
  const rows = db.prepare(`SELECT * FROM journal_entry ${W} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset) as Row[];
  const moods = db.prepare(`SELECT DISTINCT value FROM journal_entry, json_each(journal_entry.moods) WHERE deleted_at IS NULL ORDER BY value`).pluck().all() as string[];
  const years = db.prepare(`SELECT DISTINCT substr(entry_date, 1, 4) FROM journal_entry WHERE deleted_at IS NULL AND entry_date IS NOT NULL ORDER BY 1 DESC`).pluck().all() as string[];
  return { items: summaries(rows, db), total, moods, years };
}

// ---- export ---------------------------------------------------------------------------------------

export interface JournalExport {
  format: "entertainment-os.journal";
  version: 1;
  exportedAt: string;
  entries: {
    uid: string; title: string; body: string; entryDate: string | null; datePrecision: JournalDatePrecision; moods: string[]; favourite: boolean;
    links: { subject: JournalLinkSubject; id: number; title: string | null }[];
    attachments: { url: string; caption: string }[];
    sharedExcerpt: string | null; createdAt: string; updatedAt: string; revisions: number;
  }[];
}

/** Every entry, exactly as written (the source text, not a rendering), plus links and attachments. */
export function exportJournal(db: DB = getDb()): JournalExport {
  const rows = db.prepare(`SELECT * FROM journal_entry WHERE deleted_at IS NULL ORDER BY entry_date IS NULL, entry_date, created_at, id`).all() as Row[];
  const links = db.prepare(`SELECT entry_id, subject, subject_id FROM journal_link`).all() as { entry_id: number; subject: JournalLinkSubject; subject_id: number }[];
  // Titles are resolved without the shield: this is your own export, for you.
  const cards = resolveJournalLinks(links.map((l) => ({ subject: l.subject, id: l.subject_id })), db, { reveal: true });
  const atts = db.prepare(`SELECT entry_id, url, caption FROM journal_attachment ORDER BY id`).all() as { entry_id: number; url: string; caption: string }[];
  const revs = new Map((db.prepare(`SELECT entry_id, COUNT(*) n FROM journal_revision GROUP BY entry_id`).all() as { entry_id: number; n: number }[]).map((r) => [r.entry_id, r.n]));
  return {
    format: "entertainment-os.journal",
    version: 1,
    exportedAt: nowIso(),
    entries: rows.map((r) => ({
      uid: r.uid, title: r.title, body: r.body, entryDate: r.entry_date, datePrecision: r.date_precision, moods: JSON.parse(r.moods) as string[], favourite: Boolean(r.favourite),
      links: links.filter((l) => l.entry_id === r.id).map((l) => ({ subject: l.subject, id: l.subject_id, title: cards.get(`${l.subject}:${l.subject_id}`)?.title ?? null })),
      attachments: atts.filter((a) => a.entry_id === r.id).map((a) => ({ url: a.url, caption: a.caption })),
      sharedExcerpt: r.share_excerpt, createdAt: r.created_at, updatedAt: r.updated_at, revisions: revs.get(r.id) ?? 0,
    })),
  };
}

export function exportJournalMarkdown(db: DB = getDb()): string {
  const x = exportJournal(db);
  const parts = [`# Entertainment Journal\n\nExported ${x.exportedAt.slice(0, 10)} · ${x.entries.length} ${x.entries.length === 1 ? "entry" : "entries"}\n`];
  for (const e of x.entries) {
    const meta = [describeEntryDate(e.datePrecision, e.entryDate), e.moods.length ? `Mood: ${e.moods.join(", ")}` : "", e.favourite ? "★ Favourite" : ""].filter(Boolean).join(" · ");
    const links = e.links.filter((l) => l.title).map((l) => `- ${l.subject}: ${l.title}`).join("\n");
    const atts = e.attachments.map((a) => `- ${a.caption || "Image"} (${a.url})`).join("\n");
    parts.push(`\n---\n\n## ${e.title || "Untitled entry"}\n\n_${meta}_\n\n${e.body.trim()}\n${links ? `\n**Linked**\n\n${links}\n` : ""}${atts ? `\n**Images**\n\n${atts}\n` : ""}`);
  }
  return parts.join("");
}

export { JOURNAL_LINK_SUBJECTS };
