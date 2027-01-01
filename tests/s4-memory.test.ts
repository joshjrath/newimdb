import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { addCharacter } from "@/lib/repo/eco/ratings";
import { runAction } from "@/lib/eco/actions";
import { createMoment, deleteMoment, getMoment, listMoments, updateMoment, addToMomentList, createMomentList, listMomentLists, momentTargets } from "@/lib/s4/memory/moments";
import { approvedMemoriesForBridge, createMemory, describeWhen, generatedYearSummary, listMemories, memoryArchive, setMemoryShare, updateMemory } from "@/lib/s4/memory/memories";
import { createWikiNote, getWikiBySlug, getWikiNote, listRevisions, listWikiNotes, parseBody, restoreRevision, setWikiHistory, updateWikiNote } from "@/lib/s4/memory/wiki";
import { applyReview, dismissReview, reviewQueue } from "@/lib/s4/memory/review";
import { ensureSearchIndex, ftsQuery, rebuildSearchIndex, search } from "@/lib/s4/search";

let db: DB;
const NOW = "2026-06-01T10:00:00.000Z";
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
function show(title: string, n: number) {
  const m = createMedia({
    type: "anime",
    metadata: { title },
    segments: [{ kind: "season" as const, label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: `Episode title ${i + 1}`, airDate: null, overview: i === n - 1 ? "The secret traitor is finally revealed" : null, providerRef: null })) }],
  });
  const eps = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
  return { id: m.id, eps };
}
const mark = (id: number) => db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(id, NOW, NOW);
const count = (t: string) => db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get() as number;

