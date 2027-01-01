import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { saveService } from "@/lib/repo/eco/services";
import { createPlan } from "@/lib/repo/eco/plans";
import { setSettings } from "@/lib/repo/eco/prefs";
import { createSpace, setSpaceItem } from "@/lib/repo/eco/spaces";
import { addSlot } from "@/lib/intel/together/slots";
import { generateNotifications, getBriefing, listNotifications, markAllRead, restoreNotifications, runNotificationJob, unreadCount, updateNotifications } from "@/lib/intel/notify";
import { getNotifyPrefs, inQuietHours, localClock, setNotifyPrefs } from "@/lib/intel/notify/prefs";
import { jobAllowed, listJobs, runJob } from "@/lib/jobs";
import { registerNotificationJob } from "@/lib/intel/notify/job";
import { addDays } from "@/lib/analytics/time";

let db: DB;
const saved = { DATA_FREEZE: process.env.DATA_FREEZE, BACKGROUND_JOBS: process.env.BACKGROUND_JOBS };
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
  process.env.DATA_FREEZE = "off";
  delete process.env.BACKGROUND_JOBS;
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

// Noon UTC on a fixed day; the configured zone decides the local day and quiet hours.
const NOON = new Date("2026-06-10T12:00:00.000Z");
const DAY = "2026-06-10";
const count = () => (db.prepare(`SELECT COUNT(*) n FROM notification`).get() as { n: number }).n;
function seed() {
  saveService({ name: "Flix", category: "streaming", costCents: 999, currency: "USD", billing: "monthly", renewsOn: addDays(DAY, 2) });
  const m = createMedia({ type: "movie", metadata: { title: "Plan Film", runtimeMin: 100 } });
  createPlan({ mediaId: m.id, startsOn: DAY, startTime: "20:00" });
}

describe("notifications: opt-in", () => {
  it("is off by default: nothing is generated and the bell shows nothing", () => {
    seed();
    expect(getNotifyPrefs().enabled).toBe(false);
    expect(generateNotifications({ trigger: "manual", now: NOON }).status).toBe("disabled");
    expect(runNotificationJob()).toBeNull();
    expect(count()).toBe(0);
    expect(unreadCount()).toBe(0);
  });

  it("creates notifications with sources, deduplicated by key", () => {
    seed();
    setNotifyPrefs({ enabled: true, quietStart: "00:00", quietEnd: "00:00" });
    const r1 = generateNotifications({ trigger: "manual", now: NOON });
    expect(r1.status).toBe("created");
    const items = listNotifications();
    expect(items.map((i) => i.category).sort()).toEqual(["briefing", "plan", "renewal"]);
    expect(items.every((i) => i.sources.length > 0)).toBe(true);
    expect(items.find((i) => i.category === "renewal")!.body).toMatch(/never renews, cancels or buys/);
    const r2 = generateNotifications({ trigger: "manual", now: NOON });
    expect(r2).toMatchObject({ status: "nothing-new", created: 0 });
    expect(count()).toBe(3);
    // Dismissed ones don't come back either.
    updateNotifications(items.map((i) => i.id), { dismiss: true });
    generateNotifications({ trigger: "manual", now: NOON });
    expect(count()).toBe(3);
    expect(listNotifications()).toEqual([]);
    expect(listNotifications({ includeDismissed: true })).toHaveLength(3);
  });

  it("only the categories you chose", () => {
    seed();
    setNotifyPrefs({ enabled: true, categories: ["renewal"] });
    generateNotifications({ trigger: "manual", now: NOON });
    expect(listNotifications().map((i) => i.category)).toEqual(["renewal"]);
  });
});

