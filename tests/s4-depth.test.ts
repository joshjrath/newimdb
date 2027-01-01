import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { addCharacter, setCharacterRole } from "@/lib/repo/eco/ratings";
import { characterVisibility, resolveSubjects } from "@/lib/s4/depth/reveal";
import { addRelation, characterLeaderboard, characterProfile, characterRating, listCharacterItems, setFirstAppearance, updateCharacterExtras } from "@/lib/s4/depth/characters";
import { addLore, getLore, linkLore, listLore } from "@/lib/s4/depth/lore";
import { criteriaFor, derivedViews, labTitle, ratingHistory, restoreSubjectScores, saveTemplate, setSubjectRating, setSubjectScores, templateFor } from "@/lib/s4/depth/lab";
import { compare, parseSubjects, removeComparison, restoreComparisons, saveComparison, savedComparisons } from "@/lib/s4/depth/compare";
import { hallSuggestions, induct, listHall, reorderHall } from "@/lib/s4/depth/hall";
import { ceremonyView, createCeremony, eligibleFor, finalizeCeremony, nominate, nominateSuggestions, renameCategory, reopenCeremony, setNomineeStatus, vote } from "@/lib/s4/depth/awards";
import { candidates } from "@/lib/intel/arena/entities";
import { leaderboard, recordMatch } from "@/lib/intel/arena";
import { ACTIONS_S4_DEPTH } from "@/lib/intel/actions/s4-depth";

let db: DB;
const NOW = "2026-06-01T10:00:00.000Z";
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

function show(title: string, n: number, o: { rating?: number; status?: "completed" | "watching" } = {}) {
  const m = createMedia({
    type: "anime",
    metadata: { title, year: 2020 },
    review: { rating: o.rating ?? null, status: o.status ?? "watching", watchedOn: null },
    segments: [{ kind: "season" as const, label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: `Ep title ${i + 1}`, airDate: null, overview: null, providerRef: null })) }],
  } as Parameters<typeof createMedia>[0]);
  const eps = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
  return { id: m.id, eps };
}
const watch = (epId: number, at = NOW) => db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(epId, at, at);
function film(title: string, rating: number | null, watchedOn: string | null) {
  return createMedia({ type: "movie", metadata: { title, year: 2024 }, review: { rating, status: rating != null ? "completed" : "plan", watchedOn } } as Parameters<typeof createMedia>[0]).id;
}
const overall = (id: number) => (db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(id) as { rating: number | null }).rating;

describe("characters: server-side spoiler omission", () => {
  it("a protagonist with an unknown first appearance is NOT automatically safe", () => {
    const s = show("Show A", 12);
    watch(s.eps[0]);
    const hero = addCharacter({ name: "Aster", mediaId: s.id, role: "protagonist" });
    expect(characterVisibility([hero.id]).get(hero.id)!.visible).toBe(false);
    const p = characterProfile(hero.id);
    expect(p.hidden).toBe(true);
    expect(JSON.stringify(p)).not.toContain("Aster");
    // Not offered in the Arena either.
    expect(candidates(db, "character", "all").map((c) => c.id)).not.toContain(hero.id);
  });

  it("structured first appearance: hidden beyond progress, shown (with its episode) within it", () => {
    const s = show("Show B", 12);
    [0, 1, 2].forEach((i) => watch(s.eps[i]));
    watch(s.eps[9]); // out of order: does not unlock 4–9
    const late = addCharacter({ name: "Vesper", mediaId: s.id, role: "antagonist", description: "The twist villain" });
    setFirstAppearance(late.id, s.id, { episodeId: s.eps[7] });
    const early = addCharacter({ name: "Lio", mediaId: s.id, role: "supporting" });
    setFirstAppearance(early.id, s.id, { episodeId: s.eps[1] });
    const hidden = characterProfile(late.id);
    expect(hidden.hidden).toBe(true);
    expect(JSON.stringify(hidden)).not.toMatch(/Vesper|twist/);
    const shown = characterProfile(early.id);
    expect(shown.hidden).toBe(false);
    if (!shown.hidden) expect(shown.appearances[0].first?.episodeCode).toBe("Season 1 E2");
    // Lists and search never leak a hidden name.
    const list = listCharacterItems({ q: "ves" });
    expect(list.items).toHaveLength(0);
    expect(listCharacterItems().hidden).toBe(1);
    // Asking to see spoilers reveals it.
    expect(characterProfile(late.id, { reveal: true }).hidden).toBe(false);
  });

  it("relations to hidden characters, and relations revealed later, are withheld", () => {
    const s = show("Show C", 10);
    [0, 1].forEach((i) => watch(s.eps[i]));
    const a = addCharacter({ name: "Kai", mediaId: s.id });
    setFirstAppearance(a.id, s.id, { episodeId: s.eps[0] });
    const b = addCharacter({ name: "Secret Sibling", mediaId: s.id });
    setFirstAppearance(b.id, s.id, { episodeId: s.eps[8] });
    const c = addCharacter({ name: "Rin", mediaId: s.id });
    setFirstAppearance(c.id, s.id, { episodeId: s.eps[1] });
    addRelation({ characterId: a.id, otherId: b.id, relation: "sibling" });
    addRelation({ characterId: a.id, otherId: c.id, relation: "traitor", revealEpisodeId: s.eps[6] });
    addRelation({ characterId: a.id, otherId: c.id, relation: "friend" });
    const p = characterProfile(a.id);
    if (p.hidden) throw new Error("expected visible");
    expect(p.relations.map((r) => r.relation)).toEqual(["friend"]);
    expect(p.withheld).toBe(2);
    expect(JSON.stringify(p)).not.toMatch(/Secret Sibling|traitor/);
  });

  it("aliases and versions: distinct characters, never merged", () => {
    const one = addCharacter({ name: "Ren" });
    const two = addCharacter({ name: "Ren" });
    updateCharacterExtras(one.id, { aliases: ["The Blade", "The Blade", " "], versionLabel: "Original" });
    updateCharacterExtras(two.id, { versionOf: one.id, versionLabel: "Remake" });
    expect(listCharacterItems({ q: "blade" }).items.map((i) => i.id)).toEqual([one.id]);
    const p = characterProfile(two.id);
    if (p.hidden) throw new Error("visible");
    expect(p.versionOf).toEqual({ id: one.id, name: "Ren" });
    expect((db.prepare(`SELECT COUNT(*) n FROM character`).get() as { n: number }).n).toBe(2);
    expect(() => updateCharacterExtras(one.id, { versionOf: two.id })).toThrow(/loop/);
  });
});

