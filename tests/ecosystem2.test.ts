import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase, setDbForTests, getDb } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { startRun, updateRun } from "@/lib/repo/eco/runs";
import { logSession } from "@/lib/repo/eco/sessions";
import { addRange, markUnits, unitsFor } from "@/lib/repo/eco/units";
import { diary, correctDate, revertCorrection, correctionsFor } from "@/lib/repo/eco/diary";
import { kindInsights } from "@/lib/repo/eco/insights";
import { enqueue, tonight, backlogInsights, travelPlan } from "@/lib/repo/eco/queue";
import { createSpace, markSharedEpisodes } from "@/lib/repo/eco/spaces";
import { createSmartList, getList } from "@/lib/repo/lists";
import { runAction } from "@/lib/eco/actions";
import { searchCatalog } from "@/lib/providers/catalog";
import { addFromCatalog } from "@/lib/repo/eco/catalogAdd";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-eco2-"));
const env = process.env as Record<string, string | undefined>;
beforeEach(() => setDbForTests(openDatabase(":memory:")));
afterEach(() => {
  delete env.CATALOG_FIXTURES;
  delete env.IGDB_CLIENT_ID;
  delete env.IGDB_CLIENT_SECRET;
  vi.restoreAllMocks();
});

describe("diary", () => {
  it("lists each record once, labels shared marks, and never invents dates", () => {
    const show = createMedia({ type: "tv", metadata: { title: "Show" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 2 }] });
    const eps = getMediaDetail(show.id)!.segments[0].episodes;
    setAssessment(show.id, eps[0].id, { state: "watched" });
    const space = createSpace({ name: "Us" });
    markSharedEpisodes(space.id, [eps[0].id], true); // already watched: still one entry
    createMedia({ type: "movie", metadata: { title: "Undated film" }, review: { status: "completed" } }); // no watched_on
    const book = createMedia({ type: "book", metadata: { title: "Book" } });
    const run = startRun(book.id);
    logSession(book.id, { durationMin: 30, toPos: 40, unit: "page" });
    updateRun(run.id, { outcome: "finished" });
    const d = diary({ from: "2000-01-01", to: "2100-01-01" });
    expect(d.filter((e) => e.source === "episode")).toHaveLength(1);
    expect(d.find((e) => e.source === "episode")!.together).toBe(true);
    expect(d.some((e) => e.title === "Undated film")).toBe(false);
    expect(d.map((e) => e.source).sort()).toEqual(["episode", "finish", "session"]);
  });

  it("corrections keep the original and revert exactly", () => {
    const film = createMedia({ type: "movie", metadata: { title: "F" }, review: { watchedOn: "2024-02-02", status: "completed" } });
    correctDate("film", film.id, "2024-02-03");
    expect(diary({ from: "2024-01-01", to: "2024-12-31" })[0]).toMatchObject({ day: "2024-02-03", corrected: true });
    const [c] = correctionsFor("film", film.id);
    expect(c.before).toBe(JSON.stringify("2024-02-02"));
    revertCorrection(c.id);
    expect(diary({ from: "2024-01-01", to: "2024-12-31" })[0]).toMatchObject({ day: "2024-02-02", corrected: false });
  });
});

describe("insights", () => {
  it("keeps units per kind and separates recorded from estimated time", () => {
    createMedia({ type: "movie", metadata: { title: "F", runtimeMin: 100 }, review: { watchedOn: "2026-03-01", status: "completed", rating: 4 } });
    const manga = createMedia({ type: "manga", metadata: { title: "M" } });
    addRange(manga.id, "chapter", 1, 5);
    markUnits(unitsFor(manga.id).slice(0, 3).map((u) => u.id), { state: "read" });
    const g = createMedia({ type: "game", metadata: { title: "G" } });
    logSession(g.id, { durationMin: 75 });
    const ins = kindInsights("2000-01-01", "2100-01-01");
    const movie = ins.find((k) => k.type === "movie")!;
    expect(movie.time).toEqual({ recordedMin: 0, estimatedMin: 100 });
    expect(ins.find((k) => k.type === "manga")!.units.find((u) => u.label === "chapters read")!.value).toBe(3);
    expect(ins.find((k) => k.type === "game")!.time).toEqual({ recordedMin: 75, estimatedMin: 0 });
  });
});

describe("queue intelligence", () => {
  it("tonight only claims a fit for known lengths; travel never times reading", () => {
    const long = createMedia({ type: "movie", metadata: { title: "Long", runtimeMin: 200 } });
    const short = createMedia({ type: "movie", metadata: { title: "Short", runtimeMin: 90 } });
    const book = createMedia({ type: "book", metadata: { title: "Novel" } });
    for (const m of [long, short, book]) enqueue(m.id, "up_next");
    const picks = tonight({ minutes: 120 });
    expect(picks.map((p) => p.title)).toEqual(["Short", "Novel"]);
    expect(picks.find((p) => p.title === "Novel")!.minutes).toBeNull();
    const trip = travelPlan({ hours: 3 });
    expect(trip.screen.map((s) => s.title)).toEqual(["Short"]);
    expect(trip.untimed[0]).toMatchObject({ title: "Novel", left: "length unknown" });
    expect(backlogInsights().plannedByKind).toEqual([]);
  });
});

