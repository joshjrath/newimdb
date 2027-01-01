import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { createPlan, plansBetween, schedulePlan, approvedPlanIds } from "@/lib/repo/eco/plans";
import { conflicts, duplicateOf, layoutDay, nudge, snap, span, toHHMM, toMin, visibleHours, type SlotItem } from "@/components/eco/calendar/slots";
import { addDays } from "@/components/eco/calendar/calendarModel";
import { runAction } from "@/lib/eco/actions";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

const P = (id: number, startTime: string | null, durationMin: number | null = 60, extra: Partial<SlotItem> = {}): SlotItem => ({ id, startsOn: "2027-01-04", startTime, durationMin, mediaId: null, title: `P${id}`, ...extra });

describe("slot maths", () => {
  it("converts and snaps to 15 minutes within the day", () => {
    expect(toMin("20:30")).toBe(1230);
    expect(toHHMM(1230)).toBe("20:30");
    expect(snap(1237)).toBe(1230);
    expect(snap(1238)).toBe(1245);
    expect(snap(-20)).toBe(0);
    expect(snap(2000)).toBe(1425);
    expect(() => toMin("24:00")).toThrow();
  });
  it("untimed plans have no span; a plan past midnight is clipped to the day", () => {
    expect(span(P(1, null))).toBeNull();
    expect(span(P(1, "23:30", 90))).toEqual([1410, 1440]);
    expect(span(P(1, "20:00", null))).toEqual([1200, 1260]);
  });
});

describe("overlap layout", () => {
  it("puts overlapping plans side by side and leaves separate ones full width", () => {
    const out = layoutDay([P(1, "20:00", 120), P(2, "21:00", 60), P(3, "23:00", 30), P(4, null)]);
    const by = new Map(out.map((o) => [o.item.id, o]));
    expect(out).toHaveLength(3);
    expect(by.get(1)).toMatchObject({ lane: 0, lanes: 2 });
    expect(by.get(2)).toMatchObject({ lane: 1, lanes: 2 });
    expect(by.get(3)).toMatchObject({ lane: 0, lanes: 1 });
  });
  it("touching plans don't overlap; a lane frees up once its plan ends", () => {
    const out = layoutDay([P(1, "18:00", 60), P(2, "19:00", 60)]);
    expect(out.every((o) => o.lanes === 1)).toBe(true);
    const three = layoutDay([P(1, "18:00", 180), P(2, "18:30", 30), P(3, "19:30", 30)]);
    const by = new Map(three.map((o) => [o.item.id, o]));
    expect(by.get(2)!.lane).toBe(1);
    expect(by.get(3)!.lane).toBe(1);
    expect(by.get(3)!.lanes).toBe(2);
  });
  it("reports conflicts on the same day only", () => {
    const plans = [P(1, "20:00", 90), P(2, "20:00", 30, { startsOn: "2027-01-05" })];
    expect(conflicts(plans, { ...P(9, "21:00", 30) }).map((p) => p.id)).toEqual([1]);
    expect(conflicts(plans, { ...P(9, "21:30", 30) })).toEqual([]);
    expect(conflicts(plans, { ...P(1, "20:30", 30) })).toEqual([]); // itself
  });
});

describe("duplicate scheduling", () => {
  it("the same title on the same day at an overlapping or unset time is a duplicate", () => {
    const plans = [P(1, "20:00", 60, { mediaId: 7, title: "Film" }), P(2, null, null, { title: "Reading hour" })];
    expect(duplicateOf(plans, { ...P(0, "20:30", 60, { mediaId: 7, title: "Film" }) })?.id).toBe(1);
    expect(duplicateOf(plans, { ...P(0, "22:00", 60, { mediaId: 7, title: "Film" }) })).toBeNull();
    expect(duplicateOf(plans, { ...P(0, "09:00", 60, { title: "  reading   HOUR " }) })?.id).toBe(2);
    expect(duplicateOf(plans, { ...P(0, "20:00", 60, { mediaId: 8, title: "Film" }) })).toBeNull();
    expect(duplicateOf(plans, { ...P(1, "20:15", 60, { mediaId: 7, title: "Film" }) })).toBeNull(); // moving itself
  });
});