describe("workflow: character ranking", () => {
  it("criteria scores → leaderboards; Arena record alongside; opinion only", () => {
    const s = show("Saga", 6, { status: "completed" });
    const names = ["Hero", "Rival", "Villain", "Mentor"];
    const ids = names.map((n, i) => addCharacter({ name: n, mediaId: s.id, role: i === 2 ? "antagonist" : i === 0 ? "protagonist" : "supporting" }).id);
    expect(criteriaFor("character").map((c) => c.key)).toContain("char_design");
    setSubjectScores("character", ids[0], [{ criterion: "char_design", score: 4 }, { criterion: "char_development", score: 5 }], "first");
    setSubjectScores("character", ids[1], [{ criterion: "char_design", score: 5 }]);
    setSubjectScores("character", ids[2], [{ criterion: "char_antagonist", score: 4.5 }]);
    characterRating(ids[3], 4.5);
    characterRating(ids[0], 4);
    expect(characterLeaderboard("designs").map((r) => r.name)).toEqual(["Rival", "Hero"]);
    expect(characterLeaderboard("villains").map((r) => r.name)).toEqual(["Villain"]);
    expect(characterLeaderboard("all").map((r) => r.name)).toEqual(["Mentor", "Hero"]);
    // Arena: the completed title reveals all of them.
    recordMatch({ subject: "character", scope: "all", left: ids[2], right: ids[1], result: "left" });
    const board = characterLeaderboard("antagonists");
    expect(board[0]).toMatchObject({ name: "Villain" });
    expect(board[0].arena).toBeGreaterThan(1500);
    expect(ratingHistory("character", ids[0]).map((h) => h.context)).toContain("first");
    // Title rating untouched by any of it.
    expect(overall(s.id)).toBeNull();
    // Character criteria are created once, never altered later.
    db.prepare(`UPDATE rating_criterion SET label = 'My Design' WHERE key = 'char_design'`).run();
    setSubjectScores("character", ids[3], [{ criterion: "char_design", score: 3 }]);
    expect((db.prepare(`SELECT label FROM rating_criterion WHERE key = 'char_design'`).get() as { label: string }).label).toBe("My Design");
  });
});

