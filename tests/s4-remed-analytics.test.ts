import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { createPlan } from "@/lib/repo/eco/plans";
import { logSession } from "@/lib/repo/eco/sessions";
import { ledger } from "@/lib/analytics/ledger";
import { summarize, timeSplit } from "@/lib/analytics/facts";
import { libraryTime } from "@/lib/analytics/timeSplit";
import { addDays, todayIn } from "@/lib/analytics/time";
import { homeData } from "@/lib/repo/home";
import { kindInsights } from "@/lib/repo/eco/insights";
import { wrapped } from "@/lib/intel/wrapped";
import { dnaDashboard } from "@/lib/intel/dna";
import { ask } from "@/lib/intel/assistant";
import { hours } from "@/lib/intel/assistant/library";

// Fictional library. One fixture, five surfaces, the same four kinds of time.
let db: DB;
const NOW = "2026-06-01T10:00:00.000Z";
let today: string;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
  today = todayIn("UTC");
  const film = createMedia({ type: "movie", metadata: { title: "Velvet Harbour", runtimeMin: 100 }, review: { status: "completed", rating: 4 } as never }).id;
  db.prepare(`UPDATE review SET watched_on = ? WHERE media_id = ?`).run(today, film);
  const show = createMedia({ type: "anime", metadata: { title: "Paper Moons", runtimeMin: 24 }, review: { status: "watching", rating: 3.5 } as never, segments: [{ kind: "season", label: "S1", seasonNumber: 1, courNumber: null, episodeCount: 2, episodes: [1, 2].map((n) => ({ number: n, title: null, airDate: null, overview: null, providerRef: null })) }] } as never).id;
  for (const e of db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ?`).pluck().all(show) as number[])
    db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(e, `${today}T12:00:00.000Z`, NOW);
  const game = createMedia({ type: "game", metadata: { title: "Lanternfall" }, review: { status: "watching", rating: 4.5 } as never }).id;
  logSession(game, { startedAt: `${today}T09:00:00.000Z`, durationMin: 75 });
  const manga = createMedia({ type: "manga", metadata: { title: "Ink Orchard" }, review: { status: "watching" } as never }).id;
  const u = (db.prepare(`INSERT INTO reading_unit (media_id, kind, number, sort_key, order_certain, created_at) VALUES (?, 'chapter', '1', 1, 1, ?) RETURNING id`).get(manga, NOW) as { id: number }).id;
  db.prepare(`INSERT INTO reading_mark (unit_id, state, read_at, updated_at) VALUES (?, 'read', ?, ?)`).run(u, `${today}T13:00:00.000Z`, NOW);
  createPlan({ mediaId: film, startsOn: addDays(today, 1), durationMin: 90, kind: "watch", note: "" } as never);
  createPlan({ mediaId: manga, startsOn: addDays(today, 1), kind: "read", note: "" } as never);
  createPlan({ mediaId: film, startsOn: addDays(today, -3), durationMin: 50, kind: "watch", note: "" } as never); // past: not "planned"
});

describe("one definition of time (Sprint 04)", () => {
  it("splits recorded, estimated, planned and unknown, never summing them", () => {
    const t = libraryTime();
    expect(t).toEqual({ recordedMin: 75, estimatedMin: 100 + 2 * 24, plannedMin: 90, plannedUntimed: 1, unknown: 1, doneMin: 75 + 148 });
    const f = summarize(ledger(db));
    expect(f.time).toMatchObject({ recordedMin: t.recordedMin, estimatedMin: t.estimatedMin, unknown: t.unknown });
  });

  it("Home, Insights, DNA, Wrapped and the Assistant agree for the same year", () => {
    const year = Number(today.slice(0, 4));
    const range = { from: `${year}-01-01`, to: `${year}-12-31` };
    const t = libraryTime(range);
    // Home
    const h = homeData().year;
    expect(h.hours).toBe(Math.round(t.estimatedMin / 60));
    expect(h.recordedHours).toBe(Math.round(t.recordedMin / 60));
    // Insights (per kind, summed)
    const k = kindInsights(range.from, range.to);
    expect(k.reduce((s, x) => s + x.time.recordedMin, 0)).toBe(t.recordedMin);
    expect(k.reduce((s, x) => s + x.time.estimatedMin, 0)).toBe(t.estimatedMin);
    // Wrapped
    const w = wrapped({ kind: "year", year });
    expect(w.time.recordedMin).toBe(t.recordedMin);
    expect(w.time.estimatedMin).toBe(t.estimatedMin);
    expect(w.facts.time.unknown).toBe(t.unknown);
    // DNA (evolution is recorded + estimated, labelled)
    const d = dnaDashboard().evolution.find((e) => e.year === String(year))!;
    expect(d.minutes).toBe(t.doneMin);
    // Assistant
    const a = ask(`How many hours did I watch in ${year}?`);
    const stat = (label: RegExp) => a.stats.find((s) => label.test(s.label))?.value;
    expect(a.intent).toBe("stats");
    expect(stat(/Screen time/)).toBe(hours(t.estimatedMin));
    expect(stat(/logged in sessions/)).toBe(hours(t.recordedMin));
    expect(stat(/no known length/)).toBe(String(t.unknown));
    expect(stat(/Planned/)).toBe(hours(t.plannedMin));
  });

  it("a period in the past has no planned time; undated records count only for lifetime", () => {
    const past = { from: "2000-01-01", to: "2000-12-31" };
    expect(libraryTime(past)).toMatchObject({ recordedMin: 0, estimatedMin: 0, plannedMin: 0, unknown: 0 });
    const e = ledger(db);
    const undated = [...e, { ...e[0], key: "x", day: null }];
    expect(timeSplit(undated).estimatedMin).toBe(libraryTime().estimatedMin + e[0].estimatedMin);
    expect(timeSplit(undated, { from: today, to: today }).estimatedMin).toBe(libraryTime({ from: today, to: today }).estimatedMin);
  });
});