describe("notifications: background job", () => {
  it("never writes while the data freeze is on or background jobs are off", () => {
    seed();
    setNotifyPrefs({ enabled: true, quietStart: "00:00", quietEnd: "00:00" });
    process.env.DATA_FREEZE = "on";
    expect(generateNotifications({ trigger: "job", now: NOON }).status).toBe("frozen");
    expect(count()).toBe(0);
    process.env.DATA_FREEZE = "off";
    process.env.BACKGROUND_JOBS = "off";
    expect(generateNotifications({ trigger: "job", now: NOON }).status).toBe("jobs-off");
    expect(count()).toBe(0);
    delete process.env.BACKGROUND_JOBS;
    expect(generateNotifications({ trigger: "job", now: NOON }).status).toBe("created");
  });

  it("respects quiet hours in your time zone (manual checks still work)", () => {
    seed();
    setSettings({ timeZone: "Asia/Tokyo" }); // 12:00 UTC = 21:00 in Tokyo
    setNotifyPrefs({ enabled: true, quietStart: "20:00", quietEnd: "07:00" });
    expect(localClock("Asia/Tokyo", NOON)).toMatchObject({ day: DAY, minutes: 21 * 60 });
    expect(generateNotifications({ trigger: "job", now: NOON }).status).toBe("quiet-hours");
    expect(count()).toBe(0);
    expect(generateNotifications({ trigger: "job", now: new Date("2026-06-10T01:00:00Z") }).status).not.toBe("quiet-hours"); // 10:00 Tokyo
    expect(generateNotifications({ trigger: "manual", now: NOON }).status).not.toBe("quiet-hours");
  });

  it("quiet hours over midnight and none when start = end", () => {
    const q = { quietStart: "22:00", quietEnd: "08:00" };
    expect(inQuietHours(q, 23 * 60)).toBe(true);
    expect(inQuietHours(q, 7 * 60 + 59)).toBe(true);
    expect(inQuietHours(q, 8 * 60)).toBe(false);
    expect(inQuietHours(q, 12 * 60)).toBe(false);
    expect(inQuietHours({ quietStart: "13:00", quietEnd: "15:00" }, 14 * 60)).toBe(true);
    expect(inQuietHours({ quietStart: "10:00", quietEnd: "10:00" }, 10 * 60)).toBe(false);
  });

  it("is a registered, non-destructive job with health tracking", () => {
    registerNotificationJob();
    const j = listJobs().find((x) => x.key === "notifications")!;
    expect(j.destructive).toBe(false);
    expect(jobAllowed("notifications")).toBe(true);
    process.env.DATA_FREEZE = "on";
    expect(runJob("notifications")).toBe("nothing_to_do");
    expect(count()).toBe(0);
  });
});

describe("notifications: inbox", () => {
  it("snooze hides until the time, read/dismiss undo exactly", () => {
    seed();
    setNotifyPrefs({ enabled: true });
    generateNotifications({ trigger: "manual", now: NOON });
    const all = listNotifications();
    const n = all.length;
    expect(unreadCount()).toBe(n);
    const { before } = updateNotifications([all[0].id], { snoozeUntil: "2999-01-01T00:00:00Z" });
    expect(listNotifications()).toHaveLength(n - 1);
    expect(unreadCount()).toBe(n - 1);
    restoreNotifications(before);
    expect(listNotifications()).toHaveLength(n);
    const r = markAllRead();
    expect(unreadCount()).toBe(0);
    restoreNotifications(r.before);
    expect(unreadCount()).toBe(n);
    expect(() => updateNotifications([all[0].id], { snoozeUntil: "not a date" })).toThrow();
  });

  it("the briefing is read-only and names its sources", () => {
    seed();
    const sp = createSpace({ name: "Duo" });
    const m = createMedia({ type: "movie", metadata: { title: "Duo Film", runtimeMin: 90 } }).id;
    setSpaceItem(sp.id, m, "watchlist");
    addSlot({ spaceId: sp.id, weekday: new Date(`${DAY}T12:00:00Z`).getUTCDay(), startMin: 19 * 60, endMin: 22 * 60 });
    const b = getBriefing(db, NOON)!;
    expect(b.date).toBe(DAY);
    const cats = b.lines.map((l) => l.category);
    expect(cats).toEqual(expect.arrayContaining(["plan", "renewal", "together"]));
    expect(b.lines.find((l) => l.category === "together")!.text).toMatch(/Duo Film/);
    expect(b.sources.length).toBeGreaterThan(0);
    expect(count()).toBe(0);
    expect(getBriefing(openDatabase(":memory:"), NOON)).toBeNull();
  });

  it("rejects bad preferences", () => {
    expect(() => setNotifyPrefs({ quietStart: "25:00" })).toThrow();
    expect(() => setNotifyPrefs({ categories: ["spam" as never] })).toThrow();
    expect(() => setNotifyPrefs({ renewalDays: 0 })).toThrow();
    const { before, after } = setNotifyPrefs({ enabled: true, frequency: "weekly" });
    expect(before.enabled).toBe(false);
    expect(after).toMatchObject({ enabled: true, frequency: "weekly" });
  });
});