describe("lore: factions and places", () => {
  it("entities and links beyond your progress are omitted on the server", () => {
    const s = show("Lore Show", 10);
    [0, 1].forEach((i) => watch(s.eps[i]));
    const guild = addLore({ kind: "faction", name: "Silver Guild", description: "Public knowledge" });
    const cabal = addLore({ kind: "organization", name: "Hidden Cabal", description: "Secret masters", revealEpisodeId: s.eps[7] });
    const city = addLore({ kind: "location", name: "Port Lumen", revealMediaId: s.id });
    const kai = addCharacter({ name: "Kai", mediaId: s.id });
    setFirstAppearance(kai.id, s.id, { episodeId: s.eps[0] });
    linkLore({ entityId: guild.id, subject: "character", subjectId: kai.id, relation: "member" });
    linkLore({ entityId: guild.id, subject: "lore", subjectId: cabal.id, relation: "controlled by", revealEpisodeId: s.eps[7] });
    const list = listLore();
    expect(list.items.map((i) => i.name)).toEqual(["Silver Guild"]); // city waits until the title is finished
    expect(list.hidden).toBe(2);
    expect(getLore(cabal.id)).toEqual({ hidden: true }); // not even the id
    const g = getLore(guild.id);
    if (g.hidden) throw new Error("visible");
    expect(g.links.map((l) => l.card.title)).toEqual(["Kai"]);
    expect(JSON.stringify(g)).not.toMatch(/Cabal|Secret masters/);
    const p = characterProfile(kai.id);
    if (!p.hidden) expect(p.affiliations.map((a) => a.name)).toEqual(["Silver Guild"]);
    void city;
  });
});

describe("Rating Laboratory", () => {
  it("criteria, templates and history never change the overall rating", () => {
    const a = show("Lab Anime", 3, { rating: 3.5, status: "completed" });
    const tpl = templateFor("anime");
    expect(tpl?.criteria.map((c) => c.key)).toEqual(["story", "characters", "worldbuilding", "animation", "sound", "music", "fights", "pacing", "emotion", "ending"]);
    expect(labTitle(a.id).criteria.map((c) => c.key)).toContain("fights"); // offered before it exists
    const r = setSubjectScores("media", a.id, [{ criterion: "fights", score: 5 }, { criterion: "story", score: 4 }], "first");
    expect(r.before).toEqual([]);
    expect(overall(a.id)).toBe(3.5);
    const lt = labTitle(a.id);
    expect(lt.overall).toBe(3.5);
    expect(lt.criteriaAverage).toBe(4.5);
    expect(lt.overallViews).toMatchObject({ tenPoint: 7, hundred: 70 });
    expect(ratingHistory("media", a.id).map((h) => h.criterion).sort()).toEqual(["fights", "story"]);
    restoreSubjectScores("media", a.id, r.before);
    expect(labTitle(a.id).scores).toEqual([]);
    expect(overall(a.id)).toBe(3.5);
    expect(() => setSubjectScores("media", a.id, [{ criterion: "story", score: 7 }])).toThrow(/half stars/);
    expect(() => setSubjectScores("media", a.id, [{ criterion: "nonsense_key", score: 3 }])).toThrow(/no criterion/);
  });
  it("scores a built-in criterion before the criteria list was ever read (built-ins are ensured on write, idempotently)", () => {
    const a = film("Fresh Lab Film", 4, null);
    expect(db.prepare(`SELECT COUNT(*) n FROM rating_criterion`).get()).toEqual({ n: 0 });
    setSubjectScores("media", a, [{ criterion: "story", score: 4 }]);
    const n = (db.prepare(`SELECT COUNT(*) n FROM rating_criterion`).get() as { n: number }).n;
    expect(n).toBeGreaterThan(1);
    setSubjectScores("media", a, [{ criterion: "story", score: 3.5 }, { criterion: "characters", score: 4 }]);
    expect((db.prepare(`SELECT COUNT(*) n FROM rating_criterion`).get() as { n: number }).n).toBe(n);
    expect(db.prepare(`SELECT builtin FROM rating_criterion WHERE key = 'story'`).get()).toEqual({ builtin: 1 });
    expect(db.prepare(`SELECT criterion, score FROM criterion_score WHERE media_id = ? ORDER BY criterion`).all(a)).toEqual([{ criterion: "characters", score: 4 }, { criterion: "story", score: 3.5 }]);
    expect(overall(a)).toBe(4);
  });
  it("your own default template replaces the built-in for its kind", () => {
    saveTemplate({ name: "My anime", subject: "media", kinds: ["anime"], criteria: [{ key: "story", weight: 2 }, { key: "animation", weight: 1 }], isDefault: true });
    expect(templateFor("anime")?.name).toBe("My anime");
    expect(templateFor("game")?.name).toBe("Games");
  });
  it("parts of a work get their own ratings (arc/season), with derived views only for display", () => {
    const s = show("Parts", 4);
    const seg = (db.prepare(`SELECT id FROM segment WHERE media_id = ?`).get(s.id) as { id: number }).id;
    setSubjectRating("segment", seg, { rating: 4.5, review: "Great season" }, "first");
    expect(ratingHistory("segment", seg)[0]).toMatchObject({ score: 4.5, context: "first" });
    expect(derivedViews(4.5)?.letter).toBe("A");
    expect(() => setSubjectRating("segment", seg, { rating: 0 })).toThrow();
  });
});

