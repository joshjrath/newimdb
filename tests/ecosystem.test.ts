import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, getDb } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { createPerson } from "@/lib/repo/people";
import { exportAll, restoreBackup, backupSchema, summarizeBackup } from "@/lib/repo/backup";
import { buildInventory, compareInventories } from "@/lib/backup/inventory";
import { addEdition, addAccess, setDetail, setCreators, getDetail } from "@/lib/repo/eco/works";
import { startRun, updateRun, restoreRun, runsFor } from "@/lib/repo/eco/runs";
import { logSession, startTimer, stopTimer, sessionsFor, deleteSession, restoreSession, runningTimers } from "@/lib/repo/eco/sessions";
import { addMilestones, updateMilestone, restoreMilestone } from "@/lib/repo/eco/milestones";
import { addRange, addUnits, markUnits, restoreMarks, unitsFor, unitProgress, nextUnit, setCollectedIssues } from "@/lib/repo/eco/units";
import { setScores, restoreScores, criteriaSummary, addCharacter, updateCharacter, isSpoilerFor, listCriteria } from "@/lib/repo/eco/ratings";
import { addRelation, relationsFor, removeRelation, createFranchise, setOrder } from "@/lib/repo/eco/franchises";
import { createSubjectBoard, setSubjectEntries, getSubjectBoard } from "@/lib/repo/eco/subjectBoards";
import { enqueue, listQueue, arrangeQueue } from "@/lib/repo/eco/queue";
import { createPlan, updatePlan, restorePlan, addRelease, updateRelease, releasesBetween } from "@/lib/repo/eco/plans";
import { createSpace, markSharedEpisodes, previewCompanionImport, applyCompanionImport, getSpace, setSpaceItem, setSharedRating } from "@/lib/repo/eco/spaces";
import { saveService, monthlyCost, upcomingRenewals } from "@/lib/repo/eco/services";
import { setGoal, listGoals, saveFilter, setSettings, getSettings } from "@/lib/repo/eco/prefs";
import { mergeEntries } from "@/lib/repo/safeMerge";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-eco-"));
const fresh = () => {
  const db = openDatabase(":memory:");
  setDbForTests(db);
  return db;
};
beforeEach(() => void fresh());