describe("Moments", () => {
  it("logs in one step (title + name) and keeps every field exactly", () => {
    const s = show("Fictional Blade", 4);
    const m = createMoment({ mediaId: s.id, title: "Rooftop duel" });
    expect(m).toMatchObject({ title: "Rooftop duel", kind: "moment", spoiler: "auto", rating: null });
    const full = createMoment({ mediaId: s.id, title: "The promise", kind: "emotional", episodeId: s.eps[0], positionLabel: "12:30", timestampSec: 750, quote: "I'll come back.", rating: 4.5, favorite: true, tags: ["Tears", "tears", " promise "], linkUrl: "https://example.com/my-note", spoiler: "none" });
    const g = getMoment(full.id, db, { shield: false })!;
    expect(g).toMatchObject({ rating: 4.5, favorite: true, quote: "I'll come back.", timestampSec: 750, tags: ["tears", "promise"], linkUrl: "https://example.com/my-note" });
    expect(() => createMoment({ mediaId: s.id, title: "x", linkUrl: "javascript:alert(1)" })).toThrow(/http/);
    expect(() => createMoment({ mediaId: s.id, title: "x", rating: 4.3 })).toThrow();
  });
  it("refuses an episode from another title", () => {
    const a = show("A", 2), b = show("B", 2);
    expect(() => createMoment({ mediaId: a.id, title: "x", episodeId: b.eps[0] })).toThrow(/belong/);
  });
  it("withholds moments beyond your progress on the server — no text, characters or position", () => {
    const s = show("Fictional Blade", 4);
    const c = addCharacter({ name: "Hidden Twin" }) as { id: number };
    mark(s.eps[0]);
    createMoment({ mediaId: s.id, title: "Early scene", episodeId: s.eps[0] });
    const late = createMoment({ mediaId: s.id, title: "Twin revealed", description: "secret!", episodeId: s.eps[3], characterIds: [c.id] });
    createMoment({ mediaId: s.id, title: "No position" });
    const r = listMoments({ mediaId: s.id });
    expect(r.items.map((m) => m.title)).toEqual(["Early scene"]);
    expect(r.withheld).toBe(2);
    const w = listMoments({ mediaId: s.id, includeWithheld: true }).items.find((m) => m.id === late.id)!;
    expect(w).toMatchObject({ withheld: true, title: "Hidden moment", description: null, characters: [], position: null, episodeId: null });
    expect(JSON.stringify(w)).not.toContain("secret");
    expect(JSON.stringify(w)).not.toContain("Twin");
    // Author says "not a spoiler" → shown; finished title → shown.
    updateMoment({ id: late.id, spoiler: "none" });
    expect(listMoments({ mediaId: s.id }).items.some((m) => m.id === late.id)).toBe(true);
    db.prepare(`INSERT INTO review (media_id, status, created_at, updated_at) VALUES (?, 'completed', ?, ?) ON CONFLICT(media_id) DO UPDATE SET status = 'completed'`).run(s.id, NOW, NOW);
    // Completed, but your episode ticks stop at 1 of 4: not trusted, the unplaced moment stays hidden.
    expect(listMoments({ mediaId: s.id }).total).toBe(2);
    s.eps.slice(1).forEach((e) => mark(e));
    expect(listMoments({ mediaId: s.id }).total).toBe(3);
  });
  it("edits refuse a stale version; delete is exact and undoable", () => {
    const s = show("A", 2);
    const m = createMoment({ mediaId: s.id, title: "One", tags: ["a"] });
    const l = createMomentList("Best fights");
    addToMomentList(l.id, m.id);
    expect(() => updateMoment({ id: m.id, title: "Two", expectUpdatedAt: "2000-01-01T00:00:00.000Z" })).toThrow(/changed elsewhere/);
    const before = db.prepare(`SELECT * FROM moment WHERE id = ?`).get(m.id);
    const u = deleteMoment(m.id);
    expect(count("moment")).toBe(0);
    expect(count("moment_list_item")).toBe(0);
    runAction("undo", { token: u.undoToken });
    expect(db.prepare(`SELECT * FROM moment WHERE id = ?`).get(m.id)).toEqual(before);
    expect(listMomentLists()[0].count).toBe(1);
  });
  it("workflow: rank a character, then log the moment it shines in", () => {
    const s = show("Fictional Blade", 3);
    [0, 1, 2].forEach((i) => mark(s.eps[i]));
    const c = addCharacter({ name: "Kaito", mediaId: s.id, role: "protagonist", firstSort: 1 }) as { id: number };
    const other = addCharacter({ name: "Rival", mediaId: s.id, role: "antagonist", firstSort: 1 }) as { id: number };
    runAction("arena.match", { subject: "character", scope: "all", left: c.id, right: other.id, result: "left" });
    const targets = momentTargets(s.id);
    expect(targets.characters.map((x) => x.name)).toContain("Kaito");
    const m = runAction("moment.create", { mediaId: s.id, title: "Kaito's final stand", kind: "fight", episodeId: s.eps[2], characterIds: [c.id], rating: 5 }) as { id: number };
    const v = listMoments({ characterId: c.id }).items;
    expect(v.map((x) => x.id)).toEqual([m.id]);
    expect(v[0].characters).toEqual([{ id: c.id, name: "Kaito" }]);
    expect(count("arena_match")).toBe(1);
  });
});

