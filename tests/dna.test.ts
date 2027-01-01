import { beforeEach, describe, expect, it } from "vitest";
import type { DB } from "@/lib/db";
import { dnaDashboard, setAdjustment, tasteProfile } from "@/lib/intel/dna";
import { SHRINK_K } from "@/lib/intel/dna/model";
import { seedTaste, tasteDb, title } from "./tasteHelpers";

let db: DB;
beforeEach(() => {
  db = tasteDb();
});
const facet = (dim: string, value: string) => tasteProfile(db).facets.find((f) => f.dimension === dim && f.value.toLowerCase() === value.toLowerCase());

describe("Entertainment DNA", () => {
  it("empty and insufficient states", () => {
    expect(tasteProfile(db)).toMatchObject({ state: "empty", facets: [], averageRating: null });
    title("One", "movie", { rating: 4, genres: ["Drama"] });
    const d = tasteProfile(db);
    expect(d.state).toBe("insufficient");
    expect(d.basis).toMatch(/1 rating/);
    // Still shows what there is, marked low-confidence.
    expect(facet("genre", "drama")).toMatchObject({ n: 1, confidence: "low" });
  });
  it("enjoyment is shrunk and relative to your own average", () => {
    seedTaste(db);
    const d = tasteProfile(db);
    expect(d.state).toBe("ok");
    const mean = (5 + 5 + 4.5 + 5 + 1.5 + 2 + 1.5 + 3.5) / 8;
    expect(d.averageRating).toBeCloseTo(mean, 2);
    const fan = facet("genre", "fantasy")!;
    const expected = ((5 - mean) * 3 + (4.5 - mean)) / (4 + SHRINK_K) / 1.5;
    expect(fan.enjoyment).toBeCloseTo(Math.min(1, expected), 2);
    expect(fan).toMatchObject({ n: 4, confidence: "medium", frequency: 4, completionRate: 1 });
    expect(facet("genre", "horror")!.enjoyment!).toBeLessThan(0);
    // The evidence names the supporting records.
    expect(fan.evidence.some((e) => /Dragon Vale: 5★/.test(e.text) && e.href?.startsWith("/watch/"))).toBe(true);
  });
  it("enjoyment and frequency stay separate", () => {
    seedTaste(db);
    // Lots of lukewarm comedy: frequent, not enjoyed.
    ["C1", "C2", "C3", "C4", "C5"].forEach((t) => title(t, "tv", { rating: 3, genres: ["Comedy"] }));
    const c = facet("genre", "comedy")!;
    const f = facet("genre", "fantasy")!;
    expect(c.frequency).toBeGreaterThan(f.frequency);
    expect(c.enjoyment!).toBeLessThan(f.enjoyment!);
    expect(c.confidence).toBe("medium");
  });
  it("completion rate counts finished vs dropped", () => {
    seedTaste(db);
    title("Drop 1", "tv", { status: "dropped", genres: ["Horror"] });
    title("Drop 2", "tv", { status: "dropped", genres: ["Horror"] });
    expect(facet("genre", "horror")!.completionRate).toBeCloseTo(3 / 5, 5);
  });
  it("corrections adjust the profile, never history; hide removes a facet", () => {
    seedTaste(db);
    const before = db.prepare(`SELECT * FROM review ORDER BY media_id`).all();
    const base = facet("genre", "comedy")!.enjoyment!;
    setAdjustment({ dimension: "genre", value: "Comedy", stance: "more" }, db);
    expect(facet("genre", "comedy")!.enjoyment!).toBeGreaterThan(base);
    expect(facet("genre", "comedy")!.adjusted).toBe("more");
    setAdjustment({ dimension: "genre", value: "comedy", stance: "not_me" }, db);
    expect(facet("genre", "comedy")!.enjoyment!).toBeLessThanOrEqual(-0.5);
    const r = setAdjustment({ dimension: "genre", value: "comedy", stance: "hide" }, db);
    expect(r.previous?.stance).toBe("not_me");
    expect(facet("genre", "comedy")).toBeUndefined();
    setAdjustment({ dimension: "genre", value: "comedy", stance: null }, db);
    expect(facet("genre", "comedy")!.adjusted).toBeUndefined();
    expect(db.prepare(`SELECT * FROM review ORDER BY media_id`).all()).toEqual(before);
    expect((db.prepare(`SELECT COUNT(*) n FROM taste_adjustment`).get() as { n: number }).n).toBe(0);
  });
  it("dashboard: distribution, formats, evolution and habits", () => {
    seedTaste(db);
    const d = dnaDashboard(db);
    expect(d.distribution.find((x) => x.rating === 5)!.count).toBe(3);
    expect(d.distribution.reduce((a, x) => a + x.count, 0)).toBe(8);
    expect(d.formats.find((f) => f.type === "movie")).toMatchObject({ rated: 3, finished: 3 });
    expect(d.evolution.map((e) => e.year)).toContain("2026");
    expect(d.habits.solo + d.habits.shared).toBeGreaterThan(0);
  });
  it("characters you rated are their own dimension", () => {
    seedTaste(db);
    db.prepare(`INSERT INTO character (uid, name, rating, favorite, created_at, updated_at) VALUES ('c1', 'Iris', 5, 1, '2026-01-01', '2026-01-01')`).run();
    expect(facet("character", "iris")).toMatchObject({ n: 1, confidence: "low" });
    expect(facet("character", "iris")!.enjoyment!).toBeGreaterThan(0);
  });
});
