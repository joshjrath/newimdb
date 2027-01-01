import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, getDb } from "@/lib/db";
import { createMedia, listMedia, kindProgressFor, gamePlatforms } from "@/lib/repo/media";
import { addEdition, addAccess, setDetail } from "@/lib/repo/eco/works";
import { startRun, updateRun } from "@/lib/repo/eco/runs";
import { addRange, addUnits, markUnits, unitsFor } from "@/lib/repo/eco/units";
import { createPlan, addRelease, plansBetween, releasesBetween } from "@/lib/repo/eco/plans";
import { saveFilter, listSavedFilters } from "@/lib/repo/eco/prefs";
import { runAction } from "@/lib/eco/actions";
import { addDays, buildIcs, bucket, describeReleaseDate, monthGrid, releaseSpan, weekStartOf } from "@/components/eco/calendar/calendarModel";
import { savedFilterHref } from "@/components/eco/library/savedFilterHref";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-plan-"));
beforeEach(() => void setDbForTests(openDatabase(":memory:")));

describe("calendar model", () => {
  it("describes release dates by their precision, never inventing a day", () => {
    expect(describeReleaseDate("2027-03-12", "day")).toBe("12 March 2027");
    expect(describeReleaseDate("2027-03", "month")).toBe("sometime in March 2027");
    expect(describeReleaseDate("2027-Q2", "quarter")).toBe("sometime in Q2 2027");
    expect(describeReleaseDate("2028", "year")).toBe("sometime in 2028");
    expect(describeReleaseDate(null, "unknown")).toBe("Date not announced");
  });
  it("gives the full span a fuzzy release could fall in", () => {
    expect(releaseSpan({ date: "2027-Q2", precision: "quarter" })).toEqual(["2027-04-01", "2027-06-30"]);
    expect(releaseSpan({ date: "2028-02", precision: "month" })).toEqual(["2028-02-01", "2028-02-29"]);
    expect(releaseSpan({ date: "2027", precision: "year" })).toEqual(["2027-01-01", "2027-12-31"]);
    expect(releaseSpan({ date: null, precision: "unknown" })).toBeNull();
  });
  it("builds whole-week month grids and local week starts without time zone drift", () => {
    const g = monthGrid("2027-02", "mon");
    expect(g.length % 7).toBe(0);
    expect(g[0]).toBe("2027-02-01"); // a Monday
    expect(g).toContain("2027-02-28");
    expect(weekStartOf("2027-01-03", "mon")).toBe("2026-12-28");
    expect(weekStartOf("2027-01-03", "sun")).toBe("2027-01-03");
    expect(addDays("2027-03-27", 2)).toBe("2027-03-29"); // across a DST change in many zones
  });
});

describe("calendar data and ICS", () => {
  it("keeps plans, day releases and fuzzy releases in separate layers", () => {
    const g = createMedia({ type: "game", metadata: { title: "Lantern Drift" } });
    addRelease(g.id, { kind: "launch", date: "2027-05-14", precision: "day" });
    addRelease(g.id, { kind: "dlc", title: "Tides", date: "2027-Q2", precision: "quarter" });
    createPlan({ mediaId: g.id, startsOn: "2027-05-14", startTime: "20:00", durationMin: 90, note: "secret note" });
    const rel = releasesBetween("2027-05-01", "2027-05-31");
    const { days, fuzzy } = bucket(rel, plansBetween("2027-05-01", "2027-05-31"));
    expect(days.get("2027-05-14")?.releases).toHaveLength(1);
    expect(days.get("2027-05-14")?.plans).toHaveLength(1);
    expect(fuzzy.map((r) => r.title)).toEqual(["Tides"]);
  });

  it("exports ICS: fuzzy dates all-day on the first day with the precision noted; notes only on request", () => {
    const g = createMedia({ type: "game", metadata: { title: "Lantern Drift" } });
    addRelease(g.id, { kind: "dlc", title: "Tides", date: "2027-Q2", precision: "quarter", note: "private release note" });
    createPlan({ mediaId: g.id, startsOn: "2027-05-14", startTime: "20:00", durationMin: 90, note: "secret note" });
    createPlan({ title: "Reading afternoon", startsOn: "2027-05-15" });
    const plans = plansBetween("2027-01-01", "2027-12-31");
    const releases = releasesBetween("2027-01-01", "2027-12-31");
    const ics = buildIcs({ plans, releases, includeNotes: false, now: new Date("2027-01-01T00:00:00Z") });
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics).toContain("DTSTART:20270514T200000"); // floating local time, no Z
    expect(ics).toContain("DURATION:PT1H30M");
    expect(ics).toContain("DTSTART;VALUE=DATE:20270515");
    expect(ics).toContain("DTSTART;VALUE=DATE:20270401");
    expect(ics).toContain("Date precision: quarter");
    expect(ics).toContain("STATUS:TENTATIVE");
    expect(ics).not.toContain("secret note");
    expect(ics).not.toContain("private release note");
    const withNotes = buildIcs({ plans, releases, includeNotes: true });
    expect(withNotes).toContain("secret note");
    expect(withNotes).toContain("private release note");
    for (const line of ics.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  });
});

