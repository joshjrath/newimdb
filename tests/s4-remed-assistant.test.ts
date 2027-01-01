import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { ask } from "@/lib/intel/assistant";
import { parse, findTitlesFuzzy } from "@/lib/intel/assistant/parse";
import { listComparisons, saveComparison } from "@/lib/intel/assistant/entities";
import { addCharacter } from "@/lib/repo/eco/ratings";

// Fictional library (every title and name is invented).
let db: DB;
const NOW = "2026-06-01T10:00:00.000Z";
const ids: Record<string, number> = {};
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
  const film = (k: string, title: string, rating: number, original?: string) => (ids[k] = createMedia({ type: "movie", metadata: { title, originalTitle: original ?? null, runtimeMin: 100 } as never, review: { status: "completed", rating } as never }).id);
  film("harbor", "Harbor of Glass", 5);
  film("lantern", "The Lantern Keeper", 4.5, "Der Laternenwärter");
  film("copper", "Copper Skies", 3);
  ids.anime = createMedia({ type: "anime", metadata: { title: "Moonlit Orchard", runtimeMin: 24 } as never, review: { status: "completed", rating: 4 } as never, segments: [{ kind: "season", label: "S1", seasonNumber: 1, courNumber: null, episodeCount: 3, episodes: [1, 2, 3].map((n) => ({ number: n, title: null, airDate: null, overview: null, providerRef: null })) }] } as never).id;
});

describe("Assistant parser (Sprint 04)", () => {
  it("continues the previous question: types, ranges and 'the second one'", () => {
    const a = ask("What are my favourite movies?");
    expect(a.intent).toBe("favorites");
    expect(a.resolved).toMatchObject({ kind: "favorites", types: ["movie"] });
    const b = ask("what about anime?", { previous: a.resolved });
    expect(b.intent).toBe("favorites");
    expect(b.followUp).toBe(true);
    expect(b.resolved!.types).toEqual(["anime"]);
    expect(b.understood).toMatch(/^Follow-up/);
    const c = ask("Decide between Harbor of Glass or Copper Skies");
    expect(c.intent).toBe("decide");
    const d = ask("tell me about the second one", { previous: c.resolved });
    expect(d.resolved!.mediaIds).toEqual([ids.copper]);
    expect(d.intent).toBe("title-lookup");
  });

  it("flexible phrasing and 'compare X and Y'", () => {
    expect(parse(db, "any suggestions for tonight?").kind).toBe("tonight");
    expect(parse(db, "I'm bored").kind).toBe("tonight");
    expect(parse(db, "compare Harbor of Glass and Copper Skies").kind).toBe("decide");
    expect(parse(db, "Harbor of Glass vs Copper Skies").mediaIds).toEqual([ids.harbor, ids.copper]);
  });

  it("title references: typos and original titles are matched approximately and reported", () => {
    expect(findTitlesFuzzy(db, "did I like harbour of glass")[0]).toMatchObject({ id: ids.harbor, title: "Harbor of Glass" });
    const p = parse(db, "what did I think of Der Laternenwarter");
    expect(p.mediaIds).toEqual([ids.lantern]);
    expect(p.fuzzy![0].title).toBe("The Lantern Keeper");
    const a = ask("what did I think of Lantern Keeper");
    expect(a.intent).toBe("title-lookup");
    // No silent guessing on unrelated words.
    expect(findTitlesFuzzy(db, "what should I do this weekend")).toEqual([]);
  });

  it("saved comparisons: stored once per set, newest first, listed by the Assistant", () => {
    saveComparison(db, [ids.harbor, ids.copper]);
    saveComparison(db, [ids.copper, ids.harbor]);
    saveComparison(db, [ids.lantern, ids.anime]);
    expect(listComparisons(db).map((c) => c.label)).toEqual(["The Lantern Keeper vs Moonlit Orchard", "Copper Skies vs Harbor of Glass"]);
    const a = ask("show my saved comparisons");
    expect(a.intent).toBe("saved-comparisons");
    expect(a.text).toContain("The Lantern Keeper vs Moonlit Orchard");
    expect(() => saveComparison(db, [ids.harbor])).toThrow(/2 to 6/);
  });
});

