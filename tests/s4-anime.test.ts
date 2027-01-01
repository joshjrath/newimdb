import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { addCharacter } from "@/lib/repo/eco/ratings";
import { addRange, markUnits, unitsFor } from "@/lib/repo/eco/units";
import { createFranchise, addMember } from "@/lib/repo/eco/franchises";
import { setSettings } from "@/lib/repo/eco/prefs";
import { restoreDeleted } from "@/lib/repo/eco/exactDelete";
import { createPart, deletePart, listParts, ratePart } from "@/lib/s4/anime/structure";
import { episodePage, importEpisodeMeta, setEpisodeMeta, saveEpisodeReview, addRewatch } from "@/lib/s4/anime/episodes";
import { createOrder, derivedTitleOrder, getOrder, setOrderItems } from "@/lib/s4/anime/orders";
import { addMapping, adaptationProgress, continueReading, mappingsFor } from "@/lib/s4/anime/adaptation";
import { addCredit, creditsFor } from "@/lib/s4/anime/meta";
import { relate, universeView } from "@/lib/s4/anime/universe";
import { animeHq } from "@/lib/s4/anime/hq";
import { seasonBrowse } from "@/lib/s4/anime/season";
import { animeInsights, arcComparison, episodeHeatmap } from "@/lib/s4/anime/analytics";
import { ACTIONS_S4_ANIME } from "@/lib/intel/actions/s4-anime";
import { INTEL_ACTIONS } from "@/lib/intel/actions";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-s4-anime-"));
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

/** A fictional long-running anime: two cours of `n` episodes each, episode titles set. */
function longAnime(n = 12, title = "Fictional Saga") {
  const m = createMedia({ type: "anime", metadata: { title }, segments: [
    { kind: "cour", label: "Cour 1", seasonNumber: 1, courNumber: 1, episodeCount: n },
    { kind: "cour", label: "Cour 2", seasonNumber: 1, courNumber: 2, episodeCount: n },
  ] });
  const segs = getMediaDetail(m.id)!.segments;
  const eps = segs.flatMap((s) => s.episodes);
  const up = db.prepare(`UPDATE episode SET title = ?, overview = ? WHERE id = ?`);
  eps.forEach((e, i) => up.run(`Secret title ${i + 1}`, `Plot of ${i + 1}`, e.id));
  return { m, segs, eps };
}
const assessments = () => JSON.stringify(db.prepare(`SELECT * FROM episode_assessment ORDER BY episode_id`).all());