/** A fictional multi-media library exercising every new record type. */
function ecosystemLibrary() {
  const game = createMedia({ type: "game", metadata: { title: "Fictional Quest", year: 2024 } });
  const book = createMedia({ type: "book", metadata: { title: "Paper Moons", year: 2019 } });
  const manga = createMedia({ type: "manga", metadata: { title: "Ink Saga", year: 2015 } });
  const comic = createMedia({ type: "comic", metadata: { title: "Cape Weekly", year: 2010 } });
  const film = createMedia({ type: "movie", metadata: { title: "Paper Moons (film)", year: 2022 }, review: { rating: 3.5, status: "completed" } });
  const show = createMedia({ type: "tv", metadata: { title: "Couch Show" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 3 }] });

  setDetail(game.id, { multiplayer: true, coop: false });
  setCreators(book.id, [{ name: "A. Author", role: "author" }, { name: "N. Narrator", role: "narrator" }]);
  const ed = addEdition(book.id, { label: "Paperback", format: "paperback", pageCount: 320 });
  const svc = saveService({ name: "GamePass-like", category: "gaming", costCents: 1499, currency: "USD", billing: "monthly", renewsOn: "2027-01-20" });
  addAccess(game.id, { access: "subscription", serviceId: svc.id, platform: "PC" });

  const run = startRun(game.id, { startedOn: "2026-11-01" });
  updateRun(run.id, { percent: 40 });
  logSession(game.id, { startedAt: "2026-11-02T18:00:00Z", endedAt: "2026-11-02T19:30:00Z" });
  addMilestones(game.id, [{ kind: "milestone", title: "Act 1" }, { kind: "dlc", title: "Expansion", spoiler: true }]);
  const brun = startRun(book.id, { editionId: ed.id });
  logSession(book.id, { durationMin: 45, fromPos: 0, toPos: 60, unit: "page" });

  addRange(manga.id, "chapter", 1, 10);
  addUnits(manga.id, [{ kind: "volume", number: "1" }]);
  const chapters = unitsFor(manga.id).filter((u) => u.kind === "chapter");
  markUnits(chapters.slice(0, 4).map((c) => c.id), { state: "read" });
  markUnits([chapters[1].id], { rating: 4.5 });
  addUnits(comic.id, [{ kind: "issue", number: "1" }, { kind: "issue", number: "2" }, { kind: "issue", number: "1", continuity: "2016 relaunch" }, { kind: "collected", number: "Vol. 1" }]);
  const cu = unitsFor(comic.id);
  setCollectedIssues(cu.find((u) => u.kind === "collected")!.id, cu.filter((u) => u.kind === "issue" && !u.continuity).map((u) => u.id));

  setScores(game.id, [{ criterion: "gameplay", score: 4.5 }, { criterion: "story", score: 3 }]);
  const hero = addCharacter({ name: "Protagonist X", mediaId: manga.id, role: "protagonist", firstSort: 1 });
  updateCharacter(hero.id, { rating: 5, favorite: true });

  addRelation(book.id, film.id, "adaptation");
  const fr = createFranchise({ name: "Paper Moons universe", mediaIds: [book.id, film.id] });
  setOrder(fr.id, [book.id, film.id]);
  const cb = createSubjectBoard("Best characters", "character");
  setSubjectEntries(cb, [{ entityId: hero.id, tier: "S" }]);

  enqueue(comic.id, "up_next");
  enqueue(film.id, "someday");
  createPlan({ mediaId: game.id, startsOn: "2026-12-05", startTime: "20:00" });
  addRelease(game.id, { kind: "dlc", date: "2027", precision: "year" });

  const sam = createPerson("Sam");
  const space = createSpace({ name: "Couch co-op", members: ["Sam"] });
  setSpaceItem(space.id, show.id, "active");
  const eps = getMediaDetail(show.id)!.segments[0].episodes;
  markSharedEpisodes(space.id, [eps[0].id], true);
  setSharedRating(space.id, show.id, 4);
  setGoal({ metric: "books", period: "year", periodKey: "2026", target: 12 });
  saveFilter({ name: "Unread manga", query: "type=manga&status=plan" });
  setSettings({ spoilerShield: true, weekStart: "sun" });
  return { game, book, manga, comic, film, show, run, brun, hero, space, sam, svc, fr };
}