describe("comparisons", () => {
  it("separates opinion, records and metadata; keeps recorded vs estimated time apart", () => {
    const a = film("Alpha", 4.5, "2024-02-01");
    const b = film("Beta", 3, "2024-03-01");
    const c = compare(parseSubjects(`media:${a},media:${b},media:999999`));
    expect(c.columns).toHaveLength(2);
    expect(c.missing).toBe(1);
    expect(c.columns[0].opinion.overall).toBe(4.5);
    expect(c.columns[0].metadata.find((m) => m.label === "Kind")?.value).toBe("Movie");
    expect(c.columns[0].records).toHaveProperty("recordedMin");
    expect(c.columns[0].records).toHaveProperty("estimatedMin");
    expect(() => compare(parseSubjects(`media:${a}`))).toThrow(/two/);
    saveComparison("Films", `media:${a},media:${b}`);
    const { before } = removeComparison(`media:${a},media:${b}`);
    expect(savedComparisons()).toEqual([]);
    restoreComparisons(before);
    expect(savedComparisons()[0].name).toBe("Films");
    expect(overall(a)).toBe(4.5);
  });
});

describe("Hall of Fame", () => {
  it("picks are curated; suggestions are separate and exclude picks", () => {
    const a = film("Gold", 5, "2024-01-01");
    const b = film("Silver", 4.5, "2024-01-02");
    induct({ category: "Films", subject: "media", subjectId: a });
    expect(hallSuggestions().map((s) => s.card.id)).toEqual([b]);
    const e2 = induct({ category: "Films", subject: "media", subjectId: b });
    expect(() => induct({ category: "Films", subject: "media", subjectId: b })).toThrow(/already/);
    reorderHall("Films", [e2.id]);
    expect(listHall().categories[0].entries.map((e) => e.card.title)).toEqual(["Silver", "Gold"]);
    expect(hallSuggestions()).toEqual([]);
  });
  it("hidden characters cannot be inducted with details exposed", () => {
    const s = show("HoF Show", 5);
    const x = addCharacter({ name: "Masked One", mediaId: s.id });
    induct({ category: "Characters", subject: "character", subjectId: x.id });
    expect(JSON.stringify(listHall())).not.toContain("Masked One");
  });
});