describe("workflow: arcs → episode logging → arc review", () => {
  it("builds arcs, logs episodes, rates the arc without touching episode ratings", () => {
    const { m, eps } = longAnime(6);
    const saga = createPart({ mediaId: m.id, name: "First Saga", kind: "saga" });
    const arc = createPart({ mediaId: m.id, name: "Opening Arc", parentId: saga.id, ranges: [{ fromEpisodeId: eps[0].id, toEpisodeId: eps[3].id }] });
    // Overlapping arc is allowed (a flashback arc spanning the boundary).
    createPart({ mediaId: m.id, name: "Flashback", ranges: [{ fromEpisodeId: eps[2].id, toEpisodeId: eps[4].id }] });
    for (const e of eps.slice(0, 4)) setAssessment(m.id, e.id, { state: "watched", rating: 4 });
    const parts = listParts(m.id);
    const sagaV = parts.find((p) => p.id === saga.id)!;
    expect(sagaV.children.map((c) => c.name)).toEqual(["Opening Arc"]);
    expect(sagaV.children[0].episodes).toBe(4);
    expect(sagaV.children[0].watched).toBe(4);
    expect(sagaV.watched).toBe(4); // rolled up
    const before = assessments();
    ratePart(arc.id, { rating: 4.5, review: "Great opener" });
    expect(assessments()).toBe(before);
    const rated = listParts(m.id).find((p) => p.id === saga.id)!.children[0];
    expect(rated.rating).toBe(4.5);
    expect(rated.review).toBe("Great opener");
    expect(db.prepare(`SELECT subject, subject_id, score, context FROM rating_history`).all()).toEqual([{ subject: "story_part", subject_id: arc.id, score: 4.5, context: "first" }]);
    const cmp = arcComparison(m.id).find((a) => a.id === arc.id)!;
    expect(cmp.avgEpisode).toBe(4);
    expect(cmp.rated).toBe(4);
    expect(cmp.yourRating).toBe(4.5);
  });

  it("withholds provider/imported arc names until you reach them; your own arcs are always shown", () => {
    const { m, eps } = longAnime(6);
    db.prepare(`INSERT INTO story_part (uid, media_id, kind, name, position, source, created_at, updated_at) VALUES ('p1', ?, 'arc', 'Betrayal Arc', 5, 'provider', 'x', 'x')`).run(m.id);
    const pid = (db.prepare(`SELECT id FROM story_part WHERE uid = 'p1'`).get() as { id: number }).id;
    db.prepare(`INSERT INTO story_part_range (part_id, from_episode_id, to_episode_id) VALUES (?,?,?)`).run(pid, eps[8].id, eps[10].id);
    let p = listParts(m.id).find((x) => x.id === pid)!;
    expect(p.withheld).toBe(true);
    expect(p.name).toBeNull();
    expect(JSON.stringify(listParts(m.id))).not.toContain("Betrayal");
    for (const e of eps.slice(0, 8)) setAssessment(m.id, e.id, { state: "watched" });
    p = listParts(m.id).find((x) => x.id === pid)!;
    // Sprint 04 single rule: the arc's first episode must be within your progress, not merely next.
    expect(p.name).toBeNull();
    setAssessment(m.id, eps[8].id, { state: "watched" });
    p = listParts(m.id).find((x) => x.id === pid)!;
    expect(p.name).toBe("Betrayal Arc");
    setSettings({ spoilerShield: false });
    expect(listParts(m.id).length).toBe(1);
  });

  it("reads legacy arcs without changing them, and delete is exactly undoable", () => {
    const { m, eps } = longAnime(6);
    db.prepare(`INSERT INTO arc (media_id, name, first_ep, last_ep, created_at) VALUES (?, 'Old arc', 1, 3, 'x')`).run(m.id);
    const legacyBefore = JSON.stringify(db.prepare(`SELECT * FROM arc`).all());
    const a = createPart({ mediaId: m.id, name: "New arc", ranges: [{ fromEpisodeId: eps[3].id, toEpisodeId: eps[5].id }] });
    expect(listParts(m.id).map((p) => [p.name, p.legacy])).toEqual([["Old arc", true], ["New arc", false]]);
    const d = deletePart(a.id);
    expect(listParts(m.id).length).toBe(1);
    restoreDeleted(db, JSON.parse((db.prepare(`SELECT snapshot FROM undo_entry WHERE token = ?`).get(d.undoToken) as { snapshot: string }).snapshot));
    expect(listParts(m.id).find((p) => p.id === a.id)!.ranges.length).toBe(1);
    expect(JSON.stringify(db.prepare(`SELECT * FROM arc`).all())).toBe(legacyBefore);
  });
});