describe("library: kind filters, kind progress and saved filters", () => {
  function library() {
    const game = createMedia({ type: "game", metadata: { title: "Lantern Drift" }, review: { status: "watching" } });
    const game2 = createMedia({ type: "game", metadata: { title: "Salt Meridian" }, review: { status: "completed" } });
    const game3 = createMedia({ type: "game", metadata: { title: "Untouched Isle" }, review: { status: "plan" } });
    const book = createMedia({ type: "book", metadata: { title: "Quiet Rivers" }, review: { status: "watching" } });
    const manga = createMedia({ type: "manga", metadata: { title: "Paper Crane" } });
    const comic = createMedia({ type: "comic", metadata: { title: "Night Signal" } });
    createMedia({ type: "movie", metadata: { title: "A Film" }, review: { status: "completed", rating: 4 } });
    const r = startRun(game.id, {});
    updateRun(r.id, { percent: 62 });
    const r2 = startRun(game2.id, {});
    updateRun(r2.id, { outcome: "full", finishedOn: "2026-12-01" });
    addEdition(game.id, { label: "Switch cart", format: "physical", platform: "Switch" });
    addAccess(game2.id, { access: "owned", platform: "PC" });
    const ed = addEdition(book.id, { label: "Paperback", format: "paperback", pageCount: 400 });
    const br = startRun(book.id, { editionId: ed.id });
    updateRun(br.id, { position: 100, positionUnit: "page" });
    addRange(manga.id, "chapter", 1, 10);
    setDetail(manga.id, { totalChapters: 20 });
    const ch = unitsFor(manga.id).filter((u) => u.kind === "chapter");
    markUnits(ch.slice(0, 5).map((c) => c.id), { state: "read" });
    addUnits(comic.id, [{ kind: "issue", number: "1" }, { kind: "issue", number: "2" }]);
    return { game, game2, game3, book, manga, comic };
  }

  it("shows progress in each kind's own unit, only from recorded data", () => {
    const L = library();
    const kp = kindProgressFor(getDb(), [L.game, L.game2, L.game3, L.book, L.manga, L.comic].map((m) => ({ id: m.id, type: m.type })));
    expect(kp.get(L.game.id)).toEqual({ percent: 62, label: "Run 62%" });
    expect(kp.get(L.game2.id)).toEqual({ percent: 100, label: "Completed 100%" });
    expect(kp.has(L.game3.id)).toBe(false); // no run: nothing invented
    expect(kp.get(L.book.id)).toEqual({ percent: 25, label: "Page 100 of 400" });
    expect(kp.get(L.manga.id)).toEqual({ percent: 25, label: "5 of 20 chapters read" });
    expect(kp.get(L.comic.id)).toEqual({ percent: 0, label: "0 of 2 issues read" });
    const listed = listMedia({ type: "book" }).items[0];
    expect(listed.kindProgress?.label).toBe("Page 100 of 400");
  });

  it("filters games by completion and platform, and reading by progress and units", () => {
    const L = library();
    const ids = (q: Parameters<typeof listMedia>[0]) => listMedia(q).items.map((m) => m.id).sort();
    expect(ids({ type: "game", completion: "full" })).toEqual([L.game2.id]);
    expect(ids({ type: "game", completion: "active" })).toEqual([L.game.id]);
    expect(ids({ type: "game", completion: "none" })).toEqual([L.game3.id]);
    expect(ids({ type: "game", platform: "switch" })).toEqual([L.game.id]);
    expect(ids({ type: "game", platform: "PC" })).toEqual([L.game2.id]);
    expect(gamePlatforms().map((p) => p.name).sort()).toEqual(["PC", "Switch"]);
    expect(ids({ types: ["book", "manga", "comic"], reading: "in_progress" })).toEqual([L.book.id, L.manga.id].sort());
    expect(ids({ types: ["book", "manga", "comic"], reading: "units" })).toEqual([L.manga.id, L.comic.id].sort());
    expect(ids({ types: ["book", "manga", "comic"], reading: "no_units" })).toEqual([L.book.id]);
  });

  it("narrows All Media to any subset of the seven kinds", () => {
    library();
    const types = (t: Parameters<typeof listMedia>[0]["types"]) => [...new Set(listMedia({ types: t }).items.map((m) => m.type))].sort();
    expect(types(["book", "manga", "comic"])).toEqual(["book", "comic", "manga"]);
    expect(types(["game", "book", "manga", "comic"])).toEqual(["book", "comic", "game", "manga"]);
    expect(listMedia({ types: ["movie", "tv", "anime", "game", "book", "manga", "comic"] }).total).toBe(7);
  });

  it("saves and deletes filters through actions, and opens them on the right shelf", () => {
    runAction("filter.save", { name: "Playing on Switch", scope: "library", query: "shelf=games&platform=Switch&status=watching" });
    saveFilter({ name: "Unread manga", query: "type=manga&status=plan" });
    saveFilter({ name: "Reading now", query: "kinds=book,manga,comic&status=watching" });
    const saved = listSavedFilters("library");
    expect(saved.map((f) => f.name)).toEqual(["Playing on Switch", "Unread manga", "Reading now"]);
    expect(savedFilterHref(saved[0].query)).toBe("/watch/games?platform=Switch&status=watching");
    expect(savedFilterHref(saved[1].query)).toBe("/watch/manga?status=plan");
    expect(savedFilterHref(saved[2].query)).toBe("/watch/all?kinds=book%2Cmanga%2Ccomic&status=watching");
    expect(savedFilterHref("shelf=../../x&q=1")).toBe("/watch/all?q=1");
    runAction("filter.delete", { id: saved[0].id });
    expect(listSavedFilters("library")).toHaveLength(2);
  });
});