describe("smart collections", () => {
  it("evaluate rules each time they're shown", () => {
    const id = createSmartList({ name: "Great games", rules: { types: ["game"], minRating: 4 } });
    expect(getList(id)!.count).toBe(0);
    createMedia({ type: "game", metadata: { title: "G" }, review: { rating: 4.5 } });
    createMedia({ type: "game", metadata: { title: "Meh" }, review: { rating: 2 } });
    const l = getList(id)!;
    expect(l.items.map((i) => i.title)).toEqual(["G"]);
    expect(l.kind).toBe("smart");
  });
});

describe("actions", () => {
  it("validate strictly and refuse unknown actions", () => {
    const g = createMedia({ type: "game", metadata: { title: "G" } });
    expect(() => runAction("nope", {})).toThrow(/Unknown action/);
    expect(() => runAction("run.start", { mediaId: g.id, input: { percent: 140 } })).toThrow();
    expect(() => runAction("scores.set", { mediaId: g.id, scores: [{ criterion: "story", score: 3.3 }] })).toThrow();
    const r = runAction("run.start", { mediaId: g.id }) as { number: number };
    expect(r.number).toBe(1);
  });
});

describe("catalogue adapters", () => {
  it("report a missing key instead of failing, and label fixtures", async () => {
    const res = await searchCatalog("game", "ember");
    expect(res[0]).toMatchObject({ provider: "igdb", status: { state: "needs_key" }, hits: [] });
    env.CATALOG_FIXTURES = "1";
    const fx = await searchCatalog("game", "ember");
    expect(fx[0].hits.map((h) => [h.title, h.origin])).toEqual([["Ember Tide", "fixture"]]);
  });

  it("an unreachable provider is a state, not an error, and nothing personal is sent", async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u) => {
      calls.push(String(u));
      throw new TypeError("network down");
    });
    const res = await searchCatalog("book", "salt");
    expect(res[0].status.state).toBe("unreachable");
    expect(calls.every((c) => c.includes("q=salt"))).toBe(true);
  });

  it("adds a result once, with no invented personal data", async () => {
    env.CATALOG_FIXTURES = "1";
    const [r] = await searchCatalog("manga", "blue");
    const hit = r.hits[0];
    const a = addFromCatalog(hit);
    expect(addFromCatalog(hit)).toEqual({ id: a.id, created: false });
    const row = getDb().prepare(`SELECT rating, watched_on, status FROM review WHERE media_id = ?`).get(a.id);
    expect(row).toEqual({ rating: null, watched_on: null, status: "plan" });
    expect(unitsFor(a.id)).toHaveLength(142);
    expect(unitsFor(a.id).every((u) => u.state === "unread")).toBe(true);
  });
});

describe("next unit stays in the continuity you're reading", () => {
  it("picks issue 4 of the original run, not issue 1 of a relaunch", async () => {
    const { openDatabase, setDbForTests } = await import("@/lib/db");
    const { createMedia } = await import("@/lib/repo/media");
    const units = await import("@/lib/repo/eco/units");
    setDbForTests(openDatabase(":memory:"));
    const c = createMedia({ type: "comic", metadata: { title: "Relaunch Test" } });
    units.addUnits(c.id, [1, 2, 3, 4].map((i) => ({ kind: "issue" as const, number: String(i) })));
    units.addUnits(c.id, [1, 2].map((i) => ({ kind: "issue" as const, number: String(i), continuity: "2019 relaunch" })));
    expect(units.nextUnit(c.id)?.continuity).toBeNull();
    const main = units.unitsFor(c.id).filter((u) => !u.continuity);
    units.markUnits(main.slice(0, 3).map((u) => u.id), { state: "read" });
    const n = units.nextUnit(c.id)!;
    expect([n.number, n.continuity]).toEqual(["4", null]);
    const re = units.unitsFor(c.id).filter((u) => u.continuity);
    units.markUnits([re[0].id], { state: "read", readAt: "2099-01-01T00:00:00Z" } as never);
    expect(units.nextUnit(c.id)!.continuity).toBe("2019 relaunch");
  });
});

describe("home: recent activity is real activity only", () => {
  it("never lists a title you only plan to watch, play or read", async () => {
    const { openDatabase, setDbForTests } = await import("@/lib/db");
    const { createMedia } = await import("@/lib/repo/media");
    const { homeData } = await import("@/lib/repo/home");
    const { logSession } = await import("@/lib/repo/eco/sessions");
    setDbForTests(openDatabase(":memory:"));
    createMedia({ type: "book", metadata: { title: "Only Planned Book" }, review: { status: "plan" } });
    createMedia({ type: "movie", metadata: { title: "Only Planned Film" }, review: { status: "plan" } });
    const g = createMedia({ type: "game", metadata: { title: "Played Game" }, review: { status: "watching" } });
    logSession(g.id, { durationMin: 30 });
    const recent = homeData().recent.map((c) => [c.title, c.line.split(" ")[0]]);
    expect(recent).toEqual([["Played Game", "Played"]]);
  });
});