describe("Assistant answers about Sprint 04 records", () => {
  it("moments: counts and lists, spoiler-marked moments beyond progress stay hidden", () => {
    const ep3 = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND e.number = 3`).get(ids.anime) as { id: number }).id;
    db.prepare(`INSERT INTO review (media_id, status, created_at, updated_at) VALUES (?, 'watching', ?, ?) ON CONFLICT(media_id) DO UPDATE SET status = 'watching'`).run(ids.anime, NOW, NOW);
    const ins = db.prepare(`INSERT INTO moment (uid, media_id, episode_id, title, rating, favorite, spoiler, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`);
    ins.run("m1", ids.harbor, null, "The lighthouse scene", 5, 1, "none", NOW, NOW);
    ins.run("m2", ids.anime, ep3, "Shocking finale reveal", 5, 0, "major", NOW, NOW);
    const a = ask("What are my top moments?");
    expect(a.intent).toBe("moments");
    expect(a.text).toContain("The lighthouse scene");
    expect(a.text).not.toContain("Shocking");
    expect(a.spoilersHidden).toBe(1);
    expect(a.stats.find((s) => s.label === "Moments")!.value).toBe("2");
  });

  it("memories keep their recorded date precision; empty states are honest", () => {
    expect(ask("show my memories").state).toBe("empty");
    const ins = db.prepare(`INSERT INTO memory (uid, title, date_precision, on_day, to_day, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`);
    ins.run("a", "First cinema trip", "approximate", "1998-05-01", null, NOW, NOW);
    ins.run("b", "Festival weekend", "range", "2019-08-02", "2019-08-04", NOW, NOW);
    ins.run("c", "Rainy marathon", "none", null, null, NOW, NOW);
    const a = ask("show my memories");
    expect(a.intent).toBe("memories");
    expect(a.text).toContain("around 1998-05-01");
    expect(a.text).toContain("2019-08-02 – 2019-08-04");
    expect(a.text).toContain("Rainy marathon (undated)");
  });

  it("awards list only winners you chose; hidden characters aren't named; hall of fame by category", () => {
    const cer = (db.prepare(`INSERT INTO award_ceremony (uid, name, year, status, created_at, updated_at) VALUES ('c', 'Specular Awards 2025', 2025, 'final', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number }).id;
    const cat = (db.prepare(`INSERT INTO award_category (ceremony_id, name, position) VALUES (?, 'Film of the Year', 0) RETURNING id`).get(cer) as { id: number }).id;
    const cat2 = (db.prepare(`INSERT INTO award_category (ceremony_id, name, position) VALUES (?, 'Best Villain', 1) RETURNING id`).get(cer) as { id: number }).id;
    const cat3 = (db.prepare(`INSERT INTO award_category (ceremony_id, name, position) VALUES (?, 'Best Ending', 2) RETURNING id`).get(cer) as { id: number }).id;
    db.prepare(`INSERT INTO award_nominee (category_id, subject, subject_id, status, created_at) VALUES (?, 'media', ?, 'winner', ?), (?, 'media', ?, 'nominee', ?)`).run(cat, ids.harbor, NOW, cat, ids.copper, NOW);
    db.prepare(`INSERT INTO review (media_id, status, created_at, updated_at) VALUES (?, 'watching', ?, ?) ON CONFLICT(media_id) DO UPDATE SET status = 'watching'`).run(ids.anime, NOW, NOW);
    const v = addCharacter({ name: "Hidden Tyrant", mediaId: ids.anime, role: "antagonist", firstSort: 3 });
    db.prepare(`INSERT INTO award_nominee (category_id, subject, subject_id, status, created_at) VALUES (?, 'character', ?, 'winner', ?)`).run(cat2, v.id, NOW);
    void cat3;
    const a = ask("Who won my awards in 2025?");
    expect(a.intent).toBe("awards");
    expect(a.text).toContain("Film of the Year: Harbor of Glass");
    expect(a.text).not.toContain("Copper Skies");
    expect(a.text).not.toContain("Hidden Tyrant");
    expect(a.text).not.toContain("Best Ending");
    db.prepare(`INSERT INTO hall_of_fame (uid, category, subject, subject_id, position, created_at) VALUES ('h1', 'Films', 'media', ?, 0, ?)`).run(ids.lantern, NOW);
    const h = ask("What's in my Hall of Fame?");
    expect(h.intent).toBe("hall-of-fame");
    expect(h.text).toContain("Films: The Lantern Keeper");
  });

  it("wiki: theories are labelled; notes tied to a later point are withheld", () => {
    db.prepare(`INSERT INTO review (media_id, status, created_at, updated_at) VALUES (?, 'watching', ?, ?) ON CONFLICT(media_id) DO UPDATE SET status = 'watching'`).run(ids.anime, NOW, NOW);
    const ep3 = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND e.number = 3`).get(ids.anime) as { id: number }).id;
    const ins = db.prepare(`INSERT INTO wiki_note (uid, slug, title, verification, reveal_media_id, reveal_episode_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`);
    ins.run("w1", "orchard-theory", "Who planted the orchard", "theory", null, null, NOW, NOW);
    ins.run("w2", "twist", "The twist explained", "personal", ids.anime, ep3, NOW, NOW);
    const a = ask("what's in my wiki?");
    expect(a.intent).toBe("wiki");
    expect(a.text).toContain("Who planted the orchard (theory)");
    expect(a.text).not.toContain("twist");
    expect(a.spoilersHidden).toBe(1);
  });
});
