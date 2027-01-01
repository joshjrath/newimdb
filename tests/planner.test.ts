import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { enqueue } from "@/lib/repo/eco/queue";
import { createFranchise, setOrder } from "@/lib/repo/eco/franchises";
import { undoDelete } from "@/lib/repo/eco/exactDelete";
import { updatePlan } from "@/lib/repo/eco/plans";
import { plan, type LifePlan } from "@/lib/intel/planner";
import { approvePlan, unapprovePlan, type ApproveStep } from "@/lib/intel/planner/approve";
import { getEstimate, restoreEstimate, setEstimate } from "@/lib/intel/planner/duration";
import { addDays, todayIn } from "@/lib/analytics/time";
import { ACTIONS_LIFE as ACTIONS } from "@/lib/intel/actions/life";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
const NOW = "2026-06-01T10:00:00.000Z";
const today = () => todayIn("UTC");

function show(type: "tv" | "anime", title: string, n: number, runtime: number | null, watched = 0, status = "watching") {
  const m = createMedia({
    type,
    metadata: { title, runtimeMin: runtime },
    review: { status } as never,
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: `Secret title ${i + 1}`, airDate: null, overview: null, providerRef: null })) }],
  });
  const eps = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
  for (const e of eps.slice(0, watched)) db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(e, NOW, NOW);
  return { id: m.id, eps };
}
const film = (title: string, runtime: number | null, status = "plan") => createMedia({ type: "movie", metadata: { title, runtimeMin: runtime }, review: { status } as never }).id;
const game = (title: string) => createMedia({ type: "game", metadata: { title }, review: { status: "watching" } as never }).id;
const toApprove = (p: LifePlan): ApproveStep[] => p.steps.filter((s) => s.on).map((s) => ({ mediaId: s.card.mediaId!, on: s.on!, what: s.what, minutes: s.duration.minutes, kind: s.kind, startTime: s.startTime, spaceId: s.spaceId }));
const planCount = () => (db.prepare(`SELECT COUNT(*) n FROM plan_event`).get() as { n: number }).n;

describe("planner: durations and budget", () => {
  it("builds a realistic evening: episodes, then a film, with every length labelled", () => {
    const s = show("tv", "Harbor Lights", 10, 40, 2);
    const f = film("Glass Orchard", 110);
    const g = game("Starfall Tactics");
    enqueue(f, "up_next");
    enqueue(g, "up_next");
    const p = plan("tonight", { budgetMin: 180 });
    expect(p.state).toBe("ok");
    expect(p.steps.map((x) => x.card.mediaId)).toEqual([s.id, f, g]);
    const [ep, mv, gm] = p.steps;
    expect(ep.what).toBe("1 episode: Season 1 · E3");
    expect(ep.duration).toMatchObject({ minutes: 40, basis: "verified" });
    expect(mv.duration).toMatchObject({ minutes: 110, basis: "verified" });
    // A game with no estimate is never given a length.
    expect(gm.duration).toMatchObject({ minutes: null, basis: "unknown" });
    expect(gm.what).not.toMatch(/\d+ h|finish/i);
    expect(p.totals).toEqual({ knownMin: 150, unknownSteps: 1 });
    expect(p.totals.knownMin).toBeLessThanOrEqual(180);
    expect(p.note).toMatch(/then Glass Orchard/);
    // Spoiler-safe: episode titles never appear.
    expect(JSON.stringify(p)).not.toContain("Secret title");
  });

  it("finishes a show when the last episodes fit", () => {
    const s = show("anime", "Paper Moons", 12, 24, 9);
    const p = plan("tonight", { budgetMin: 90 });
    expect(p.steps[0]).toMatchObject({ what: "3 episodes: Season 1 · E10–E12" });
    expect(p.steps[0].duration.minutes).toBe(72);
    expect(p.steps[0].why.map((w) => w.text)).toContain("Finishes what's aired");
    expect(p.steps[0].card.mediaId).toBe(s.id);
  });

  it("labels a typical length as assumed when no runtime is on record", () => {
    show("tv", "No Runtime", 5, null, 0);
    const p = plan("short-break", { budgetMin: 45 });
    expect(p.steps[0].duration).toMatchObject({ minutes: 40, basis: "assumed" });
    expect(p.note).toMatch(/typical screen length/);
  });

  it("never invents game or book completion times; your estimate is used and labelled", () => {
    const g = game("Long Quest");
    enqueue(g, "up_next");
    let p = plan("long-session", { budgetMin: 240 });
    expect(p.steps.find((s) => s.card.mediaId === g)!.duration.basis).toBe("unknown");
    db.prepare(`INSERT INTO run (uid, media_id, number, outcome, percent, created_at, updated_at) VALUES ('r1', ?, 1, 'active', 50, ?, ?)`).run(g, NOW, NOW);
    const { before } = setEstimate({ mediaId: g, minutes: 600, scope: "main" });
    expect(before).toBeNull();
    p = plan("long-session", { budgetMin: 240 });
    const step = p.steps.find((s) => s.card.mediaId === g)!;
    expect(step.duration).toMatchObject({ minutes: 180, basis: "user" });
    expect(step.what).toMatch(/about 5 h left by your estimate/);
    // Estimates are undoable exactly.
    restoreEstimate(g, null);
    expect(getEstimate(g)).toBeNull();
    expect(() => setEstimate({ mediaId: g, minutes: 30, scope: "per_unit" })).toThrow(/games/);
  });

  it("says when nothing fits instead of padding with random titles", () => {
    film("Epic", 200);
    enqueue(db.prepare(`SELECT id FROM media`).pluck().get() as number, "up_next");
    const p = plan("short-break", { budgetMin: 30 });
    expect(p.state).toBe("insufficient");
    expect(p.steps).toEqual([]);
    expect(plan("tonight", {}, openDatabase(":memory:")).state).toBe("empty");
  });

  it("spreads a week across days and continues where the previous day stopped", () => {
    show("tv", "Week Show", 12, 30, 0);
    const p = plan("week", { budgetMin: 7 * 60 });
    const days = [...new Set(p.steps.map((s) => s.on))];
    expect(days.length).toBeGreaterThan(1);
    expect(p.steps[0].what).toBe("2 episodes: Season 1 · E1–E2");
    expect(p.steps[1].what).toBe("2 episodes: Season 1 · E3–E4");
    expect(p.steps[1].on).toBe(addDays(p.steps[0].on!, 1));
  });

  it("catch-up: paces what's left before a release", () => {
    const s = show("tv", "Returning", 10, 45, 0);
    const date = addDays(today(), 5);
    const rel = db.prepare(`INSERT INTO release_event (uid, media_id, kind, date, precision, status, source, created_at, updated_at) VALUES ('e1', ?, 'premiere', ?, 'day', 'scheduled', 'manual', ?, ?) RETURNING id`).get(s.id, date, NOW, NOW) as { id: number };
    const p = plan("catch-up", { releaseEventId: rel.id });
    expect(p.state).toBe("ok");
    expect(p.steps.every((x) => x.on! < date)).toBe(true);
    expect(p.steps.reduce((n, x) => n + Number(x.what.split(" ")[0]), 0)).toBe(10);
    expect(p.basis).toMatch(/Season premiere/);
    // A month-only date is never turned into a day.
    db.prepare(`UPDATE release_event SET precision = 'month' WHERE id = ?`).run(rel.id);
    const q = plan("catch-up", { releaseEventId: rel.id });
    expect(q.steps.every((x) => x.on === null)).toBe(true);
    expect(q.note).toMatch(/only known to the month/);
  });

  it("franchise: follows the saved order and stops at an unknown length", () => {
    const a = film("Saga I", 120, "completed");
    const b = film("Saga II", 130);
    const c = game("Saga Tactics");
    const d = film("Saga III", 140);
    const f = createFranchise({ name: "Saga", mediaIds: [a, b, c, d] });
    setOrder(f.id, [a, b, c, d]);
    const p = plan("franchise", { franchiseId: f.id, budgetMin: 30 * 180 });
    expect(p.steps.map((s) => s.card.title)).toEqual(["Saga II", "Saga Tactics"]);
    expect(p.note).toMatch(/Saga Tactics has no length on record/);
  });
});

