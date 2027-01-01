import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { enqueue } from "@/lib/repo/eco/queue";
import { createPlan } from "@/lib/repo/eco/plans";
import { plan, type LifePlan } from "@/lib/intel/planner";
import { approvePlan, type ApproveStep } from "@/lib/intel/planner/approve";
import { conflictFor, dayCapacity, getAvailability, restoreAvailability, setAvailability } from "@/lib/intel/planner/availability";
import { addDays, todayIn } from "@/lib/analytics/time";
import { ACTIONS_S4_RECOVERY as ACTIONS } from "@/lib/intel/actions/s4-recovery";

// Fictional titles only.
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
const today = () => todayIn("UTC");
const everyDay = (start: string, end: string) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [String(d), [{ start, end }]]));
const film = (title: string, runtime: number) => {
  const id = createMedia({ type: "movie", metadata: { title, runtimeMin: runtime }, review: { status: "plan" } as never }).id;
  enqueue(id, "up_next");
  return id;
};
const toApprove = (p: LifePlan): ApproveStep[] => p.steps.filter((s) => s.on).map((s) => ({ mediaId: s.card.mediaId!, on: s.on!, what: s.what, minutes: s.duration.minutes, kind: s.kind, startTime: s.startTime, spaceId: s.spaceId }));
const planCount = () => (db.prepare(`SELECT COUNT(*) n FROM plan_event`).get() as { n: number }).n;

