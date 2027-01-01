import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia, updateMedia, getMedia, bulkUpdate } from "@/lib/repo/media";
import { addRewatch } from "@/lib/repo/rewatches";
import { setTopList } from "@/lib/repo/rankings";
import { addCharacter, updateCharacter } from "@/lib/repo/eco/ratings";
import { characterRating } from "@/lib/s4/depth/characters";
import { createCeremony, finalizeCeremony } from "@/lib/s4/depth/awards";
import { timeline, timelineEntries, coverage, rangeFor, stepAnchor } from "@/lib/s5/history/timeline";
import { comparePeriods, periodProfile, recordedRatings, tasteEvolution, thisTimeInPastYears } from "@/lib/s5/history/profile";
import { listSnapshots, maybeTakeMonthlySnapshot } from "@/lib/s5/history/snapshot";
import { recordHistory } from "@/lib/s5/history/record";
import { ACTIONS_S5_HISTORY } from "@/lib/intel/actions/s5-history";

/** Fictional library only. Checks the Time Machine never invents history and labels what it shows. */
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
  delete process.env.BACKGROUND_JOBS;
});
afterEach(() => {
  delete process.env.BACKGROUND_JOBS;
});

const film = (title: string, o: { rating?: number | null; watchedOn?: string | null; status?: string; genres?: string[] } = {}) =>
  createMedia({ type: "movie", metadata: { title, year: 2020, runtimeMin: 100, genres: o.genres ?? ["Drama"] } as never, review: { status: o.status ?? "completed", rating: o.rating ?? null, watchedOn: o.watchedOn ?? null } as never }).id;
const events = () => db.prepare(`SELECT kind, subject, subject_id AS sid, media_id AS mid, before_json AS b, after_json AS a, source, occurred_at AS at, note FROM history_event ORDER BY id`).all() as { kind: string; subject: string; sid: number; mid: number; b: string | null; a: string | null; source: string; at: string; note: string }[];

describe("Workflow B: complete a title, change its rating", () => {
  it("keeps the current rating exact and records each change at the real time, inventing nothing earlier", () => {
    const id = film("Harbour Lights", { status: "watching" });
    expect(events()).toHaveLength(0); // creating through the repo (e.g. an import) records nothing
    const t0 = new Date().toISOString();
    let m = getMedia(id)!;
    updateMedia(id, { version: m.version, review: { status: "completed", rating: 4 } as never });
    m = getMedia(id)!;
    updateMedia(id, { version: m.version, review: { rating: 4.5 } as never });
    const t1 = new Date().toISOString();
    expect(getMedia(id)!.review.rating).toBe(4.5);
    const ev = events();
    const ratings = ev.filter((e) => e.kind === "rating_changed");
    expect(ratings.map((e) => [JSON.parse(e.b!).rating, JSON.parse(e.a!).rating])).toEqual([[null, 4], [4, 4.5]]);
    expect(ev.some((e) => e.kind === "status_changed" && JSON.parse(e.a!).status === "completed")).toBe(true);
    expect(ev.some((e) => e.kind === "completed")).toBe(true);
    for (const e of ev) {
      expect(e.source).toBe("recorded");
      expect(e.at >= t0 && e.at <= t1).toBe(true); // nothing back-dated
    }
    // The Time Machine shows the change today, and nothing before.
    const today = new Date().toISOString().slice(0, 10);
    const es = timelineEntries({ range: { from: today, to: today, label: "today" }, cats: ["rating"] }, db);
    expect(es.some((e) => e.detail.includes("4★ → 4.5★") && e.basis === "recorded")).toBe(true);
    const before = timelineEntries({ range: { from: "2000-01-01", to: "2026-01-01", label: "past" } }, db);
    expect(before).toHaveLength(0);
  });

  it("an unchanged save records nothing; bulk status and favourites are recorded", () => {
    const id = film("Quiet Tide", { rating: 3 });
    const m = getMedia(id)!;
    updateMedia(id, { version: m.version, review: { rating: 3 } as never });
    expect(events()).toHaveLength(0);
    bulkUpdate([id], "set_status", { status: "dropped" });
    bulkUpdate([id], "feature", {});
    const kinds = events().map((e) => e.kind);
    expect(kinds).toContain("status_changed");
    expect(kinds).toContain("favourite_added");
  });
});

