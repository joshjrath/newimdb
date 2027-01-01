import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, getDb } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { createSpace, getSpace, markSharedEpisodes, nextShared, restoreSharedEpisodes, setSpaceItem } from "@/lib/repo/eco/spaces";
import { addRange, markUnits, unitsFor } from "@/lib/repo/eco/units";
import { startRun, updateRun } from "@/lib/repo/eco/runs";
import { logSession } from "@/lib/repo/eco/sessions";
import { createSubjectBoard } from "@/lib/repo/eco/subjectBoards";
import { createBoard, listBoards } from "@/lib/repo/boards";
import { homeData } from "@/lib/repo/home";
import { runAction } from "@/lib/eco/actions";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-social-"));
beforeEach(() => void setDbForTests(openDatabase(":memory:")));

const show = () => createMedia({ type: "tv", metadata: { title: "Couch Show" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 3 }] });
const episodes = (id: number) => getMediaDetail(id)!.segments.flatMap((s) => s.episodes);

describe("Together: shared progress", () => {
  it("undoes a shared mark exactly, including the personal mark it added", () => {
    const m = show();
    const eps = episodes(m.id);
    setAssessment(m.id, eps[1].id, { state: "watched" }); // already watched alone
    const before1 = getDb().prepare(`SELECT * FROM episode_assessment WHERE episode_id = ?`).get(eps[1].id);
    const space = createSpace({ name: "Us", members: ["Sam"] });
    setSpaceItem(space.id, m.id, "active");

    const before = markSharedEpisodes(space.id, [eps[0].id, eps[1].id], true);
    expect(getSpace(space.id).items[0].shared.done).toBe(2);
    expect(getSpace(space.id).items[0].personal.done).toBe(2);

    restoreSharedEpisodes(space.id, before);
    expect(getSpace(space.id).items[0].shared.done).toBe(0);
    // ep 0 was never watched: its personal mark is gone again; ep 1 is exactly as it was.
    expect(getDb().prepare(`SELECT 1 FROM episode_assessment WHERE episode_id = ?`).get(eps[0].id)).toBeUndefined();
    expect(getDb().prepare(`SELECT * FROM episode_assessment WHERE episode_id = ?`).get(eps[1].id)).toEqual(before1);
  });

  it("the next thing to do together skips what's already shared, for episodes and chapters", () => {
    const m = show();
    const eps = episodes(m.id);
    const space = createSpace({ name: "Us" });
    expect(nextShared(space.id, m.id)).toMatchObject({ kind: "episode", id: eps[0].id });
    markSharedEpisodes(space.id, [eps[0].id], true);
    expect(nextShared(space.id, m.id)).toMatchObject({ kind: "episode", id: eps[1].id, label: expect.stringContaining("E2") });

    const manga = createMedia({ type: "manga", metadata: { title: "Ink Saga" } });
    addRange(manga.id, "chapter", 1, 3);
    const ch = unitsFor(manga.id);
    markUnits([ch[0].id], { state: "read" }); // read alone: not shared
    expect(nextShared(space.id, manga.id)).toMatchObject({ kind: "unit", id: ch[0].id });
    runAction("space.units", { id: space.id, unitIds: [ch[0].id], read: true });
    expect(nextShared(space.id, manga.id)).toMatchObject({ kind: "unit", id: ch[1].id });
  });

  it("exposes undo and next through the action API with strict validation", () => {
    const m = show();
    const eps = episodes(m.id);
    const space = createSpace({ name: "Us" });
    const before = runAction("space.episodes", { id: space.id, episodeIds: [eps[2].id], watched: true });
    runAction("space.episodesRestore", { id: space.id, before });
    expect(getSpace(space.id).items.length).toBe(0);
    expect(getDb().prepare(`SELECT COUNT(*) n FROM shared_episode`).get()).toEqual({ n: 0 });
    expect(() => runAction("space.episodesRestore", { id: space.id, before: { shared: [], personal: [{ id: eps[0].id, state: "bogus", at: null }] } })).toThrow();
  });
});

describe("Rankings boards", () => {
  it("keeps boards of characters and seasons out of the title rankings list", () => {
    createBoard({ name: "Mine", source: "any" });
    createSubjectBoard("Villains", "character");
    expect(listBoards().map((b) => b.name)).toEqual(["Mine"]);
    const cands = runAction("board.candidates", { subject: "franchise", q: "" });
    expect(Array.isArray(cands)).toBe(true);
  });
});

describe("Home: every format", () => {
  it("shows games and reading in progress in their own units, with recorded time only", () => {
    const game = createMedia({ type: "game", metadata: { title: "Fictional Quest" } });
    const run = startRun(game.id, {});
    updateRun(run.id, { percent: 40 });
    logSession(game.id, { durationMin: 90 });
    const manga = createMedia({ type: "manga", metadata: { title: "Ink Saga" } });
    startRun(manga.id, {});
    addRange(manga.id, "chapter", 1, 5);
    markUnits(unitsFor(manga.id).slice(0, 2).map((u) => u.id), { state: "read" });

    const h = homeData();
    expect(h.continuePlaying).toHaveLength(1);
    expect(h.continuePlaying[0].line).toContain("40% complete");
    expect(h.continuePlaying[0].line).toContain("recorded");
    expect(h.continueReading[0].line).toBe("Next: Chapter 3");
    expect(h.continueReading[0].progress).toEqual({ watched: 2, total: 5 });
    expect(h.hero?.verb).toBeDefined();
    expect(h.year.chapters).toBeGreaterThanOrEqual(0);
  });
});