describe("workflow: annual awards", () => {
  it("nominations grounded in the year; votes help, never decide; final is read-only", () => {
    const in1 = film("In Year One", 4.5, "2025-03-10");
    const in2 = film("In Year Two", 4, "2025-11-02");
    const out = film("Last Year", 5, "2024-06-01");
    const unwatched = film("Never Seen", null, null);
    const { id } = createCeremony({ year: 2025 });
    const v0 = ceremonyView(id);
    const movie = v0.categories.find((c) => c.name === "Movie of the Year")!;
    expect(v0.categories.map((c) => c.name)).toContain("Best Villain");
    const el = eligibleFor(movie.id).map((e) => e.id);
    expect(el).toEqual([in1, in2]);
    expect(el).not.toContain(out);
    expect(el).not.toContain(unwatched);
    // Every category kind can compute its eligible pool.
    for (const c of v0.categories) expect(Array.isArray(eligibleFor(c.id))).toBe(true);
    const hero = addCharacter({ name: "Year Hero", mediaId: in1, role: "antagonist" });
    const villain = v0.categories.find((c) => c.name === "Best Villain")!;
    expect(eligibleFor(villain.id).map((e) => e.id)).toEqual([hero.id]); // finished film: revealed
    nominateSuggestions(movie.id, 5);
    let cat = ceremonyView(id).categories.find((c) => c.id === movie.id)!;
    expect(cat.nominees.map((n) => n.card.id)).toEqual([in1, in2]);
    expect(cat.winner).toBeNull(); // never auto-picked
    expect(() => nominate(movie.id, "character", 1)).toThrow(/doesn't fit/);
    vote(movie.id, in2, in1, "left");
    cat = ceremonyView(id).categories.find((c) => c.id === movie.id)!;
    expect(cat.nominees.find((n) => n.card.id === in2)!.voteRating).toBeGreaterThan(cat.nominees.find((n) => n.card.id === in1)!.voteRating!);
    expect(cat.bracket[0][0].winner).toBe(in2);
    expect(cat.winner).toBeNull();
    // Award votes stay out of the Arena.
    expect(leaderboard("media", "all").length).toBe(0);
    renameCategory(movie.id, "Film of the Year");
    expect(ceremonyView(id).categories.find((c) => c.id === movie.id)!.voteCount).toBe(1);
    const nIn1 = cat.nominees.find((n) => n.card.id === in1)!.id;
    const nIn2 = cat.nominees.find((n) => n.card.id === in2)!.id;
    setNomineeStatus(nIn1, "winner");
    setNomineeStatus(nIn2, "winner"); // one winner per category: the previous is shortlisted
    cat = ceremonyView(id).categories.find((c) => c.id === movie.id)!;
    expect(cat.winner?.card.id).toBe(in2);
    expect(cat.nominees.find((n) => n.id === nIn1)!.status).toBe("shortlist");
    finalizeCeremony(id);
    expect(() => setNomineeStatus(nIn1, "winner")).toThrow(/final/);
    expect(() => vote(movie.id, in1, in2, "left")).toThrow(/final/);
    expect(() => reopenCeremony(id, false)).toThrow(/Confirm/);
    reopenCeremony(id, true);
    expect(ceremonyView(id).status).toBe("draft");
    expect(overall(in1)).toBe(4.5);
  });
});

describe("actions", () => {
  it("schemas are strict and subjects validated", () => {
    expect(ACTIONS_S4_DEPTH["lab.scores"].schema.safeParse({ subject: "media", id: 1, scores: [], extra: 1 }).success).toBe(false);
    expect(ACTIONS_S4_DEPTH["lab.scores"].schema.safeParse({ subject: "review", id: 1, scores: [] }).success).toBe(false);
    expect(ACTIONS_S4_DEPTH["awards.vote"].schema.safeParse({ categoryId: 1, left: 1, right: 2, result: "left" }).success).toBe(true);
    for (const k of Object.keys(ACTIONS_S4_DEPTH)) expect(k).toMatch(/^(character|lore|lab|compare|hall|awards)\./);
  });
  it("resolveSubjects drops missing subjects and keeps order", () => {
    const a = film("One", 4, "2024-01-01");
    const b = film("Two", 4, "2024-01-01");
    expect(resolveSubjects([{ subject: "media", id: b }, { subject: "media", id: 12345 }, { subject: "media", id: a }]).map((c) => c.title)).toEqual(["Two", "One"]);
  });
  it("setCharacterRole (older API) still works with the new columns", () => {
    const s = show("Compat", 2, { status: "completed" });
    const c = addCharacter({ name: "Old", mediaId: s.id });
    setCharacterRole(c.id, s.id, { role: "antagonist", firstAppearance: "Ep 2", firstSort: 2 });
    const p = characterProfile(c.id);
    if (!p.hidden) expect(p.appearances[0]).toMatchObject({ role: "antagonist", first: { label: "Ep 2" } });
  });
});

describe("first appearance by number (UI path)", () => {
  it("resolves season + episode number to the structured reference; role change leaves it intact", async () => {
    const { firstAppearanceOptions, setFirstAppearanceBy, setRoleOnly } = await import("@/lib/s4/depth/characters");
    const s = show("Show F", 6);
    [0, 1].forEach((i) => watch(s.eps[i]));
    const c = addCharacter({ name: "Nimue", mediaId: s.id, role: "supporting" });
    const opts = firstAppearanceOptions(s.id);
    expect(opts.segments).toHaveLength(1);
    setFirstAppearanceBy(c.id, s.id, { segmentId: opts.segments[0].id, episodeNumber: 5 });
    const row = db.prepare(`SELECT first_episode_id FROM character_role WHERE character_id = ?`).get(c.id) as { first_episode_id: number };
    expect(row.first_episode_id).toBe(s.eps[4]);
    expect(characterProfile(c.id).hidden).toBe(true);
    setRoleOnly(c.id, s.id, "antagonist");
    const after = db.prepare(`SELECT role, first_episode_id FROM character_role WHERE character_id = ?`).get(c.id) as { role: string; first_episode_id: number };
    expect(after).toEqual({ role: "antagonist", first_episode_id: s.eps[4] });
    expect(() => setFirstAppearanceBy(c.id, s.id, { segmentId: opts.segments[0].id, episodeNumber: 99 })).toThrow();
  });
});
