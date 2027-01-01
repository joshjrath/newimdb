import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { addCharacter } from "@/lib/repo/eco/ratings";
import { runAction } from "@/lib/eco/actions";
import { createMoment } from "@/lib/s4/memory/moments";
import { createMemory } from "@/lib/s4/memory/memories";
import { createWikiNote } from "@/lib/s4/memory/wiki";
import { listRecentlyDeleted, restoreRecentlyDeleted } from "@/lib/repo/eco/recovery";
import {
  addJournalAttachment, approveJournalExcerpt, approvedJournalExcerpts, createJournalEntry, deleteJournalEntry, describeEntryDate, exportJournal, exportJournalMarkdown,
  getJournalEntry, getJournalRevision, listJournalEntries, listJournalRevisions, normalizeEntryDate, restoreJournalRevision, setJournalFavourite, updateJournalEntry, withdrawJournalExcerpt,
} from "@/lib/s5/journal/entries";
import { dismissJournalPrompt, journalPrompts } from "@/lib/s5/journal/prompts";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
const count = (t: string, where = "1") => db.prepare(`SELECT COUNT(*) FROM ${t} WHERE ${where}`).pluck().get() as number;
function show(title: string, n = 3, type: "anime" | "tv" = "anime") {
  return createMedia({
    type,
    metadata: { title },
    segments: [{ kind: "season" as const, label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: `Ep ${i + 1}`, airDate: null, overview: null, providerRef: null })) }],
  });
}