describe("ecosystem records", () => {
  it("keeps game playtime and completion separate, and never downgrades 100%", () => {
    const { game, run } = ecosystemLibrary();
    const r = runsFor(game.id)[0];
    expect(r.minutes).toBe(90); // recorded session time only
    expect(r.percent).toBe(40); // set by you, not derived from time
    updateRun(run.id, { outcome: "full" });
    expect(getDetail(game.id).completionLevel).toBe("full");
    const r2 = startRun(game.id);
    updateRun(r2.id, { outcome: "main_story" });
    expect(getDetail(game.id).completionLevel).toBe("full");
    expect(runsFor(game.id).map((x) => x.number)).toEqual([1, 2]);
    expect(getDb().prepare(`SELECT status FROM review WHERE media_id = ?`).get(game.id)).toEqual({ status: "completed" });
  });

  it("undo puts a run back exactly, and refuses if it changed again", () => {
    const { game } = ecosystemLibrary();
    const run = runsFor(game.id)[0];
    const { before, after } = updateRun(run.id, { percent: 75, note: "boss" });
    expect(after.percent).toBe(75);
    expect(() => restoreRun(before, "stale")).toThrow(/changed elsewhere/);
    const back = restoreRun(before, after.updatedAt);
    expect({ percent: back.percent, note: back.note, updatedAt: back.updatedAt }).toEqual({ percent: before.percent, note: before.note, updatedAt: before.updatedAt });
  });

  it("books: page position follows a logged session and shows percent of the edition", () => {
    const { book } = ecosystemLibrary();
    const r = runsFor(book.id)[0];
    expect(r.position).toBe(60);
    expect(r.positionPercent).toBe(18.8);
  });

  it("timers survive as running sessions and record real elapsed time", () => {
    const { book } = ecosystemLibrary();
    const t = startTimer(book.id);
    expect(startTimer(book.id).id).toBe(t.id); // one per title
    expect(runningTimers().map((x) => x.id)).toEqual([t.id]);
    getDb().prepare(`UPDATE activity_session SET started_at = ? WHERE id = ?`).run(new Date(Date.now() - 30 * 60000).toISOString(), t.id);
    const s = stopTimer(t.id, { toPos: 80 });
    expect(s.running).toBe(false);
    expect(s.durationMin).toBeGreaterThanOrEqual(29.9);
    expect(runsFor(book.id)[0].position).toBe(80);
  });

  it("deleting and restoring a session brings back the same record", () => {
    const { game } = ecosystemLibrary();
    const s = sessionsFor(game.id)[0];
    const gone = deleteSession(s.id)!;
    expect(sessionsFor(game.id)).toHaveLength(0);
    const back = restoreSession(gone);
    expect({ uid: back.uid, startedAt: back.startedAt, durationMin: back.durationMin }).toEqual({ uid: s.uid, startedAt: s.startedAt, durationMin: s.durationMin });
  });

  it("refuses kind-specific records on the wrong kind", () => {
    const { film, game } = ecosystemLibrary();
    expect(() => startRun(film.id)).toThrow(/isn't available for a movie/);
    expect(() => addRange(game.id, "chapter", 1, 3)).toThrow(/isn't available for a game/);
    expect(() => addMilestones(film.id, [{ kind: "milestone", title: "x" }])).toThrow();
  });

  it("chapter grid: bulk marks undo exactly, continuity keeps relaunch issues apart", () => {
    const { manga, comic } = ecosystemLibrary();
    expect(unitProgress(manga.id).find((p) => p.kind === "chapter")).toMatchObject({ total: 10, read: 4, percent: 40 });
    expect(nextUnit(manga.id)?.number).toBe("5");
    const ids = unitsFor(manga.id).filter((u) => u.kind === "chapter").map((u) => u.id);
    const snapBefore = JSON.stringify(unitsFor(manga.id));
    const { before } = markUnits(ids, { state: "read" });
    expect(unitProgress(manga.id)[0].read).toBe(10);
    restoreMarks(before);
    expect(JSON.stringify(unitsFor(manga.id))).toBe(snapBefore);
    const issues = unitsFor(comic.id).filter((u) => u.kind === "issue");
    expect(issues.map((u) => `${u.number}/${u.continuity ?? ""}`).sort()).toEqual(["1/", "1/2016 relaunch", "2/"]);
    expect(unitsFor(comic.id).find((u) => u.kind === "collected")!.issueIds).toHaveLength(2);
  });

  it("criteria never change the overall rating, and undo restores them", () => {
    const { game, film } = ecosystemLibrary();
    expect(criteriaSummary(game.id)).toEqual({ average: 3.75, count: 2 });
    const before = setScores(film.id, [{ criterion: "story", score: 1 }]);
    expect(getDb().prepare(`SELECT rating FROM review WHERE media_id = ?`).get(film.id)).toEqual({ rating: 3.5 });
    restoreScores(film.id, before);
    expect(criteriaSummary(film.id).count).toBe(0);
    expect(() => setScores(film.id, [{ criterion: "story", score: 4.2 }])).toThrow(/half stars/);
    expect(listCriteria(getDb(), "game").some((c) => c.key === "gameplay")).toBe(true);
    expect(listCriteria(getDb(), "book").some((c) => c.key === "gameplay")).toBe(false);
  });

  it("characters hide as spoilers until you reach their first appearance", () => {
    const { manga, hero } = ecosystemLibrary();
    const c = addCharacter({ name: "Late Villain", mediaId: manga.id, role: "antagonist", firstSort: 8 });
    const at = (frontier: number | null) => ({ mediaId: manga.id, frontier, furthest: frontier, total: 20, finished: false, started: frontier != null, orderUncertain: false, limit: frontier, revealAll: false, continuity: "main", continuities: {} });
    expect(isSpoilerFor(c, manga.id, at(4))).toBe(true);
    expect(isSpoilerFor(c, manga.id, at(9))).toBe(false);
    expect(isSpoilerFor({ ...c, appearances: [] }, manga.id, at(0))).toBe(false);
    expect(getSubjectBoard(createSubjectBoard("x", "character")).entries).toEqual([]);
    void hero;
  });

  it("an adaptation is related, never merged; provider relations hide instead of delete", () => {
    const { book, film } = ecosystemLibrary();
    expect(relationsFor(film.id)[0]).toMatchObject({ relation: "source", other: { id: book.id } });
    expect(() => mergeEntries(getDb(), book.id, film.id, "duplicate")).toThrow(/different formats/);
    addRelation(film.id, book.id, "related", { source: "provider", provider: "test" });
    const prov = relationsFor(film.id).find((r) => r.source === "provider")!;
    removeRelation(prov.id);
    expect(relationsFor(film.id).some((r) => r.source === "provider")).toBe(false);
    expect(relationsFor(film.id, { includeHidden: true }).some((r) => r.source === "provider")).toBe(true);
  });

  it("queue lanes rearrange and undo; remaining work stays in each kind's unit", () => {
    const { comic, film, manga } = ecosystemLibrary();
    enqueue(manga.id, "high");
    const q = listQueue();
    expect(q.map((i) => i.lane)).toEqual(["up_next", "high", "someday"]);
    expect(q.find((i) => i.mediaId === manga.id)!.remaining).toEqual({ amount: 6, unit: "chapters" });
    const before = arrangeQueue({ lanes: { up_next: [film.id, comic.id], normal: [manga.id] } });
    expect(listQueue().map((i) => i.mediaId)).toEqual([film.id, comic.id, manga.id]);
    arrangeQueue(before);
    expect(listQueue().map((i) => i.lane)).toEqual(["up_next", "high", "someday"]);
  });

  it("plans move and undo; fuzzy release dates keep their precision", () => {
    const { game } = ecosystemLibrary();
    const p = createPlan({ mediaId: game.id, startsOn: "2026-12-10" });
    const { before } = updatePlan(p.id, { startsOn: "2026-12-12", startTime: "21:30" });
    expect(restorePlan(before).startsOn).toBe("2026-12-10");
    expect(releasesBetween("2027-06-01", "2027-06-30").some((e) => e.date === "2027" && e.precision === "year")).toBe(true);
    const ev = releasesBetween("2027-01-01", "2027-12-31").find((e) => e.kind === "dlc")!;
    updateRelease(ev.id, { date: "2028", precision: "year" });
    const moved = releasesBetween("2028-01-01", "2028-12-31").find((e) => e.kind === "dlc")!;
    expect(moved).toMatchObject({ status: "delayed", previousDate: "2027" });
    expect(() => addRelease(game.id, { kind: "launch", date: "2027-13", precision: "month" })).toThrow();
  });

  it("Together progress is separate; old companion marks import only on request, with original times", () => {
    const { show, space } = ecosystemLibrary();
    const eps = getMediaDetail(show.id)!.segments[0].episodes;
    // Watching alone never marks the shared copy.
    setAssessment(show.id, eps[1].id, { state: "watched" });
    expect(getSpace(space.id).items[0].shared.done).toBe(1);
    expect(getSpace(space.id).items[0].personal.done).toBe(2);
    // An old "together" mark (solo = 2) is only imported when asked.
    setAssessment(show.id, eps[2].id, { state: "watched" });
    getDb().prepare(`UPDATE episode_assessment SET solo = 2, watched_at = '2025-05-05T20:00:00Z' WHERE episode_id = ?`).run(eps[2].id);
    expect(getSpace(space.id).items[0].shared.done).toBe(1);
    expect(previewCompanionImport(space.id, show.id)).toMatchObject({ explicitTogether: 1, inherited: 0 });
    applyCompanionImport(space.id, show.id);
    expect(getDb().prepare(`SELECT marked_at FROM shared_episode WHERE episode_id = ?`).get(eps[2].id)).toEqual({ marked_at: "2025-05-05T20:00:00Z" });
    expect(getSpace(space.id).items[0].sharedRating).toBe(4);
  });

  it("services: costs per currency, renewals are reminders only", () => {
    ecosystemLibrary();
    saveService({ name: "Stream EU", category: "streaming", costCents: 1200, currency: "EUR", billing: "yearly" });
    expect(monthlyCost().sort((a, b) => a.currency.localeCompare(b.currency))).toEqual([
      { currency: "EUR", cents: 100, services: 1 },
      { currency: "USD", cents: 1499, services: 1 },
    ]);
    expect(upcomingRenewals(30, getDb(), "2027-01-01").map((s) => s.name)).toEqual(["GamePass-like"]);
  });

  it("goals count only recorded activity; settings round-trip", () => {
    const { book, brun } = ecosystemLibrary();
    expect(listGoals()[0]).toMatchObject({ metric: "books", current: 0 });
    updateRun(brun.id, { outcome: "finished", finishedOn: "2026-06-01" });
    expect(listGoals()[0].current).toBe(1);
    expect(getSettings()).toMatchObject({ spoilerShield: true, weekStart: "sun" });
    void book;
  });

  it("milestones undo exactly", () => {
    const { game } = ecosystemLibrary();
    const m = getDb().prepare(`SELECT id FROM milestone WHERE media_id = ? AND kind = 'milestone'`).get(game.id) as { id: number };
    const { before, after } = updateMilestone(m.id, { done: true });
    expect(after.doneAt).not.toBeNull();
    restoreMilestone(before);
    expect((getDb().prepare(`SELECT done_at FROM milestone WHERE id = ?`).get(m.id) as { done_at: string | null }).done_at).toBeNull();
  });
});

describe("JSON backup v3", () => {
  it("round-trips every ecosystem record into an empty library", async () => {
    ecosystemLibrary();
    const before = buildInventory(getDb());
    const json = JSON.parse(JSON.stringify(exportAll()));
    const b = backupSchema.parse(json);
    expect(b.version).toBe(3);
    fresh();
    const r = await restoreBackup(b, "replace");
    expect(r.ecosystem?.unresolved).toEqual({});
    const d = compareInventories(before, buildInventory(getDb()));
    expect(d.personal).toEqual([]);
    expect(d.titlesChanged).toEqual([]);
    expect(d.titlesMissing).toEqual([]);
  });

  it("a merge restore keeps records the backup doesn't have, even for titles it rebuilds", async () => {
    const lib = ecosystemLibrary();
    const b = backupSchema.parse(JSON.parse(JSON.stringify(exportAll())));
    // After the backup: a new session and chapter marks on titles the backup also contains.
    logSession(lib.game.id, { durationMin: 20, note: "after backup" });
    addUnits(lib.manga.id, [{ kind: "chapter", number: "11" }]);
    const before = buildInventory(getDb());
    const r = await restoreBackup(b, "merge", getDb(), { overwriteNewer: true });
    expect(r.replaced).toBe(6);
    const d = compareInventories(before, buildInventory(getDb()));
    // You chose the backup's older copies, so only their reviews (last activity) differ.
    expect(d.personal.map((x) => x.domain)).toEqual(["reviews"]);
    const idOf = (uid: string) => (getDb().prepare(`SELECT id FROM media WHERE uid = ?`).get(uid) as { id: number }).id; // rebuilt titles get new ids
    expect(sessionsFor(idOf(lib.game.uid)).some((s) => s.note === "after backup")).toBe(true);
    expect(unitsFor(idOf(lib.manga.uid)).some((u) => u.number === "11")).toBe(true);
    expect(getDb().prepare(`SELECT COUNT(*) n FROM plan_event WHERE media_id = ?`).get(idOf(lib.game.uid))).toEqual({ n: 1 });
  });

  it("never silently overwrites titles changed after the backup", async () => {
    const lib = ecosystemLibrary();
    const b = backupSchema.parse(JSON.parse(JSON.stringify(exportAll())));
    await new Promise((r) => setTimeout(r, 5));
    getDb().prepare(`UPDATE review SET rating = 5, updated_at = ? WHERE media_id = ?`).run(new Date().toISOString(), lib.film.id);
    getDb().prepare(`UPDATE media SET updated_at = ? WHERE id = ?`).run(new Date().toISOString(), lib.film.id);
    expect(summarizeBackup(b).newerInLibrary).toBeGreaterThanOrEqual(1);
    const r = await restoreBackup(b, "merge");
    expect(r.skippedNewer).toBeGreaterThanOrEqual(1);
    expect(getDb().prepare(`SELECT rating FROM review WHERE media_id = ?`).get(lib.film.id)).toEqual({ rating: 5 });
  });

  it("still reads v2 backups", async () => {
    createMedia({ type: "movie", metadata: { title: "Old" }, review: { rating: 4 } });
    const j = JSON.parse(JSON.stringify(exportAll()));
    j.version = 2;
    delete j.ecosystem;
    fresh();
    const r = await restoreBackup(backupSchema.parse(j), "replace");
    expect(r.created).toBe(1);
    expect(r.ecosystem).toBeNull();
  });
});
