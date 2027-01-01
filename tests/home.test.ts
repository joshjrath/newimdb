import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { homeCommand, homeData } from "@/lib/repo/home";
import { createPlan } from "@/lib/repo/eco/plans";
import { enqueue } from "@/lib/repo/eco/queue";
import { setGoal } from "@/lib/repo/eco/prefs";
import { createSpace, setSpaceItem } from "@/lib/repo/eco/spaces";
import { todayIn, addDays } from "@/lib/analytics/time";
import { getBriefing } from "@/lib/intel/notify";
import { recommend } from "@/lib/intel/recs";
import { plan } from "@/lib/intel/planner";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
const today = () => todayIn("UTC");

describe("home command centre data", () => {
  it("an empty library gives empty sections, never placeholders", () => {
    const c = homeCommand(db);
    expect(c.todayPlans).toEqual([]);
    expect(c.upNext).toEqual([]);
    expect(c.goals).toEqual([]);
    expect(c.shared).toEqual([]);
    expect(c.pulse).toHaveLength(14);
    expect(c.pulse.every((p) => p.entries === 0)).toBe(true);
    expect(homeData(db).empty).toBe(true);
  });
  it("today's plans come from the calendar; other days don't show", () => {
    createPlan({ title: "Movie night", startsOn: today(), startTime: "20:00", durationMin: 120 }, db);
    createPlan({ title: "Tomorrow", startsOn: addDays(today(), 1) }, db);
    const c = homeCommand(db);
    expect(c.todayPlans.map((p) => [p.title, p.startTime, p.durationMin])).toEqual([["Movie night", "20:00", 120]]);
  });
  it("the pulse counts ledger records per local day for the last 14 days", () => {
    createMedia({ type: "movie", metadata: { title: "Today" }, review: { status: "completed", watchedOn: today() } as never });
    createMedia({ type: "movie", metadata: { title: "Week ago" }, review: { status: "completed", watchedOn: addDays(today(), -7) } as never });
    createMedia({ type: "movie", metadata: { title: "Long ago" }, review: { status: "completed", watchedOn: addDays(today(), -30) } as never });
    createMedia({ type: "movie", metadata: { title: "Undated" }, review: { status: "completed", watchedOn: null } as never });
    const p = homeCommand(db).pulse;
    expect(p[13]).toEqual({ day: today(), entries: 1 });
    expect(p[6]).toEqual({ day: addDays(today(), -7), entries: 1 });
    expect(p.reduce((a, x) => a + x.entries, 0)).toBe(2);
  });
  it("up next shows the queue's top lanes with what's left", () => {
    const a = createMedia({ type: "movie", metadata: { title: "Next film", runtimeMin: 100 } });
    const b = createMedia({ type: "movie", metadata: { title: "Someday film" } });
    enqueue(a.id, "up_next", {}, db);
    enqueue(b.id, "someday" as never, {}, db);
    const c = homeCommand(db);
    expect(c.upNext.map((q) => q.title)).toEqual(["Next film"]);
  });
  it("goals shown are only this period's, measured from the ledger", () => {
    setGoal({ metric: "titles", period: "year", periodKey: today().slice(0, 4), target: 10 }, db);
    setGoal({ metric: "titles", period: "year", periodKey: "2001", target: 5 }, db);
    createMedia({ type: "movie", metadata: { title: "Done" }, review: { status: "completed", watchedOn: today() } as never });
    const g = homeCommand(db).goals;
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ target: 10, period: today().slice(0, 4) });
  });
  it("shared spaces list real spaces with their in-progress counts", () => {
    const m = createMedia({ type: "movie", metadata: { title: "Shared" } });
    const s = createSpace({ name: "Couch" }, db);
    setSpaceItem(s.id, m.id, "active", db);
    expect(homeCommand(db).shared).toEqual([{ id: s.id, name: "Couch", lastMark: null, active: 1 }]);
  });
  it("the engines Home consumes report their state instead of inventing content", () => {
    expect(getBriefing(db) === null || Array.isArray(getBriefing(db)!.lines)).toBe(true);
    const r = recommend("for-you", {}, db);
    expect(["ok", "insufficient", "empty", "unavailable"]).toContain(r.state);
    if (r.state !== "ok") expect(r.items).toEqual([]);
    const t = plan("tonight", {}, db);
    if (t.state !== "ok") expect(t.steps).toEqual([]);
  });
});