describe("prospective tracking in other write paths", () => {
  it("rewatch with a new rating, rank changes, characters and awards append history", () => {
    const a = film("North Line", { rating: 3, watchedOn: "2024-03-01" });
    const b = film("South Line", { rating: 4, watchedOn: "2024-04-01" });
    addRewatch(a, { watchedOn: "2026-05-01", rating: 4, updateRating: true } as never);
    expect(getMedia(a)!.review.rating).toBe(4);
    setTopList("movie", [a, b]);
    setTopList("movie", [b, a]);
    const c = addCharacter({ name: "Ilsa Moor", mediaId: a });
    updateCharacter(c.id, { favorite: true });
    characterRating(c.id, 4.5);
    const cer = createCeremony({ name: "Test Awards", year: 2026 } as never);
    finalizeCeremony((cer as { id: number }).id);
    const kinds = events().map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["rewatch_logged", "rating_changed", "rank_changed", "favourite_added", "character_rated", "award_finalized"]));
    const rank = events().filter((e) => e.kind === "rank_changed").map((e) => [JSON.parse(e.b!).position, JSON.parse(e.a!).position]);
    expect(rank).toEqual(expect.arrayContaining([[null, 1], [null, 2], [1, 2], [2, 1]]));
    // The rewatch's own rating is a rating recorded at that time.
    expect(recordedRatings(db).some((r) => r.mediaId === a && r.source === "rewatch" && r.day === "2026-05-01" && r.rating === 4)).toBe(true);
  });

  it("a history failure never blocks the real write", () => {
    const id = film("Resilient", { status: "watching" });
    db.exec(`DROP TABLE history_event`);
    const m = getMedia(id)!;
    expect(() => updateMedia(id, { version: m.version, review: { rating: 2.5 } as never })).not.toThrow();
    expect(getMedia(id)!.review.rating).toBe(2.5);
  });
});