describe("Memory Vault", () => {
  it("never invents dates: undated, year, month, approximate and range kept exactly", () => {
    const u = createMemory({ title: "Watching cartoons at grandma's" });
    expect(u).toMatchObject({ datePrecision: "none", onDay: null, when: "Undated", year: null });
    const y = createMemory({ title: "First convention", kind: "convention", datePrecision: "year", onDay: "2014" });
    expect(y.when).toBe("2014");
    expect(createMemory({ title: "m", datePrecision: "month", onDay: "2019-07" }).when).toBe("July 2019");
    expect(createMemory({ title: "a", datePrecision: "approximate", onDay: "2010-03-05" }).when).toBe("Around 5 March 2010");
    expect(describeWhen("range", "2022-08-01", "2022-08-10")).toBe("1 August 2022 – 10 August 2022");
    expect(() => createMemory({ title: "bad", datePrecision: "none", onDay: "2020-01-01" })).toThrow();
    expect(() => createMemory({ title: "bad", datePrecision: "year", onDay: "2020-01-01" })).toThrow();
    expect(() => createMemory({ title: "bad", datePrecision: "range", onDay: "2022-08-10", toDay: "2022-08-01" })).toThrow();
    // Undated memories are preserved and listed honestly (after dated ones).
    const all = listMemories().items;
    expect(all[all.length - 1].id).toBe(u.id);
    expect(memoryArchive()).toMatchObject({ undated: 1, total: 4 });
    expect(listMemories({ year: "undated" }).items.map((m) => m.id)).toEqual([u.id]);
    // A later edit of another field leaves the date untouched.
    updateMemory({ id: y.id, body: "We cosplayed." });
    expect(db.prepare(`SELECT date_precision, on_day, to_day FROM memory WHERE id = ?`).get(y.id)).toEqual({ date_precision: "year", on_day: "2014", to_day: null });
  });
  it("links titles, people and moments; summary is labelled as generated", () => {
    const s = show("A", 2);
    db.prepare(`INSERT INTO person (name, created_at) VALUES ('Sam', ?)`).run(NOW);
    const mo = createMoment({ mediaId: s.id, title: "Scene", spoiler: "none" });
    const m = createMemory({ title: "Cinema night", kind: "cinema", datePrecision: "day", onDay: "2025-02-14", links: [{ subject: "media", id: s.id }, { subject: "person", id: 1 }, { subject: "moment", id: mo.id }] });
    expect(m.links.map((l) => l.title).sort()).toEqual(["A", "Sam", "Scene"]);
    expect(() => createMemory({ title: "x", links: [{ subject: "media", id: 999 }] })).toThrow();
    const sum = generatedYearSummary(2025);
    expect(sum.label).toBe("Summary generated from your records");
    expect(sum.lines.join(" ")).toMatch(/1 memory dated in 2025/);
    expect(listMemories({ subject: { subject: "media", id: s.id } }).total).toBe(1);
  });
  it("only approved memories are exposed for Ash HQ, with minimal fields and no people", () => {
    const s = show("Shared Show", 1);
    db.prepare(`INSERT INTO person (name, created_at) VALUES ('Private Person', ?)`).run(NOW);
    const a = createMemory({ title: "Marathon weekend", body: "Great fun", place: "Home address 12", links: [{ subject: "media", id: s.id }, { subject: "person", id: 1 }] });
    createMemory({ title: "Private memory", body: "not for sharing" });
    expect(approvedMemoriesForBridge()).toEqual([]);
    expect(() => setMemoryShare(a.id, true, false)).toThrow(/Confirm/);
    setMemoryShare(a.id, true, true);
    const out = approvedMemoriesForBridge();
    expect(out).toHaveLength(1);
    expect(Object.keys(out[0]).sort()).toEqual(["body", "datePrecision", "externalId", "kind", "onDay", "titles", "toDay", "title", "updatedAt"].sort());
    expect(out[0].titles).toEqual(["Shared Show"]);
    const json = JSON.stringify(out);
    expect(json).not.toContain("Private Person");
    expect(json).not.toContain("Home address");
    expect(json).not.toContain("not for sharing");
    setMemoryShare(a.id, false, false);
    expect(approvedMemoriesForBridge()).toEqual([]);
  });
});

