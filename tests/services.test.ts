import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { saveService } from "@/lib/repo/eco/services";
import { addAccess } from "@/lib/repo/eco/works";
import { logSession } from "@/lib/repo/eco/sessions";
import { enqueue } from "@/lib/repo/eco/queue";
import { undoDelete } from "@/lib/repo/eco/exactDelete";
import { combine, listRates, removeRate, restoreRate, servicesInsight, setRate } from "@/lib/intel/services";
import { addDays, todayIn } from "@/lib/analytics/time";
import { ACTIONS } from "@/lib/eco/actions";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
const today = () => todayIn("UTC");
const movie = (title: string) => createMedia({ type: "movie", metadata: { title, runtimeMin: 100 } }).id;
const game = (title: string) => createMedia({ type: "game", metadata: { title } }).id;

describe("services: money", () => {
  it("never sums different currencies without a rate", () => {
    saveService({ name: "StreamA", category: "streaming", costCents: 1000, currency: "USD", billing: "monthly" });
    saveService({ name: "StreamB", category: "streaming", costCents: 1200, currency: "EUR", billing: "yearly" });
    saveService({ name: "Old", category: "streaming", costCents: 999, currency: "USD", billing: "monthly", status: "cancelled" });
    let s = servicesInsight();
    expect(s.monthly).toEqual([{ currency: "USD", cents: 1000 }, { currency: "EUR", cents: 100 }]);
    expect(s.annual).toEqual([{ currency: "USD", cents: 12000 }, { currency: "EUR", cents: 1200 }]);
    expect(s.combined).toBeNull();
    expect(s.missingRates.sort()).toEqual(["EUR", "USD"]);
    // A rate for only one of them still gives no total.
    setRate({ currency: "GBP", base: "USD", rate: 1.25 });
    s = servicesInsight();
    expect(s.combined).toBeNull();
    expect(s.missingRates).toEqual(["EUR"]);
    setRate({ currency: "EUR", base: "USD", rate: 1.1 });
    s = servicesInsight();
    expect(s.combined).toEqual({ currency: "USD", monthlyCents: 1110, annualCents: 13320 });
  });

  it("a service with no currency can never be combined", () => {
    expect(combine([{ currency: "USD", cents: 100 }, { currency: "—", cents: 50 }], [{ currency: "EUR", base: "USD", rate: 1.1, updatedAt: "" }])).toMatchObject({ cents: null, missing: ["—"] });
  });

  it("rates validate, share one base, and undo exactly", () => {
    expect(() => setRate({ currency: "usd", base: "USD", rate: 1 })).toThrow(/itself/);
    expect(() => setRate({ currency: "EUR", base: "USD", rate: 0 })).toThrow();
    const { before } = setRate({ currency: "EUR", base: "USD", rate: 1.1 });
    expect(before).toBeNull();
    expect(() => setRate({ currency: "JPY", base: "EUR", rate: 0.006 })).toThrow(/base/);
    const b2 = setRate({ currency: "EUR", base: "USD", rate: 1.2 }).before!;
    restoreRate("EUR", b2);
    expect(listRates()[0].rate).toBe(1.1);
    const r = removeRate("EUR");
    expect(listRates()).toEqual([]);
    undoDelete(db, r.undoToken!);
    expect(listRates()[0]).toMatchObject({ currency: "EUR", rate: 1.1 });
  });
});

describe("services: usage", () => {
  it("counts recorded time only through a valid single-service link, and cost per hour only then", () => {
    const a = saveService({ name: "PlayPass", category: "gaming", costCents: 1500, currency: "USD", billing: "monthly" });
    const b = saveService({ name: "OtherPass", category: "gaming", costCents: 900, currency: "USD", billing: "monthly" });
    const g1 = game("Linked Game");
    const g2 = game("Two Services");
    const g3 = game("Unlinked Game");
    addAccess(g1, { access: "subscription", serviceId: a.id });
    addAccess(g2, { access: "subscription", serviceId: a.id });
    addAccess(g2, { access: "subscription", serviceId: b.id });
    const at = (d: number) => `${addDays(today(), -d)}T20:00:00.000Z`;
    logSession(g1, { startedAt: at(3), endedAt: at(3), durationMin: 120 });
    logSession(g2, { startedAt: at(2), endedAt: at(2), durationMin: 60 });
    logSession(g3, { startedAt: at(2), endedAt: at(2), durationMin: 300 });
    logSession(g1, { startedAt: at(200), endedAt: at(200), durationMin: 600 }); // outside the window
    const s = servicesInsight();
    const da = s.details.find((d) => d.serviceId === a.id)!;
    const dbb = s.details.find((d) => d.serviceId === b.id)!;
    expect(da.recordedMin).toBe(120);
    expect(da.ambiguousTitles).toBe(1);
    expect(da.costPerHourCents).toBe(Math.round(((1500 * 90) / (365 / 12)) / 2));
    expect(dbb.recordedMin).toBe(0);
    expect(dbb.costPerHourCents).toBeNull();
    expect(dbb.note).toMatch(/Missing records ≠ unused/);
  });

  it("respects the access dates you recorded", () => {
    const a = saveService({ name: "Window", category: "streaming", costCents: 800, currency: "USD", billing: "monthly" });
    const m = game("Dated Access");
    addAccess(m, { access: "subscription", serviceId: a.id, since: addDays(today(), -1) });
    const at = `${addDays(today(), -5)}T20:00:00.000Z`;
    logSession(m, { startedAt: at, endedAt: at, durationMin: 100 });
    expect(servicesInsight().details[0].recordedMin).toBe(0);
  });

  it("lists queued titles available through a service, renewals, and only suggests", () => {
    const a = saveService({ name: "Flix", category: "streaming", costCents: 1000, currency: "USD", billing: "monthly", renewsOn: addDays(today(), 3) });
    saveService({ name: "Stale", category: "streaming", costCents: 500, currency: "USD", billing: "monthly", renewsOn: addDays(today(), -10) });
    const m = movie("Queued Film");
    enqueue(m, "up_next");
    addAccess(m, { access: "subscription", serviceId: a.id });
    const m2 = movie("Listed Film");
    enqueue(m2, "normal");
    db.prepare(`INSERT INTO availability (media_id, source, service_name, offer, region, url, verified_at) VALUES (?, 'tmdb', 'flix', 'flatrate', 'US', NULL, ?)`).run(m2, "2026-12-01T00:00:00Z");
    const s = servicesInsight();
    const d = s.details.find((x) => x.serviceId === a.id)!;
    expect(d.queuedTitles.map((q) => [q.title, q.via])).toEqual([["Queued Film", "access"], ["Listed Film", "availability"]]);
    expect(d.queuedTitles[1].verifiedAt).toBe("2026-12-01T00:00:00Z");
    expect(s.renewals.map((r) => r.name)).toEqual(["Flix"]);
    expect(s.staleRenewals.map((r) => r.name)).toEqual(["Stale"]);
    expect(s.suggestions.some((x) => /Flix renews in 3 days/.test(x.text) && /won't change anything/.test(x.text))).toBe(true);
    // No action anywhere cancels, renews or purchases.
    expect(Object.keys(ACTIONS).filter((k) => /cancel|renew|purchase|buy|subscribe/i.test(k))).toEqual([]);
  });

  it("is empty with no services", () => {
    expect(servicesInsight().state).toBe("empty");
  });
});