describe("accuracy labels and coverage", () => {
  it("a 2022 watch shows as recorded on its date; its rating is labelled as of now, not back-dated", () => {
    const id = film("Old Harbour", { rating: 5, watchedOn: "2022-06-10" });
    const p = periodProfile({ from: "2022-06-01", to: "2022-06-30", label: "June 2022" }, db);
    const t = p.titles.find((x) => x.id === id)!;
    expect(t.currentRating).toBe(5);
    expect(t.recordedRatings).toEqual([]); // no rating was recorded in 2022
    expect(p.recorded.ratings).toHaveLength(0);
    const v = timeline({ zoom: "month", anchor: "2022-06-15" }, db);
    const e = v.days.flatMap((d) => d.entries).find((x) => x.mediaId === id)!;
    expect(e.day).toBe("2022-06-10");
    expect(e.basis).toBe("recorded");
    expect(coverage(db).earliestRecorded).toBe("2022-06-10");
    // Before the first record: not known.
    expect(timeline({ zoom: "year", anchor: "2019-01-01" }, db).total).toBe(0);
    expect(periodProfile({ from: "2022-01-01", to: "2022-12-31", label: "2022" }, db).notRecordedBefore).toBe("2022-06-10");
  });

  it("retrospective entries and later corrections are labelled, never shown as recorded", () => {
    const id = film("Lantern", { rating: 4, watchedOn: "2023-01-05" });
    recordHistory({ kind: "completed", subject: "media", subjectId: id, mediaId: id, occurredAt: "2019-08-01T12:00:00.000Z", source: "retrospective", note: "first saw it at a festival" });
    recordHistory({ kind: "rating_changed", subject: "media", subjectId: id, mediaId: id, before: { rating: 3 }, after: { rating: 4 }, occurredAt: "2023-02-01T12:00:00.000Z", source: "correction" });
    const es = timelineEntries({ range: null }, db);
    expect(es.find((e) => e.day === "2019-08-01")!.basis).toBe("retrospective");
    const corr = es.find((e) => e.day === "2023-02-01")!;
    expect(corr.basis).toBe("correction");
    expect(corr.labels).toContain("later correction");
  });

  it("memories written later about the past are retrospective; spoiler moments hide their title", () => {
    const id = film("Tidewater", { status: "watching" }); // not finished: a 'major' moment stays hidden
    db.prepare(`INSERT INTO memory (uid, title, body, kind, date_precision, on_day, created_at, updated_at) VALUES ('m1', 'Rainy cinema night', '', 'cinema', 'month', '2021-03-01', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`).run();
    db.prepare(`INSERT INTO moment (uid, media_id, title, spoiler, created_at, updated_at) VALUES ('mo1', ?, 'The twist reveal', 'major', '2024-01-02T10:00:00Z', '2024-01-02T10:00:00Z')`).run(id);
    const es = timelineEntries({ range: null }, db);
    const mem = es.find((e) => e.category === "memory")!;
    expect(mem.basis).toBe("retrospective");
    expect(mem.precision).toBe("month");
    const mo = es.find((e) => e.category === "moment")!;
    expect(JSON.stringify(mo)).not.toContain("twist");
    // Finished titles can't be spoiled: the same moment shows once the film is completed.
    db.prepare(`UPDATE review SET status = 'completed', watched_on = '2024-01-01' WHERE media_id = ?`).run(id);
    expect(JSON.stringify(timelineEntries({ range: null, cats: ["moment"] }, db))).toContain("twist");
  });

  it("episodes group per day, seasons complete on their last episode's date", () => {
    const m = createMedia({ type: "tv", metadata: { title: "Lighthouse", runtimeMin: 40 } as never, review: { status: "watching" } as never, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 3, episodes: [1, 2, 3].map((n) => ({ number: n, title: `E${n}`, airDate: null, overview: null, providerRef: null })) }] } as never);
    const eps = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
    const w = (id: number, at: string) => db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(id, at, at);
    w(eps[0], "2025-02-01T20:00:00Z");
    w(eps[1], "2025-02-01T21:00:00Z");
    w(eps[2], "2025-02-03T20:00:00Z");
    const es = timelineEntries({ range: { from: "2025-02-01", to: "2025-02-28", label: "Feb" } }, db);
    expect(es.find((e) => e.day === "2025-02-01" && e.category === "watched")!.count).toBe(2);
    const season = es.find((e) => e.category === "season")!;
    expect(season.day).toBe("2025-02-03");
    expect(season.basis).toBe("derived");
    expect(es.find((e) => e.category === "started")!.labels[0]).toMatch(/first recorded/);
  });
});

describe("drafts and tournaments (recorded by the play area)", () => {
  it("renders draft_completed and tournament_completed with links, once each", () => {
    const at = "2026-03-03T18:00:00.000Z";
    db.prepare(`INSERT INTO tournament (id, uid, name, status, created_at, updated_at, completed_at) VALUES (7, 't7', 'Best Rival', 'complete', ?, ?, ?)`).run(at, at, at);
    recordHistory({ kind: "tournament_completed", subject: "tournament", subjectId: 7, after: { name: "Best Rival" }, note: "Best Rival", occurredAt: at });
    recordHistory({ kind: "draft_completed", subject: "draft", subjectId: 99, after: { name: "Gone Draft" }, note: "Gone Draft", occurredAt: at });
    const es = timelineEntries({ range: { from: "2026-03-01", to: "2026-03-31", label: "March" }, cats: ["tournament"] }, db);
    const t = es.filter((e) => e.title === "Best Rival");
    expect(t).toHaveLength(1); // the tournament table and the history event don't double up
    expect(t[0].href).toBe("/arena/tournaments/7");
    const d = es.find((e) => e.title === "Gone Draft")!;
    expect(d.detail).toBe("Draft completed");
    expect(d.href).toBeUndefined(); // deleted: no dead link
    expect(d.labels).toContain("since deleted");
  });
});