describe("planner: approval", () => {
  it("writes nothing until approved, then exactly once", () => {
    show("tv", "Approve Me", 6, 30, 0);
    film("Approved Film", 100);
    enqueue(db.prepare(`SELECT id FROM media WHERE title = 'Approved Film'`).pluck().get() as number, "up_next");
    const p = plan("tonight", { budgetMin: 180 });
    expect(planCount()).toBe(0);
    const steps = toApprove(p);
    const r1 = approvePlan("tonight", steps);
    expect(r1.created).toHaveLength(steps.length);
    const r2 = approvePlan("tonight", steps);
    expect(r2.created).toHaveLength(0);
    expect(r2.skipped.every((s) => s.reason === "already on your calendar")).toBe(true);
    expect(planCount()).toBe(steps.length);
    // Duplicates within one approval are dropped too.
    expect(() => approvePlan("tonight", [])).toThrow();
    const r3 = approvePlan("tonight", [steps[0], steps[0]]);
    expect(r3.created).toHaveLength(0);
    expect(planCount()).toBe(steps.length);
  });

  it("undo removes only unchanged plans it created, and can itself be undone", () => {
    show("tv", "Undo Show", 6, 30, 0);
    const steps = toApprove(plan("week", { budgetMin: 300 }));
    const r = approvePlan("week", steps);
    updatePlan(r.created[0].id, { note: "I changed this" });
    const u = unapprovePlan(r.created);
    expect(u.removed).toBe(r.created.length - 1);
    expect(u.keptEdited).toBe(1);
    expect(planCount()).toBe(1);
    expect(unapprovePlan(r.created).removed).toBe(0); // idempotent
    undoDelete(db, u.undoToken!);
    expect(planCount()).toBe(r.created.length);
  });

  it("is exposed as strict actions", () => {
    show("tv", "Action Show", 3, 30, 0);
    const p = ACTIONS["planner.plan"].run(ACTIONS["planner.plan"].schema.parse({ mode: "tonight", budgetMin: 120 })) as LifePlan;
    expect(p.state).toBe("ok");
    expect(() => ACTIONS["planner.approve"].schema.parse({ mode: "tonight", steps: [{ ...toApprove(p)[0], extra: 1 }] })).toThrow();
  });
});