describe("Personal Wiki", () => {
  it("renders safe markup (no HTML), keeps links and backlinks", () => {
    const s = show("Fictional Blade", 2);
    const c = addCharacter({ name: "Kaito" }) as { id: number };
    const uid = db.prepare(`SELECT uid FROM media WHERE id = ?`).pluck().get(s.id) as string;
    const base = createWikiNote({ title: "Blade lore", body: "# Powers\nThe **soul blade** system.", kind: "lore", verification: "external" });
    const n = createWikiNote({ title: "My theory", kind: "theory", verification: "theory", body: `About [[character:${c.id}|Kaito]] in [[media:${uid}]] — see [[wiki:${base.slug}]].\n- one\n- two\n<script>alert(1)</script> [x](javascript:alert(1))` });
    expect(n.links.map((l) => l.title).sort()).toEqual(["Blade lore", "Fictional Blade", "Kaito"]);
    const blocks = parseBody(n.body!);
    expect(JSON.stringify(blocks)).not.toMatch(/"t":"url"/); // javascript: is not a link
    expect(blocks.some((b) => b.t === "ul")).toBe(true);
    expect(getWikiBySlug(base.slug)!.backlinks.map((b) => b.title)).toEqual(["My theory"]);
    expect(listWikiNotes({ subject: { subject: "character", id: c.id } }).items.map((x) => x.title)).toEqual(["My theory"]);
    expect(listWikiNotes({ verification: "theory" }).total).toBe(1);
  });
  it("keeps history on save, restores without losing the current text, refuses stale edits", () => {
    const n = createWikiNote({ title: "Timeline", body: "v1" });
    const v2 = updateWikiNote({ id: n.id, body: "v2", expectUpdatedAt: n.updatedAt });
    expect(() => updateWikiNote({ id: n.id, body: "v2b", expectUpdatedAt: n.updatedAt })).toThrow(/changed elsewhere/);
    updateWikiNote({ id: n.id, body: "v3", expectUpdatedAt: v2.updatedAt });
    const revs = listRevisions(n.id);
    expect(revs).toHaveLength(2);
    const v1rev = db.prepare(`SELECT id FROM wiki_revision WHERE body = 'v1'`).pluck().get() as number;
    const r = restoreRevision(v1rev, undefined);
    expect(r.body).toBe("v1");
    expect((db.prepare(`SELECT body FROM wiki_revision WHERE note_id = ? ORDER BY id`).pluck().all(n.id) as string[])).toEqual(["v1", "v2", "v3"]);
    setWikiHistory(false);
    updateWikiNote({ id: n.id, body: "v4" });
    expect(listRevisions(n.id)).toHaveLength(3);
  });
  it("withholds notes tied to a later point of the story", () => {
    const s = show("Fictional Blade", 4);
    mark(s.eps[0]);
    const early = createWikiNote({ title: "Episode 1 notes", body: "fine", revealMediaId: s.id, revealEpisodeId: s.eps[0] });
    const late = createWikiNote({ title: "Traitor theory", body: "It's the mentor", revealMediaId: s.id, revealEpisodeId: s.eps[3] });
    createWikiNote({ title: "General", body: "no spoiler point" });
    const list = listWikiNotes();
    expect(list.items.map((x) => x.title).sort()).toEqual(["Episode 1 notes", "General"]);
    expect(list.withheld).toBe(1);
    const v = getWikiNote(late.id)!;
    expect(v).toMatchObject({ withheld: true, title: "Hidden note", body: null, blocks: [] });
    expect(JSON.stringify(v)).not.toContain("mentor");
    // A link to it from a visible note is rendered as "hidden note" with no destination.
    const linker = createWikiNote({ title: "Index", body: `[[wiki:${late.slug}|Traitor theory]] and [[wiki:${early.slug}]]` });
    const out = JSON.stringify(getWikiNote(linker.id)!.blocks);
    expect(out).toContain("hidden note");
    expect(out).not.toContain("Traitor theory");
  });
});