describe("episode intelligence", () => {
  it("pages a 1,100-episode series and never sends withheld titles", () => {
    const { m, eps } = longAnime(550, "Very Long Show");
    for (const e of eps.slice(0, 20)) setAssessment(m.id, e.id, { state: "watched" });
    const p1 = episodePage({ mediaId: m.id });
    expect(p1.total).toBe(1100);
    expect(p1.items.length).toBe(50);
    expect(p1.pages).toBe(22);
    expect(p1.next).toBe(21);
    expect(p1.items[19].title).toBe("Secret title 20");
    expect(p1.items[20].title).toBeNull();
    expect(p1.items[20].overview).toBeNull();
    expect(p1.items[20].withheld).toBe(true);
    const jump = episodePage({ mediaId: m.id, around: 700 });
    expect(jump.page).toBe(14);
    expect(jump.items.some((i) => i.position === 700)).toBe(true);
    expect(JSON.stringify(jump)).not.toContain("Secret title 700");
    // Out of order: an episode you watched ahead shows its own title but doesn't unlock the gap.
    setAssessment(m.id, eps[99].id, { state: "watched" });
    const p2 = episodePage({ mediaId: m.id, page: 2 });
    expect(p2.items.find((i) => i.position === 100)!.title).toBe("Secret title 100");
    expect(p2.items.find((i) => i.position === 99)!.title).toBeNull();
  });

  it("a title marked completed still hides episodes you haven't watched", () => {
    const { m, eps } = longAnime(4);
    db.prepare(`INSERT INTO review (media_id, status, created_at, updated_at) VALUES (?, 'completed', 'x', 'x') ON CONFLICT(media_id) DO UPDATE SET status = 'completed'`).run(m.id);
    setAssessment(m.id, eps[0].id, { state: "watched" });
    const p = episodePage({ mediaId: m.id });
    expect(p.items[0].title).toBe("Secret title 1");
    expect(p.items[5].title).toBeNull();
  });

  it("provider classification never overwrites your correction or your episode values", () => {
    const { m, eps } = longAnime(4);
    setAssessment(m.id, eps[0].id, { state: "watched", rating: 3.5, filler: true });
    setEpisodeMeta(eps[1].id, { canon: "canon" }); // your correction
    const before = assessments();
    const r = importEpisodeMeta(m.id, [{ episodeId: eps[0].id, canon: "filler" }, { episodeId: eps[1].id, canon: "filler" }, { episodeId: eps[2].id, canon: "recap" }], "Fixture filler list");
    expect(r).toEqual({ applied: 2, kept: 1 });
    expect(assessments()).toBe(before);
    const meta = db.prepare(`SELECT episode_id, canon, source, certainty FROM episode_meta ORDER BY episode_id`).all() as { canon: string; source: string }[];
    expect(meta.map((x) => [x.canon, x.source])).toEqual([["filler", "provider"], ["canon", "user"], ["recap", "provider"]]);
    // Filters: not-filler leaves out metadata filler/recap and your own filler mark.
    const nf = episodePage({ mediaId: m.id, canon: "not-filler" });
    expect(nf.items.map((i) => i.number)).toEqual([2, 4, 1, 2, 3, 4]);
    expect(derivedTitleOrder(m.id, "canon").total).toBe(6);
  });

  it("episode reviews and rewatches are separate from the first watch", () => {
    const { m, eps } = longAnime(2);
    setAssessment(m.id, eps[0].id, { state: "watched", rating: 4 });
    saveEpisodeReview(eps[0].id, { body: "Loved it" });
    addRewatch(eps[0].id, { watchedOn: "2026-05-01", rating: 5 });
    const page = episodePage({ mediaId: m.id });
    expect(page.items[0]).toMatchObject({ rating: 4, hasReview: true, rewatches: 1 });
    expect(() => saveEpisodeReview(eps[0].id, { body: "x", expectedUpdatedAt: "stale" })).toThrow(/changed elsewhere/);
  });
});

