import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { JOBS, jobAllowed, jobBlockers, listJobs, setJobSwitch } from "@/lib/jobs";
import { generateNotifications, setNotifyPrefs } from "@/lib/intel/notify";
import { createMedia } from "@/lib/repo/media";
import { createPlan } from "@/lib/repo/eco/plans";
import { ACTIONS_LIFE } from "@/lib/intel/actions/life";

let db: DB;
const saved = { DATA_FREEZE: process.env.DATA_FREEZE, BACKGROUND_JOBS: process.env.BACKGROUND_JOBS };
const NOON = new Date("2026-06-10T12:00:00Z");
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
  delete process.env.DATA_FREEZE;
  delete process.env.BACKGROUND_JOBS;
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});
const seed = () => {
  const m = createMedia({ type: "movie", metadata: { title: "Paper Comet", runtimeMin: 90 } }).id;
  createPlan({ mediaId: m, startsOn: "2026-06-10", durationMin: 90, kind: "watch", note: "" } as never);
};
const count = () => (db.prepare(`SELECT COUNT(*) n FROM notification`).get() as { n: number }).n;

describe("job classes (Sprint 04)", () => {
  it("every job is classed; maintenance = exactly the destructive ones; notifications are opt-in inbox only", () => {
    for (const j of JOBS) expect(["metadata", "notify", "maintenance"]).toContain(j.jobClass);
    expect(JOBS.filter((j) => j.jobClass === "maintenance").map((j) => j.key)).toEqual(JOBS.filter((j) => j.destructive).map((j) => j.key));
    expect(JOBS.filter((j) => j.jobClass === "notify").map((j) => j.key)).toEqual(["notifications"]);
  });

  it("the freeze blocks maintenance and says so; notifications don't need maintenance on", () => {
    const jobs = listJobs();
    const dup = jobs.find((j) => j.key === "duplicates")!;
    expect(dup.allowed).toBe(false);
    expect(dup.blockedBy.join(" ")).toMatch(/data freeze/);
    expect(jobs.find((j) => j.key === "posters")!.blockedBy).toEqual([]);
    const n = jobs.find((j) => j.key === "notifications")!;
    expect(n.blockedBy.join(" ")).toMatch(/unless you allow them during the freeze/);
    // Allowing notifications during the freeze unblocks only them.
    seed();
    setNotifyPrefs({ enabled: true, quietStart: "00:00", quietEnd: "00:00" });
    expect(generateNotifications({ trigger: "job", now: NOON }).status).toBe("frozen");
    expect(count()).toBe(0);
    setNotifyPrefs({ duringFreeze: true });
    expect(jobBlockers("notifications")).toEqual([]);
    expect(generateNotifications({ trigger: "job", now: NOON }).status).toBe("created");
    expect(count()).toBeGreaterThan(0);
    expect(jobAllowed("duplicates")).toBe(false);
    expect(jobAllowed("cleanup")).toBe(false);
  });

  it("kill switches still win: BACKGROUND_JOBS=off and the job's own switch", () => {
    seed();
    setNotifyPrefs({ enabled: true, duringFreeze: true, quietStart: "00:00", quietEnd: "00:00" });
    process.env.BACKGROUND_JOBS = "off";
    expect(generateNotifications({ trigger: "job", now: NOON }).status).toBe("jobs-off");
    expect(jobBlockers("notifications")[0]).toMatch(/BACKGROUND_JOBS=off/);
    expect(jobBlockers("posters")[0]).toMatch(/BACKGROUND_JOBS=off/);
    delete process.env.BACKGROUND_JOBS;
    setJobSwitch("notifications", false);
    expect(jobAllowed("notifications")).toBe(false);
    expect(jobBlockers("notifications")).toEqual(["Its switch is off."]);
    expect(count()).toBe(0);
  });

  it("the preference is strict and off by default", () => {
    expect(() => ACTIONS_LIFE["notify.prefs"].schema.parse({ duringFreeze: "yes" })).toThrow();
    const r = ACTIONS_LIFE["notify.prefs"].run(ACTIONS_LIFE["notify.prefs"].schema.parse({ duringFreeze: true })) as { before: { duringFreeze: boolean } };
    expect(r.before.duringFreeze).toBe(false);
  });
});