describe("Global Search", () => {
  it("indexes every kind, rebuild is idempotent, and stale kinds rebuild lazily", () => {
    const s = show("Fictional Blade", 3);
    addCharacter({ name: "Kaito Blademaster" });
    createMoment({ mediaId: s.id, title: "Blade clash", spoiler: "none" });
    createMemory({ title: "Blade marathon" });
    createWikiNote({ title: "Blade lore" });
    const a = rebuildSearchIndex();
    const b = rebuildSearchIndex();
    expect(b).toEqual(a);
    const r = search("blade");
    expect(new Set(r.hits.map((h) => h.kind))).toEqual(new Set(["media", "season", "character", "moment", "memory", "wiki"]));
    expect(ensureSearchIndex().rebuilt).toEqual([]);
    // A write outside the memory area (a new title) is picked up on the next search.
    createMedia({ type: "movie", metadata: { title: "Blade Runner Fiction" } });
    expect(search("runner").hits.map((h) => h.title)).toEqual(["Blade Runner Fiction"]);
    // A deleted record disappears even before reindexing (response-time check).
    const mid = db.prepare(`SELECT id FROM moment`).pluck().get() as number;
    db.prepare(`DELETE FROM moment WHERE id = ?`).run(mid);
    expect(search("clash").hits).toEqual([]);
  });
  it("never returns hidden episodes, moments or characters (or their text in snippets)", () => {
    const s = show("Fictional Blade", 4);
    mark(s.eps[0]);
    addCharacter({ name: "Mentor Traitor", mediaId: s.id, role: "protagonist", firstSort: 4 });
    addCharacter({ name: "Mentor Friendly", mediaId: s.id, role: "supporting", firstSort: 1 });
    createMoment({ mediaId: s.id, title: "Traitor unmasked", episodeId: s.eps[3] });
    const r = search("traitor");
    expect(r.hits).toEqual([]);
    expect(r.withheld).toBeGreaterThanOrEqual(3); // the last episode's overview, the character, the moment
    expect(search("mentor").hits.map((h) => h.title)).toEqual(["Mentor Friendly"]);
    expect(search("episode title").hits.map((h) => h.title)).toEqual(["Episode title 1"]);
  });
  it("treats input as words, not FTS syntax", () => {
    expect(ftsQuery(`blade" OR title:* NEAR(`)).toBe(`"blade"* AND "OR"* AND "title"* AND "NEAR"*`);
    expect(ftsQuery("   ")).toBeNull();
    expect(() => search(`"unbalanced ( * NOT`)).not.toThrow();
  });
});

describe("Metadata Review", () => {
  it("lists suggestions without changing anything; apply needs approval and is additive", () => {
    const a = createMedia({ type: "anime", metadata: { title: "Sky Pirates" } });
    const b = createMedia({ type: "anime", metadata: { title: "Sky Pirates Season 2" } });
    const snapshot = () => db.prepare(`SELECT (SELECT COUNT(*) FROM media), (SELECT COUNT(*) FROM media_relation), (SELECT group_concat(title) FROM media)`).raw().get();
    const before = snapshot();
    const q = reviewQueue();
    expect(snapshot()).toEqual(before);
    expect(q.counts.artwork).toBeGreaterThanOrEqual(2);
    const rel = q.items.find((i) => i.category === "relationships")!;
    expect(rel.preview).toHaveLength(2);
    expect(() => applyReview(rel.key, false)).toThrow(/Approve/);
    expect(snapshot()).toEqual(before);
    const res = applyReview(rel.key, true);
    expect(count("media_relation")).toBe(1);
    expect(res.undo).toMatchObject({ action: "relation.remove" });
    expect(() => applyReview(rel.key, true)).toThrow(/no longer applies/);
    // Non-additive suggestions (artwork, duplicates) cannot be applied here.
    const art = reviewQueue({ category: "artwork" }).items[0];
    expect(() => applyReview(art.key, true)).toThrow(/can't be applied/);
    dismissReview(art.key);
    expect(reviewQueue({ category: "artwork" }).items.some((i) => i.key === art.key)).toBe(false);
    expect(a.id).not.toBe(b.id);
  });
  it("flags episode gaps and characters without first appearances", () => {
    const s = show("Gappy", 5);
    db.prepare(`DELETE FROM episode WHERE id = ?`).run(s.eps[2]);
    addCharacter({ name: "Nobody", mediaId: s.id });
    const q = reviewQueue();
    expect(q.items.find((i) => i.category === "episode-order")!.preview[0]).toMatchObject({ label: "Missing numbers", detail: "3" });
    expect(q.counts.characters).toBe(1);
  });
});