describe("keyboard moves", () => {
  it("moves by 15 minutes, an hour with shift, a day sideways, and clamps to the day", () => {
    const p = { startsOn: "2027-01-04", startTime: "20:00", durationMin: 60 };
    expect(nudge(p, "ArrowUp", false, addDays)).toEqual({ startsOn: "2027-01-04", startTime: "19:45" });
    expect(nudge(p, "ArrowDown", true, addDays)).toEqual({ startsOn: "2027-01-04", startTime: "21:00" });
    expect(nudge(p, "ArrowRight", false, addDays)).toEqual({ startsOn: "2027-01-05", startTime: "20:00" });
    expect(nudge({ ...p, startTime: "23:00" }, "ArrowDown", true, addDays)).toEqual({ startsOn: "2027-01-04", startTime: "23:00" });
    expect(nudge({ ...p, startTime: "00:00" }, "ArrowUp", false, addDays)).toEqual({ startsOn: "2027-01-04", startTime: "00:00" });
    expect(nudge({ ...p, startTime: null }, "ArrowDown", false, addDays)).toEqual({ startsOn: "2027-01-04", startTime: "20:00" });
    expect(nudge(p, "Enter", false, addDays)).toBeNull();
  });
  it("widens the visible hours to include an early plan", () => {
    expect(visibleHours([P(1, "20:00")])).toEqual([8, 24]);
    expect(visibleHours([P(1, "06:30")])).toEqual([6, 24]);
  });
});

describe("schedulePlan (server)", () => {
  it("creates a plan in a slot, refuses a duplicate unless forced, and reports overlaps", () => {
    const m = createMedia({ type: "movie", metadata: { title: "Night Film" } });
    const a = schedulePlan({ mediaId: m.id, startsOn: "2027-01-04", startTime: "20:00", durationMin: 120 }, db);
    expect(a.plan).toMatchObject({ title: "Night Film", startTime: "20:00", kind: "watch" });
    expect(() => schedulePlan({ mediaId: m.id, startsOn: "2027-01-04", startTime: "21:00" }, db)).toThrow(/already planned/);
    const forced = schedulePlan({ mediaId: m.id, startsOn: "2027-01-04", startTime: "21:00", force: true }, db);
    expect(forced.overlaps.map((p) => p.id)).toEqual([a.plan.id]);
    const other = schedulePlan({ title: "Reading hour", kind: "read", startsOn: "2027-01-04", startTime: "21:30" }, db);
    expect(other.overlaps).toHaveLength(2);
  });
  it("moves an existing plan, keeping its title, length and id; returns the before-state for undo", () => {
    const p = createPlan({ title: "Board game night", startsOn: "2027-01-04", startTime: null, durationMin: 90 }, db);
    const r = schedulePlan({ id: p.id, startsOn: "2027-01-06", startTime: "19:15" }, db);
    expect(r.before).toMatchObject({ startsOn: "2027-01-04", startTime: null });
    expect(r.plan).toMatchObject({ id: p.id, title: "Board game night", startsOn: "2027-01-06", startTime: "19:15", durationMin: 90 });
    expect(plansBetween("2027-01-01", "2027-01-31", db)).toHaveLength(1);
  });
  it("never touches history: personal records are unchanged by scheduling", () => {
    const m = createMedia({ type: "movie", metadata: { title: "Seen" }, review: { status: "completed", watchedOn: "2026-12-01", rating: 4 } as never });
    const before = db.prepare(`SELECT * FROM review WHERE media_id = ?`).get(m.id);
    schedulePlan({ mediaId: m.id, startsOn: "2026-12-01", startTime: "20:00" }, db);
    expect(db.prepare(`SELECT * FROM review WHERE media_id = ?`).get(m.id)).toEqual(before);
  });
  it("is exposed as a typed action with strict arguments", () => {
    const r = runAction("visual.plan.schedule", { title: "Quiet hour", startsOn: "2027-01-04", startTime: "07:00" }) as { plan: { startTime: string } };
    expect(r.plan.startTime).toBe("07:00");
    expect(() => runAction("visual.plan.schedule", { title: "x", startsOn: "2027-01-04", startTime: "7pm" })).toThrow();
    expect(() => runAction("visual.plan.schedule", { title: "x", startsOn: "2027-01-04", startTime: null, extra: 1 })).toThrow();
  });
  it("links plans that came from an approved suggestion", () => {
    const p = createPlan({ title: "Suggested", startsOn: "2027-01-04" }, db);
    db.prepare(`INSERT INTO assistant_proposal (token, action, args, summary, preview, status, result, created_at) VALUES ('tok', 'plan.create', '{}', 's', 'p', 'applied', ?, ?)`).run(JSON.stringify({ id: p.id }), "2027-01-01T00:00:00Z");
    db.prepare(`INSERT INTO assistant_proposal (token, action, args, summary, preview, status, result, created_at) VALUES ('tok2', 'plan.create', '{}', 's', 'p', 'cancelled', ?, ?)`).run(JSON.stringify({ id: 999 }), "2027-01-01T00:00:00Z");
    expect([...approvedPlanIds(db)]).toEqual([[p.id, "tok"]]);
  });
});