describe("periods, evolution and comparisons", () => {
  it("compares two periods with the same rules and says when data is thin", () => {
    film("A1", { rating: 4, watchedOn: "2024-02-01", genres: ["Drama"] });
    film("A2", { rating: 3, watchedOn: "2024-03-01", genres: ["Comedy"] });
    film("B1", { rating: 5, watchedOn: "2025-02-01", genres: ["Horror"] });
    const cmp = comparePeriods({ from: "2024-01-01", to: "2024-12-31", label: "2024" }, { from: "2025-01-01", to: "2025-12-31", label: "2025" }, db);
    expect(cmp.a.titles.map((t) => t.title).sort()).toEqual(["A1", "A2"]);
    expect(cmp.b.titles.map((t) => t.title)).toEqual(["B1"]);
    expect(cmp.genreShifts.find((g) => g.genre === "Horror")!.delta).toBeGreaterThan(0);
    expect(cmp.notes.join(" ")).toMatch(/fewer than 5 titles/);
  });

  it("this time last year uses real dates; evolution reports coverage honestly", () => {
    const today = "2026-06-15";
    film("Summer Reel", { rating: 4, watchedOn: "2025-06-12" });
    film("Far Past", { rating: 4, watchedOn: "2023-01-01" });
    const past = thisTimeInPastYears(db, { today, years: 3 });
    expect(past[0].yearsAgo).toBe(1);
    expect(past[0].titles[0].title).toBe("Summer Reel");
    const evo = tasteEvolution(db, { today });
    expect(evo.coverageNote).toMatch(/start in 2023/);
    expect(evo.generosity.basis).toBe("current"); // nothing recorded over time, so it says so
  });

  it("zoom ranges and stepping", () => {
    expect(rangeFor("week", "2026-06-17")).toMatchObject({ from: "2026-06-15", to: "2026-06-21" });
    expect(rangeFor("month", "2026-02-10")).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
    expect(rangeFor("lifetime", "2026-02-10")).toBeNull();
    expect(stepAnchor("month", "2026-01-31", -1)).toBe("2025-12-01");
  });
});

describe("snapshots are prospective", () => {
  it("takes at most one per current month, never for the past, and respects BACKGROUND_JOBS=off", () => {
    film("Snap", { rating: 5, watchedOn: "2024-01-01" });
    process.env.BACKGROUND_JOBS = "off";
    expect(maybeTakeMonthlySnapshot(db).taken).toBe(false);
    delete process.env.BACKGROUND_JOBS;
    const r = maybeTakeMonthlySnapshot(db, { now: new Date("2026-06-10T12:00:00Z") });
    expect(r).toMatchObject({ taken: true, periodKey: "2026-06" });
    expect(maybeTakeMonthlySnapshot(db, { now: new Date("2026-06-20T12:00:00Z") }).taken).toBe(false);
    const s = listSnapshots(db);
    expect(s).toHaveLength(1);
    expect(s[0].data.topTitles[0].title).toBe("Snap");
    // Nothing earlier than the first snapshot exists.
    expect(db.prepare(`SELECT COUNT(*) n FROM taste_snapshot WHERE period_key < '2026-06'`).get()).toEqual({ n: 0 });
  });

  it("respects the data freeze when asked", () => {
    const prev = process.env.DATA_FREEZE;
    process.env.DATA_FREEZE = "on";
    expect(maybeTakeMonthlySnapshot(db, { respectFreeze: true }).reason).toBe("data freeze");
    if (prev === undefined) delete process.env.DATA_FREEZE;
    else process.env.DATA_FREEZE = prev;
  });
});

describe("actions", () => {
  it("validates strictly and retrospective notes are always labelled", () => {
    const id = film("Act", { rating: 4, watchedOn: "2024-01-01" });
    expect(() => ACTIONS_S5_HISTORY["history.timeline"].schema.parse({ zoom: "decade" })).toThrow();
    ACTIONS_S5_HISTORY["history.retrospective"].run(ACTIONS_S5_HISTORY["history.retrospective"].schema.parse({ mediaId: id, occurredOn: "2010-05-05", note: "childhood", kind: "started" }));
    expect(events().at(-1)!.source).toBe("retrospective");
    const v = ACTIONS_S5_HISTORY["history.timeline"].run({ zoom: "lifetime" }) as ReturnType<typeof timeline>;
    expect(v.days.flatMap((d) => d.entries).find((e) => e.day === "2010-05-05")!.basis).toBe("retrospective");
  });
});