describe("Journal entries", () => {
  it("creates with links to titles, characters, moments, memories, wiki, reviews, awards and rankings — linking, not copying", () => {
    const m = show("Fictional Voyage");
    const c = addCharacter({ name: "Captain Lyra", mediaId: m.id });
    const mo = createMoment({ mediaId: m.id, title: "The harbour farewell", spoiler: "none" });
    const me = createMemory({ title: "Watching with friends" });
    const wk = createWikiNote({ title: "Harbour theory" });
    db.prepare(`INSERT INTO review (media_id, body, status, created_at, updated_at) VALUES (?, 'A fine review', 'completed', 'x', 'x') ON CONFLICT(media_id) DO UPDATE SET body = excluded.body`).run(m.id);
    db.prepare(`INSERT INTO award_ceremony (uid, name, year, status, created_at, updated_at) VALUES ('aw1', 'My 2026 Awards', 2026, 'draft', 'x', 'x')`).run();
    db.prepare(`INSERT INTO ranking_board (name, source, mode, created_at, updated_at, subject) VALUES ('Top anime', 'anything', 'top', 'x', 'x', 'media')`).run();
    const e = createJournalEntry({
      title: "Finishing the voyage", body: "It ended *beautifully*.", datePrecision: "day", entryDate: "2026-05-20", moods: ["Moved", "moved", " nostalgic "],
      links: [{ subject: "media", id: m.id }, { subject: "character", id: c.id }, { subject: "moment", id: mo.id }, { subject: "memory", id: me.id }, { subject: "wiki", id: wk.id }, { subject: "review", id: m.id }, { subject: "award", id: 1 }, { subject: "ranking", id: 1 }],
    });
    expect(e.moods).toEqual(["moved", "nostalgic"]);
    expect(e.when).toBe("20 May 2026");
    expect(e.links.map((l) => l.subject).sort()).toEqual(["award", "character", "media", "memory", "moment", "ranking", "review", "wiki"]);
    expect(e.links.find((l) => l.subject === "moment")!.title).toBe("The harbour farewell");
    // Linked, never duplicated: the moment/memory/wiki tables are untouched.
    expect(count("moment")).toBe(1);
    expect(count("memory")).toBe(1);
    expect(count("wiki_note")).toBe(1);
    expect(() => createJournalEntry({ title: "x", links: [{ subject: "character", id: 9999 }] })).toThrow(/doesn't exist/);
    expect(() => createJournalEntry({ title: "  ", body: "  " })).toThrow(/Write something/);
    // History (Time Machine) records the write.
    expect(db.prepare(`SELECT kind, subject, subject_id, media_id FROM history_event`).get()).toEqual({ kind: "journal_written", subject: "journal", subject_id: e.id, media_id: m.id });
  });

  it("date precision: stores exactly what was given, never invents or completes a date", () => {
    expect(normalizeEntryDate("day", "2026-02-28")).toBe("2026-02-28");
    expect(() => normalizeEntryDate("day", "2026-02-30")).toThrow();
    expect(() => normalizeEntryDate("day", "2026-02")).toThrow();
    expect(normalizeEntryDate("month", "2019-07")).toBe("2019-07");
    expect(() => normalizeEntryDate("month", "2019")).toThrow();
    expect(normalizeEntryDate("year", "2012")).toBe("2012");
    expect(normalizeEntryDate("approximate", "2012")).toBe("2012");
    expect(normalizeEntryDate("approximate", "2012-06")).toBe("2012-06");
    expect(normalizeEntryDate("unknown", null)).toBeNull();
    expect(() => normalizeEntryDate("unknown", "2012")).toThrow();
    expect(describeEntryDate("year", "2012")).toBe("2012");
    expect(describeEntryDate("month", "2019-07")).toBe("July 2019");
    expect(describeEntryDate("approximate", "2012-06")).toBe("Around June 2012");
    expect(describeEntryDate("unknown", null)).toBe("Date unknown");
    // No date and no precision → unknown, not today.
    const e = createJournalEntry({ title: "Undated thought" });
    expect(e).toMatchObject({ datePrecision: "unknown", entryDate: null, when: "Date unknown" });
    const y = createJournalEntry({ title: "A year", datePrecision: "year", entryDate: "2015" });
    expect(db.prepare(`SELECT entry_date, date_precision FROM journal_entry WHERE id = ?`).get(y.id)).toEqual({ entry_date: "2015", date_precision: "year" });
  });

  it("revisions on each text change, strictly increasing stamps, and stale-edit protection", () => {
    const e = createJournalEntry({ title: "Draft", body: "v1" });
    const a = updateJournalEntry({ id: e.id, body: "v2", expectUpdatedAt: e.updatedAt });
    const b = updateJournalEntry({ id: e.id, body: "v3", expectUpdatedAt: a.updatedAt });
    const c = updateJournalEntry({ id: e.id, moods: ["calm"], expectUpdatedAt: b.updatedAt }); // not a text change
    expect(a.updatedAt > e.updatedAt && b.updatedAt > a.updatedAt && c.updatedAt > b.updatedAt).toBe(true);
    const revs = listJournalRevisions(e.id);
    expect(revs.length).toBe(2);
    expect(getJournalRevision(revs[1].id)!.body).toBe("v1");
    expect(getJournalRevision(revs[0].id)!.body).toBe("v2");
    // A save based on an older version is refused, nothing changes.
    expect(() => updateJournalEntry({ id: e.id, body: "stale", expectUpdatedAt: a.updatedAt })).toThrow(/changed elsewhere/);
    expect(getJournalEntry(e.id)!.body).toBe("v3");
    // Restoring keeps the current text as a revision too.
    const r = restoreJournalRevision(revs[1].id, c.updatedAt);
    expect(r.body).toBe("v1");
    expect(listJournalRevisions(e.id).length).toBe(3);
    expect(getJournalRevision(listJournalRevisions(e.id)[0].id)!.body).toBe("v3");
  });

  it("search and filters: text, mood, favourite, year, precision, linked subject, title (via moments)", () => {
    const m = show("Filter Show");
    const mo = createMoment({ mediaId: m.id, title: "Big scene", spoiler: "none" });
    const a = createJournalEntry({ title: "Rainy evening", body: "Cosy rewatch", datePrecision: "day", entryDate: "2024-03-02", moods: ["cosy"] });
    const b = createJournalEntry({ title: "Summer", body: "100% thrilled_about it", datePrecision: "month", entryDate: "2025-07", moods: ["thrilled"], links: [{ subject: "moment", id: mo.id }] });
    const c = createJournalEntry({ title: "Old memory", datePrecision: "approximate", entryDate: "2010" });
    setJournalFavourite(b.id, true);
    expect(listJournalEntries({ q: "rewatch" }).items.map((x) => x.id)).toEqual([a.id]);
    expect(listJournalEntries({ q: "100%" }).items.map((x) => x.id)).toEqual([b.id]);
    expect(listJournalEntries({ q: "_" }).items.map((x) => x.id)).toEqual([b.id]);
    expect(listJournalEntries({ mood: "cosy" }).items.map((x) => x.id)).toEqual([a.id]);
    expect(listJournalEntries({ favourite: true }).items.map((x) => x.id)).toEqual([b.id]);
    expect(listJournalEntries({ year: "2010" }).items.map((x) => x.id)).toEqual([c.id]);
    expect(listJournalEntries({ precision: "approximate" }).items.map((x) => x.id)).toEqual([c.id]);
    expect(listJournalEntries({ subject: { subject: "moment", id: mo.id } }).items.map((x) => x.id)).toEqual([b.id]);
    expect(listJournalEntries({ mediaId: m.id }).items.map((x) => x.id)).toEqual([b.id]);
    // Chronological by entry date, newest first.
    const all = listJournalEntries();
    expect(all.items.map((x) => x.id)).toEqual([b.id, a.id, c.id]);
    expect(all.years).toEqual(["2025", "2024", "2010"]);
    expect(all.moods).toEqual(["cosy", "thrilled"]);
  });

  it("attachments accept only the app's own uploads", () => {
    const e = createJournalEntry({ title: "With a photo" });
    const url = "/api/uploads/123e4567-e89b-12d3-a456-426614174000.jpg";
    expect(addJournalAttachment(e.id, url, "Ticket stub")).toHaveLength(1);
    for (const bad of ["https://evil.example/x.jpg", "javascript:alert(1)", "/api/uploads/../../etc/passwd", "/api/uploads/x.svg", "data:image/png;base64,AAAA"]) expect(() => addJournalAttachment(e.id, bad)).toThrow(/uploaded here/);
  });

  it("export contains every entry exactly as written (JSON and Markdown)", () => {
    const m = show("Export Show");
    createJournalEntry({ title: "One", body: "**raw** text", datePrecision: "year", entryDate: "2001", links: [{ subject: "media", id: m.id }] });
    createJournalEntry({ title: "Two", body: "second" });
    const x = exportJournal();
    expect(x.format).toBe("entertainment-os.journal");
    expect(x.entries.map((e) => e.title)).toEqual(["One", "Two"]);
    expect(x.entries[0]).toMatchObject({ body: "**raw** text", entryDate: "2001", datePrecision: "year", links: [{ subject: "media", id: m.id, title: "Export Show" }] });
    const md = exportJournalMarkdown();
    expect(md).toContain("## One");
    expect(md).toContain("**raw** text");
    expect(md).toContain("- media: Export Show");
    expect((runAction("journal.export", { format: "markdown" }) as { markdown: string }).markdown).toContain("## Two");
  });

  it("recoverable delete: appears in Recently Deleted and restores exactly (links, revisions, attachments)", () => {
    const m = show("Delete Show");
    const e = createJournalEntry({ title: "Keep me", body: "v1", links: [{ subject: "media", id: m.id }] });
    const e2 = updateJournalEntry({ id: e.id, body: "v2" });
    addJournalAttachment(e.id, "/api/uploads/123e4567-e89b-12d3-a456-426614174000.png");
    const before = db.prepare(`SELECT * FROM journal_entry WHERE id = ?`).get(e.id);
    const del = deleteJournalEntry(e.id);
    expect(getJournalEntry(e.id)).toBeNull();
    expect(count("journal_link")).toBe(0);
    const bin = listRecentlyDeleted();
    const item = bin.items.find((i) => i.token === del.undoToken)!;
    expect(item.entity).toBe("journal_entry");
    expect(item.contents.map((c) => c.table).sort()).toEqual(["journal_attachment", "journal_entry", "journal_link", "journal_revision"]);
    restoreRecentlyDeleted(del.undoToken!);
    expect(db.prepare(`SELECT * FROM journal_entry WHERE id = ?`).get(e.id)).toEqual(before);
    const back = getJournalEntry(e.id)!;
    expect(back.body).toBe(e2.body);
    expect(back.links.map((l) => l.id)).toEqual([m.id]);
    expect(back.attachmentsList).toHaveLength(1);
    expect(back.revisions).toBe(1);
  });
});

describe("Ash HQ excerpt sharing", () => {
  it("private by default; approving needs confirmation and an excerpt from the entry; writes a bridge change", () => {
    const e = createJournalEntry({ title: "Night", body: "The final scene left me speechless. Also my private thoughts about a friend." });
    expect(e.shared).toBe(false);
    expect(approvedJournalExcerpts()).toEqual([]);
    expect(() => approveJournalExcerpt(e.id, "The final scene left me speechless.", false)).toThrow(/Confirm/);
    expect(() => approveJournalExcerpt(e.id, "words I never wrote", true)).toThrow(/from this entry/);
    expect(() => approveJournalExcerpt(e.id, "x".repeat(501), true)).toThrow(/at most/);
    expect(count("bridge_change")).toBe(0);
    const s = approveJournalExcerpt(e.id, "The final  scene left me\nspeechless.", true);
    expect(s.shareExcerpt).toBe("The final scene left me speechless.");
    expect(s.shareApprovedAt).toBeTruthy();
    expect(db.prepare(`SELECT resource, resource_id, op FROM bridge_change`).all()).toEqual([{ resource: "journal_excerpt", resource_id: String(e.id), op: "upsert" }]);
    const feed = approvedJournalExcerpts();
    expect(feed).toHaveLength(1);
    expect(JSON.stringify(feed)).not.toContain("private thoughts");
    // Withdrawal clears and tells connected apps to delete.
    const w = withdrawJournalExcerpt(e.id);
    expect(w.shareExcerpt).toBeNull();
    expect(w.shareApprovedAt).toBeNull();
    expect(db.prepare(`SELECT op FROM bridge_change ORDER BY seq`).pluck().all()).toEqual(["upsert", "delete"]);
    expect(approvedJournalExcerpts()).toEqual([]);
  });

  it("deleting a shared entry withdraws the excerpt from connected apps", () => {
    const e = createJournalEntry({ title: "Shared", body: "Short shared line." });
    approveJournalExcerpt(e.id, "Short shared line.", true);
    deleteJournalEntry(e.id);
    expect(db.prepare(`SELECT op FROM bridge_change ORDER BY seq`).pluck().all()).toEqual(["upsert", "delete"]);
  });

  it("actions validate input strictly", () => {
    expect(() => runAction("journal.create", { title: "x", body: "y", extra: 1 })).toThrow();
    expect(() => runAction("journal.create", { links: [{ subject: "person", id: 1 }] })).toThrow();
    const e = runAction("journal.create", { title: "Via action", datePrecision: "month", entryDate: "2020-01" }) as { id: number };
    expect(getJournalEntry(e.id)!.when).toBe("January 2020");
  });
});

describe("Journal prompts from real activity", () => {
  it("suggests from a recently completed series, once, and dismissal is permanent", () => {
    const m = show("Finished Series", 2, "tv");
    const today = new Date().toISOString().slice(0, 10);
    db.prepare(`INSERT INTO review (media_id, status, watched_on, created_at, updated_at) VALUES (?, 'completed', ?, 'x', 'x') ON CONFLICT(media_id) DO UPDATE SET status = 'completed', watched_on = excluded.watched_on`).run(m.id, today);
    const p = journalPrompts();
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ kind: "finished", mediaId: m.id });
    expect(p[0].text).toContain("Finished Series");
    dismissJournalPrompt(p[0].key);
    expect(journalPrompts()).toEqual([]);
    expect(() => dismissJournalPrompt("anything")).toThrow();
  });

  it("disappears after you write about the title, and never invents activity", () => {
    expect(journalPrompts()).toEqual([]); // empty library → no prompts
    const m = show("Another Series", 2, "tv");
    const today = new Date().toISOString().slice(0, 10);
    db.prepare(`INSERT INTO review (media_id, status, watched_on, created_at, updated_at) VALUES (?, 'completed', ?, 'x', 'x') ON CONFLICT(media_id) DO UPDATE SET status = 'completed', watched_on = excluded.watched_on`).run(m.id, today);
    expect(journalPrompts()).toHaveLength(1);
    createJournalEntry({ title: "Thoughts", links: [{ subject: "media", id: m.id }] });
    expect(journalPrompts()).toEqual([]);
  });

  it("rewatch years later", () => {
    const m = show("Old Favourite", 2, "tv");
    const today = new Date().toISOString().slice(0, 10);
    db.prepare(`INSERT INTO review (media_id, status, watched_on, created_at, updated_at) VALUES (?, 'completed', '2015-04-01', 'x', 'x') ON CONFLICT(media_id) DO UPDATE SET watched_on = excluded.watched_on, status = 'completed'`).run(m.id);
    db.prepare(`INSERT INTO watch_log (media_id, watched_on, created_at) VALUES (?, ?, 'x')`).run(m.id, today);
    const p = journalPrompts().find((x) => x.kind === "rewatch")!;
    expect(p.text).toMatch(/after \d+ years/);
  });
});