describe("viewing orders", () => {
  it("stores custom orders with mixed entries and validates ownership", () => {
    const { m, segs, eps } = longAnime(3);
    const other = longAnime(2, "Other Show");
    const arc = createPart({ mediaId: m.id, name: "Arc", ranges: [{ fromEpisodeId: eps[0].id, toEpisodeId: eps[1].id }] });
    const o = createOrder({ mediaId: m.id, name: "My order", kind: "custom", items: [{ segmentId: segs[1].id }, { partId: arc.id }, { episodeId: eps[0].id }] });
    expect(o.entries.map((e) => e.kind)).toEqual(["segment", "part", "episode"]);
    expect(o.entries[2].sub).toBeNull(); // unwatched episode title withheld
    expect(() => createOrder({ mediaId: m.id, name: "Bad", kind: "custom", items: [{ episodeId: other.eps[0].id }] })).toThrow(/doesn't belong/);
    const ts = (db.prepare(`SELECT updated_at FROM viewing_order WHERE id = ?`).get(o.id) as { updated_at: string }).updated_at;
    setOrderItems(o.id!, [{ episodeId: eps[2].id }], ts);
    expect(getOrder(o.id!).entries.length).toBe(1);
    expect(() => setOrderItems(o.id!, [], "stale")).toThrow(/changed elsewhere/);
  });
});

describe("adaptation mapping", () => {
  function pair() {
    const a = longAnime(5, "Fictional Anime");
    const manga = createMedia({ type: "manga", metadata: { title: "Fictional Manga" } });
    addRange(manga.id, "chapter", 1, 40);
    const ch = unitsFor(manga.id);
    return { ...a, manga, ch };
  }
  it("never guesses: no mapping → says so; gap beyond mappings is flagged", () => {
    const { m, eps, manga, ch } = pair();
    expect(continueReading(m.id, manga.id).state).toBe("no-progress");
    setAssessment(m.id, eps[0].id, { state: "watched" });
    expect(continueReading(m.id, manga.id).state).toBe("no-mapping");
    addMapping({ mediaId: m.id, sourceMediaId: manga.id, episodeId: eps[0].id, fromUnitId: ch[0].id, toUnitId: ch[2].id, precision: "exact" });
    addMapping({ mediaId: m.id, sourceMediaId: manga.id, episodeId: eps[1].id, fromUnitId: ch[3].id, toUnitId: ch[5].id, precision: "approximate" });
    let c = continueReading(m.id, manga.id);
    expect(c.state).toBe("ok");
    expect(c.startAt!.label).toBe("Chapter 4");
    setAssessment(m.id, eps[1].id, { state: "watched" });
    setAssessment(m.id, eps[2].id, { state: "watched" }); // not mapped
    c = continueReading(m.id, manga.id);
    expect(c.state).toBe("gap");
    expect(c.startAt!.label).toBe("Chapter 7");
    expect(c.message).toMatch(/approximate/);
    expect(c.message).toMatch(/nothing later is guessed/);
  });
  it("keeps precision labels, separate progress, and validates", () => {
    const { m, eps, manga, ch } = pair();
    addMapping({ mediaId: m.id, sourceMediaId: manga.id, episodeId: eps[0].id, fromUnitId: ch[0].id, toUnitId: ch[2].id, precision: "user" });
    addMapping({ mediaId: m.id, sourceMediaId: manga.id, episodeId: eps[4].id, animeOriginal: true });
    expect(() => addMapping({ mediaId: m.id, sourceMediaId: manga.id, episodeId: eps[0].id, fromUnitId: ch[3].id })).toThrow(/already has a mapping/);
    expect(() => addMapping({ mediaId: m.id, sourceMediaId: manga.id, episodeId: eps[1].id })).toThrow(/anime-original/);
    expect(() => addMapping({ mediaId: m.id, sourceMediaId: m.id, episodeId: eps[1].id, fromLabel: "1" })).toThrow(/itself/);
    const list = mappingsFor(m.id);
    expect(list.items.map((x) => [x.precision, x.animeOriginal])).toEqual([["user", false], ["user", true]]);
    // Watching the anime never marks chapters read, and reading never marks episodes.
    const marks = JSON.stringify(db.prepare(`SELECT * FROM reading_mark`).all());
    setAssessment(m.id, eps[0].id, { state: "watched" });
    expect(JSON.stringify(db.prepare(`SELECT * FROM reading_mark`).all())).toBe(marks);
    markUnits([ch[0].id, ch[1].id, ch[2].id, ch[3].id, ch[4].id], { state: "read" });
    const prog = adaptationProgress(m.id, manga.id);
    expect(prog.adaptedTo!.label).toBe("Chapter 3");
    expect(prog.readTo!.label).toBe("Chapter 5");
    expect(prog.animeOriginalEpisodes).toBe(1);
    expect(prog.line).toMatch(/read past/);
  });
});

describe("voice credits and spoilers", () => {
  it("omits a voice credit whose character you haven't reached (protagonists not assumed safe)", () => {
    const { m, eps } = longAnime(4);
    const hero = addCharacter({ name: "Fictional Hero", mediaId: m.id, role: "protagonist" });
    const late = addCharacter({ name: "Late Twist", mediaId: m.id, role: "antagonist", firstSort: 6 });
    addCredit({ mediaId: m.id, person: "Studio Fixture", role: "studio" });
    addCredit({ mediaId: m.id, person: "VA One", role: "voice", characterId: hero.id });
    addCredit({ mediaId: m.id, person: "VA Two", role: "voice", characterId: late.id });
    let c = creditsFor(m.id);
    expect(c.credits.map((x) => x.person)).toEqual(["Studio Fixture"]);
    expect(c.hiddenVoices).toBe(2);
    db.prepare(`UPDATE character_role SET first_episode_id = ? WHERE character_id = ?`).run(eps[0].id, hero.id);
    for (const e of eps.slice(0, 6)) setAssessment(m.id, e.id, { state: "watched" });
    // A structured first appearance whose certainty is 'unknown' (the column default) is not relied on.
    expect(creditsFor(m.id).credits.map((x) => x.person)).toEqual(["Studio Fixture", "VA Two"]);
    db.prepare(`UPDATE character_role SET first_certainty = 'exact' WHERE character_id = ?`).run(hero.id);
    c = creditsFor(m.id);
    expect(c.credits.map((x) => x.person)).toEqual(["Studio Fixture", "VA One", "VA Two"]);
    expect(addCredit({ mediaId: m.id, person: "va one", role: "voice", characterId: hero.id }).duplicate).toBe(true);
  });
});

describe("universe explorer", () => {
  it("builds a graph + list from recorded relations, spoiler-filters characters, allows multiple universes", () => {
    const a = longAnime(2, "Universe Part 1");
    const b = createMedia({ type: "anime", metadata: { title: "Universe Part 2", year: 2021 } });
    const spin = createMedia({ type: "movie", metadata: { title: "Universe Side Film", year: 2022 } });
    const outside = createMedia({ type: "manga", metadata: { title: "Universe Source" } });
    const f = createFranchise({ name: "Fictional Universe", mediaIds: [a.m.id, b.id, spin.id] });
    const g = createFranchise({ name: "Shared Multiverse", mediaIds: [b.id] });
    relate(a.m.id, b.id, "sequel");
    relate(a.m.id, spin.id, "companion");
    relate(outside.id, a.m.id, "adaptation");
    relate(b.id, spin.id, "alternate_timeline");
    addCharacter({ name: "Hidden Hero", mediaId: a.m.id, role: "protagonist" });
    const v = universeView(f.id);
    expect(v.graph.nodes.length).toBe(4);
    expect(v.graph.edges.map((e) => e.relation).sort()).toEqual(["adaptation", "alternate_timeline", "companion", "sequel"]);
    expect(v.groups.alternate).toContain(spin.id); // alternate timeline outranks companion
    expect(v.groups.main).toEqual([a.m.id, b.id]);
    expect(v.characters).toEqual([]);
    expect(v.hiddenCharacters).toBe(1);
    expect(JSON.stringify(v)).not.toContain("Hidden Hero");
    expect(v.otherUniverses).toEqual([{ mediaId: b.id, franchises: [{ id: g.id, name: "Shared Multiverse" }] }]);
    expect(db.prepare(`SELECT COUNT(*) n FROM media`).get()).toEqual({ n: 4 }); // nothing duplicated
    const capped = universeView(f.id, db, { maxNodes: 8 });
    expect(capped.graph.hiddenNodes).toBe(0);
    addMember(f.id, outside.id);
    expect(universeView(f.id).graph.nodes.find((n) => n.id === outside.id)!.member).toBe(true);
  });
});

describe("HQ, season browse, analytics, actions", () => {
  it("HQ works on an empty library and with data", () => {
    expect(animeHq(db).counts.total).toBe(0);
    const { m, eps } = longAnime(3);
    setAssessment(m.id, eps[0].id, { state: "watched", rating: 5 });
    const hq = animeHq(db);
    expect(hq.counts.total).toBe(1);
    expect(hq.recent[0]).toMatchObject({ mediaId: m.id, rating: 5 });
    expect(animeInsights(db).topEpisodes.length).toBe(1);
    expect(episodeHeatmap(m.id).rows[0].cells[0]).toEqual([1, 5, 1]);
  });
  it("season browse reads the cached catalogue and matches the library (offline)", () => {
    expect(seasonBrowse({}).empty).toBe(true);
    const ins = db.prepare(`INSERT INTO anime_catalog (anilist_id, title, format, status, season, year, episodes, duration, genres, tags, studios, relations, recs, adult, popularity, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,'[]',?,'[]','[]',0,?,'2026-01-01')`);
    ins.run(1, "Fixture Spring Show", "TV", "FINISHED", "SPRING", 2026, 12, 24, '["Action"]', '["Studio Fixture"]', 10);
    ins.run(2, "Fixture Short", "TV_SHORT", "NOT_YET_RELEASED", "SPRING", 2026, 12, 3, '["Comedy"]', '["Other Studio"]', 5);
    createMedia({ type: "anime", metadata: { title: "Fixture Spring Show" } });
    const r = seasonBrowse({ year: 2026, season: "SPRING" });
    expect(r.total).toBe(2);
    expect(r.cards[0].mine).not.toBeNull();
    expect(r.cards[1].dateNote).toMatch(/unconfirmed/);
    expect(seasonBrowse({ studio: "Studio Fixture" }).total).toBe(1);
    expect(seasonBrowse({ duration: "short" }).cards.map((c) => c.title)).toEqual(["Fixture Short"]);
    expect(seasonBrowse({ mine: "hide" }).total).toBe(1);
  });
  it("actions are registered with strict schemas", () => {
    for (const k of Object.keys(ACTIONS_S4_ANIME)) expect(INTEL_ACTIONS).toHaveProperty(k);
    expect(() => ACTIONS_S4_ANIME["anime.parts"].schema.parse({ mediaId: 1, extra: 1 })).toThrow();
    expect(() => ACTIONS_S4_ANIME["adapt.add"].schema.parse({ mediaId: 1, sourceMediaId: 2, precision: "guess" })).toThrow();
  });
});