describe("planner availability (Sprint 04)", () => {
  it("is stored under planner.* settings, validated, and undoable", () => {
    expect(getAvailability().configured).toBe(false);
    const r = setAvailability({ workDays: [1, 2, 3, 4, 5], work: { start: "09:00", end: "17:00" }, leisure: everyDay("19:00", "23:00"), dailyCapMin: 180 });
    expect(r.before.configured).toBe(false);
    expect(db.prepare(`SELECT key FROM app_setting WHERE key LIKE 'planner.%'`).pluck().all()).toEqual(["planner.availability"]);
    expect(() => setAvailability({ work: { start: "18:00", end: "09:00" } })).toThrow(/start before the end/);
    expect(() => setAvailability({ dailyCapMin: 5 })).toThrow();
    restoreAvailability(null);
    expect(getAvailability().configured).toBe(false);
  });

  it("plans only inside leisure windows, with start times, around confirmed plans", () => {
    setAvailability({ leisure: everyDay("19:00", "22:00") });
    const a = film("Lantern Bay", 100);
    film("The Tidal Clock", 90);
    const from = addDays(today(), 3);
    // Something already confirmed at 19:00–20:00 that day.
    createPlan({ mediaId: null, title: "Dinner with friends", startsOn: from, startTime: "19:00", durationMin: 60, kind: "other", note: "" } as never);
    const p = plan("tonight", { from, budgetMin: 300 });
    expect(p.state).toBe("ok");
    // 3 h window minus the 1 h plan = 120 min free: only one film fits, and it starts after dinner.
    expect(p.steps).toHaveLength(1);
    expect(p.steps[0].card.mediaId).toBe(a);
    expect(p.steps[0].startTime).toBe("20:00");
    expect(p.totals.knownMin).toBeLessThanOrEqual(120);
    expect(p.note).toMatch(/1 plan already on/);
  });

  it("a later start date keeps its whole window, whatever the time is now (regression, Sprint 05)", () => {
    setAvailability({ leisure: everyDay("19:00", "22:00") });
    film("Lantern Bay", 100);
    const from = addDays(today(), 3);
    // Late evening now: today's window is nearly gone, but the plan is for three days ahead.
    const p = plan("tonight", { from, budgetMin: 300 }, db, { nowMin: 21 * 60 + 30 });
    expect(p.state).toBe("ok");
    expect(p.steps[0].on).toBe(from);
    expect(p.steps[0].startTime).toBe("19:00");
    expect(p.note ?? "").not.toMatch(/already passed/);
  });

  it("today: time already past isn't offered; the daily limit applies", () => {
    setAvailability({ leisure: everyDay("18:00", "23:00"), dailyCapMin: 120 });
    film("Short Harbour", 90);
    film("Long Harbour", 150);
    const p = plan("tonight", { budgetMin: 300 }, db, { nowMin: 21 * 60 + 30 });
    // 90 min left tonight (21:30–23:00), so only the short film, starting now-ish.
    expect(p.steps.map((s) => s.card.title)).toEqual(["Short Harbour"]);
    expect(p.steps[0].startTime).toBe("21:30");
    expect(p.note).toMatch(/already passed/);
    const cap = dayCapacity(addDays(today(), 2), 300, { today: today() });
    expect(cap.freeMin).toBe(120);
  });

  it("doesn't suggest a title that's already planned that day", () => {
    const a = film("Glass Harbour", 100);
    const from = addDays(today(), 2);
    createPlan({ mediaId: a, startsOn: from, durationMin: 100, kind: "watch", note: "" } as never);
    const p = plan("tonight", { from, budgetMin: 300 });
    expect(p.steps.some((s) => s.card.mediaId === a)).toBe(false);
    expect(p.note).toMatch(/already on your calendar/);
  });

  it("approval: no past days, clashes need confirmation, no duplicates", () => {
    setAvailability({ workDays: [0, 1, 2, 3, 4, 5, 6], work: { start: "09:00", end: "17:00" } });
    const a = film("Copper Lantern", 100);
    const d = addDays(today(), 4);
    const past = approvePlan("tonight", [{ mediaId: a, on: addDays(today(), -1), what: "The whole film", minutes: 100, kind: "watch" }]);
    expect(past.created).toHaveLength(0);
    expect(past.skipped[0].reason).toMatch(/passed/);
    expect(conflictFor(d, "10:00", 100)!.reason).toMatch(/working hours/);
    const clash = approvePlan("tonight", [{ mediaId: a, on: d, what: "The whole film", minutes: 100, kind: "watch", startTime: "10:00" }]);
    expect(clash.created).toHaveLength(0);
    expect(clash.skipped[0]).toMatchObject({ conflict: true });
    expect(planCount()).toBe(0);
    const forced = approvePlan("tonight", [{ mediaId: a, on: d, what: "The whole film", minutes: 100, kind: "watch", startTime: "10:00", force: true }]);
    expect(forced.created).toHaveLength(1);
    // A second timed plan overlapping the first is a clash too.
    const b = film("Second Lantern", 90);
    approvePlan("tonight", [{ mediaId: a, on: d, what: "Rewatch", minutes: 100, kind: "watch", startTime: "19:00" }]);
    const o = approvePlan("tonight", [{ mediaId: b, on: d, what: "The whole film", minutes: 90, kind: "watch", startTime: "20:00" }]);
    expect(o.skipped[0].reason).toMatch(/overlaps “Copper Lantern”/);
    expect(approvePlan("tonight", [{ mediaId: a, on: d, what: "The whole film", minutes: 100, kind: "watch", startTime: "10:00", force: true }]).created).toHaveLength(0);
    expect(planCount()).toBe(2);
  });

  it("approving a planned evening writes its start times exactly once", () => {
    setAvailability({ leisure: everyDay("20:00", "23:30") });
    film("Night Ferry", 95);
    const p = plan("tonight", { from: addDays(today(), 1), budgetMin: 200 });
    const r = approvePlan("tonight", toApprove(p));
    expect(r.created).toHaveLength(1);
    expect(db.prepare(`SELECT start_time FROM plan_event`).pluck().get()).toBe("20:00");
    expect(approvePlan("tonight", toApprove(p)).created).toHaveLength(0);
  });

  it("exposes strict actions", () => {
    expect(() => ACTIONS["planner.setAvailability"].schema.parse({ work: { start: "9:00", end: "17:00" } })).toThrow();
    expect(() => ACTIONS["planner.setAvailability"].schema.parse({ extra: 1 })).toThrow();
    const r = ACTIONS["planner.setAvailability"].run(ACTIONS["planner.setAvailability"].schema.parse({ dailyCapMin: 120 })) as { after: { dailyCapMin: number } };
    expect(r.after.dailyCapMin).toBe(120);
  });
});
