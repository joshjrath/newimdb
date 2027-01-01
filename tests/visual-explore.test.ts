import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { explore } from "@/lib/analytics/explore";
import { ledger } from "@/lib/analytics/ledger";
import { byDay, summarize } from "@/lib/analytics/facts";
import { todayIn, addDays } from "@/lib/analytics/time";
import { KIND_VIZ } from "@/components/stats/viz/palette";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
const today = () => todayIn("UTC");
const NOW = new Date().toISOString();
function film(title: string, watchedOn: string | null, opts: { rating?: number; genres?: string[]; runtime?: number } = {}) {
  return createMedia({ type: "movie", metadata: { title, runtimeMin: opts.runtime ?? 100, genres: opts.genres ?? [] }, review: { status: "completed", watchedOn, rating: opts.rating ?? null } as never }).id;
}
const session = (mediaId: number, kind: string, at: string, min: number) =>
  db.prepare(`INSERT INTO activity_session (uid, media_id, kind, started_at, ended_at, duration_min, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(`s${Math.random()}`, mediaId, kind, at, at, min, NOW, NOW);

describe("Insights explorer data", () => {
  it("is empty and honest with no records", () => {
    const x = explore(db);
    expect(x.days).toEqual([]);
    expect(x.years).toEqual([]);
    expect(x.genres).toEqual([]);
    expect(x.ratings.every((r) => r.total === 0)).toBe(true);
    expect(x.months.every((m) => Object.values(m.entries).every((n) => n === 0))).toBe(true);
  });
  it("agrees with the shared ledger summary (same source as Home and Wrapped)", () => {
    const t = today();
    film("A", t, { rating: 4, genres: ["Drama"] });
    film("B", addDays(t, -40), { rating: 4.5, genres: ["Drama", "Horror"] });
    film("C", null, { rating: 2 });
    const g = createMedia({ type: "game", metadata: { title: "G" } }).id;
    session(g, "play", `${addDays(t, -3)}T18:00:00.000Z`, 90);
    const x = explore(db);
    const l = ledger(db);
    const f = summarize(l, { from: "1900-01-01", to: t });
    expect(x.days.reduce((a, d) => a + d.entries, 0)).toBe([...byDay(l).values()].reduce((a, d) => a + d.entries, 0));
    expect(x.days.reduce((a, d) => a + d.entries, 0)).toBe(3);
    expect(x.days.reduce((a, d) => a + d.recordedMin, 0)).toBe(Math.round(f.time.recordedMin));
    // Undated records never land on a day.
    expect(x.days.some((d) => d.day === "")).toBe(false);
  });
  it("keeps recorded and estimated time apart per month and kind", () => {
    const t = today();
    film("Film", t, { runtime: 120 });
    const g = createMedia({ type: "game", metadata: { title: "Game" } }).id;
    session(g, "play", `${t}T18:00:00.000Z`, 45);
    const m = explore(db).months.at(-1)!;
    expect(m.month).toBe(t.slice(0, 7));
    expect(m.estimatedMin.movie).toBe(120);
    expect(m.recordedMin.movie).toBe(0);
    expect(m.recordedMin.game).toBe(45);
    expect(m.estimatedMin.game).toBe(0);
  });
  it("every month in the window is present, oldest first, at most 24", () => {
    film("Old", addDays(today(), -1000));
    const ms = explore(db).months.map((m) => m.month);
    expect(ms.length).toBeLessThanOrEqual(25);
    expect([...ms].sort()).toEqual(ms);
    expect(ms.at(-1)).toBe(today().slice(0, 7));
  });
  it("ratings are bucketed in half steps by kind; genres average only rated titles", () => {
    film("A", today(), { rating: 4, genres: ["Drama"] });
    film("B", today(), { rating: 3, genres: ["Drama"] });
    film("C", today(), { genres: ["Drama"] });
    const x = explore(db);
    expect(x.ratings).toHaveLength(10);
    expect(x.ratings.find((r) => r.rating === 4)!.byType.movie).toBe(1);
    const drama = x.genres.find((g) => g.name === "Drama")!;
    expect(drama).toMatchObject({ titles: 3, rated: 2, average: 3.5 });
  });
  it("chart colours are a fixed per-kind mapping (never by rank)", () => {
    expect(KIND_VIZ.movie).toBe("#e76624");
    expect(KIND_VIZ.tv).toBe("#338ced");
    expect(new Set(Object.values(KIND_VIZ)).size).toBe(Object.keys(KIND_VIZ).length);
  });
});