describe("queue and diary actions used by the PLAN screens", () => {
  it("arranges the queue and returns the previous layout for undo", () => {
    const a = createMedia({ type: "book", metadata: { title: "One" } });
    const b = createMedia({ type: "game", metadata: { title: "Two" } });
    runAction("queue.add", { mediaId: a.id });
    runAction("queue.add", { mediaId: b.id, lane: "high" });
    const before = runAction("queue.arrange", { layout: { lanes: { up_next: [b.id], high: [], normal: [a.id], someday: [] } } }) as { lanes: Record<string, number[]> };
    expect(before.lanes.high).toEqual([b.id]);
    runAction("queue.arrange", { layout: before });
    const again = runAction("queue.arrange", { layout: before }) as { lanes: Record<string, number[]> };
    expect(again.lanes.high).toEqual([b.id]);
  });

  it("tonight is honest about unknown lengths for games and reading", () => {
    const g = createMedia({ type: "game", metadata: { title: "Lantern Drift" } });
    const m = createMedia({ type: "movie", metadata: { title: "Short Film", runtimeMin: 80 } });
    runAction("queue.add", { mediaId: g.id });
    runAction("queue.add", { mediaId: m.id });
    const picks = runAction("tonight", { minutes: 120 }) as { mediaId: number; minutes: number | null }[];
    const game = picks.find((p) => p.mediaId === g.id);
    if (game) expect(game.minutes).toBeNull();
    const film = picks.find((p) => p.mediaId === m.id);
    expect(film?.minutes).toBe(80);
  });
});
