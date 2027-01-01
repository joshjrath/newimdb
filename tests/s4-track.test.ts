import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia, getMediaDetail } from "@/lib/repo/media";
import { startRun, updateRun } from "@/lib/repo/eco/runs";
import { logSession } from "@/lib/repo/eco/sessions";
import { addUnits, unitsFor } from "@/lib/repo/eco/units";
import { createList } from "@/lib/repo/lists";
import { createFranchise } from "@/lib/repo/eco/franchises";
import { addEdition, addAccess } from "@/lib/repo/eco/works";
import { listGoals, setGoal } from "@/lib/repo/eco/prefs";
import { listRewatches } from "@/lib/repo/rewatches";
import { undoDelete } from "@/lib/repo/eco/exactDelete";
import * as games from "@/lib/s4/track/games";
import * as reading from "@/lib/s4/track/reading";
import * as coll from "@/lib/s4/track/collection";
import * as ch from "@/lib/s4/track/challenges";
import * as cap from "@/lib/s4/track/capture";
import { getHomeLayout, setHomeLayout, resetHomeLayout, DEFAULT_ORDER } from "@/lib/s4/track/homeLayout";
import { runAction } from "@/lib/eco/actions";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-s04-track-"));
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
const reviewOf = (id: number) => db.prepare(`SELECT rating, status, watched_on, body FROM review WHERE media_id = ?`).get(id) as { rating: number | null; status: string | null; watched_on: string | null; body: string | null };

describe("games", () => {
  it("keeps completion %, recorded time and achievements separate; never estimates playtime", () => {
    const g = createMedia({ type: "game", metadata: { title: "Fictional Skies" }, review: { rating: 4.5, status: "watching" } });
    const run = startRun(g.id, { startedOn: "2026-01-01" });
    updateRun(run.id, { percent: 80 });
    games.setRunDetail(run.id, { achievementsDone: 10, achievementsTotal: 40, mainStatus: "in_progress", optionalPercent: 25 });
    let s = games.gameSummary(g.id);
    expect(s.percent).toBe(80);
    expect(s.recordedMin).toBe(0); // 80% complete does NOT imply any playtime
    expect(s.achievements).toEqual({ done: 10, total: 40, source: "counts" });
    logSession(g.id, { durationMin: 95 });
    s = games.gameSummary(g.id);
    expect(s.recordedMin).toBe(95);
    expect(s.percent).toBe(80); // time never changes the percentage
    expect(reviewOf(g.id).rating).toBe(4.5);
  });

  it("tracks items, DLC separately, and ranks bosses by your own rating; undo restores exactly", () => {
    const g = createMedia({ type: "game", metadata: { title: "Fictional Depths" } });
    const items = games.addItems(g.id, [
      { kind: "boss", title: "The Warden" },
      { kind: "boss", title: "Ash Drake", spoiler: true },
      { kind: "dlc", title: "Frozen Isles", optional: true },
      { kind: "quest", title: "Main quest" },
    ]);
    const [warden, drake] = items.filter((i) => i.kind === "boss");
    games.updateItem(drake.id, { state: "done" });
    games.rateItem(warden.id, 3.5);
    games.rateItem(drake.id, 5, true);
    const rank = games.bossRanking({ mediaId: g.id });
    expect(rank.map((b) => b.title)).toEqual(["Ash Drake", "The Warden"]);
    expect(rank[0].spoiler).toBe(true);
    const s = games.gameSummary(g.id);
    expect(s.dlc).toEqual({ done: 0, total: 1 });
    expect(s.items.boss).toEqual({ done: 1, total: 2 });
    const { undoToken } = games.deleteItem(warden.id);
    expect(games.itemsFor(g.id).some((i) => i.id === warden.id)).toBe(false);
    undoDelete(db, undoToken!);
    const back = games.getItem(warden.id);
    expect(back.title).toBe("The Warden");
    expect(back.rating).toBe(3.5);
  });

  it("refuses game items on non-games and stale edits", () => {
    const b = createMedia({ type: "book", metadata: { title: "Not a game" } });
    expect(() => games.addItems(b.id, [{ kind: "boss", title: "x" }])).toThrow();
    const g = createMedia({ type: "game", metadata: { title: "G" } });
    const [it0] = games.addItems(g.id, [{ kind: "quest", title: "Q" }]);
    games.updateItem(it0.id, { title: "Q2" });
    expect(() => games.updateItem(it0.id, { title: "Q3" }, it0.updatedAt === games.getItem(it0.id).updatedAt ? "stale" : it0.updatedAt)).toThrow();
  });

  it("templates only choose what's shown first", () => {
    const g = createMedia({ type: "game", metadata: { title: "Roguey" } });
    expect(games.templateOf(g.id)).toBeNull();
    games.setTemplate(g.id, "roguelike");
    expect(games.templateOf(g.id)).toBe("roguelike");
    expect(games.templateKinds("roguelike")).toContain("boss");
  });
});

describe("reading & subtypes", () => {
  it("a subtype never changes the stored kind; listening minutes are recorded only", () => {
    const b = createMedia({ type: "book", metadata: { title: "Voices" } });
    reading.setSubtype(b.id, "audiobook");
    expect((db.prepare(`SELECT type FROM media WHERE id = ?`).get(b.id) as { type: string }).type).toBe("book");
    expect(() => reading.setSubtype(b.id, "webtoon")).toThrow();
    logSession(b.id, { durationMin: 30, listen: true });
    const s = reading.readingSummary(b.id);
    expect(s.listening).toBe(true);
    expect(s.listenMin).toBe(30);
    expect(s.readMin).toBe(0);
    const list = reading.listReading({ subtype: "audiobook" });
    expect(list.items.map((i) => i.title)).toEqual(["Voices"]);
  });

  it("lists units read in the finest tracked kind", () => {
    const m = createMedia({ type: "manga", metadata: { title: "Ink" } });
    addUnits(m.id, [{ kind: "chapter", number: "1" }, { kind: "chapter", number: "2" }, { kind: "volume", number: "1" }]);
    runAction("units.mark", { ids: [unitsFor(m.id).find((u) => u.kind === "chapter")!.id], patch: { state: "read" } });
    const row = reading.listReading({ kind: "manga" }).items[0];
    expect(row.units).toEqual({ kind: "chapter", read: 1, total: 2 });
  });
});

describe("collection room", () => {
  it("totals only recorded purchase prices, per currency; a second copy keeps one review", () => {
    const f = createMedia({ type: "movie", metadata: { title: "Shelf Film" }, review: { rating: 4, status: "completed", watchedOn: "2025-01-01" } });
    const ed = addEdition(f.id, { label: "4K Blu-ray", format: "physical" });
    coll.addOwned(f.id, { editionId: ed.id, priceCents: 2499, currency: "EUR", condition: "new", shelf: "Living room", collector: true });
    coll.addOwned(f.id, { platform: "Digital store" }); // no price recorded: never valued
    coll.addOwned(f.id, { wishlist: true, note: "Steelbook" });
    addAccess(f.id, { access: "subscription" });
    const t = coll.collectionTotals();
    expect(t.owned).toBe(2);
    expect(t.titles).toBe(1);
    expect(t.wishlist).toBe(1);
    expect(t.priced).toBe(1);
    expect(t.recordedSpend).toEqual([{ currency: "EUR", cents: 2499, copies: 1 }]);
    expect(coll.listCollection({ scope: "owned" }).items.every((i) => i.rating === 4)).toBe(true);
    expect(reviewOf(f.id).rating).toBe(4);
    expect(() => coll.addOwned(f.id, { priceCents: 100 })).toThrow(/currency/);
  });

  it("acquiring a wishlist entry keeps its record and never invents a purchase date", () => {
    const g = createMedia({ type: "game", metadata: { title: "Wanted" } });
    const w = coll.addOwned(g.id, { wishlist: true, note: "Collector's box" });
    const { after } = coll.acquire(w.id);
    expect(after.id).toBe(w.id);
    expect(after.wishlist).toBe(false);
    expect(after.acquiredOn).toBeNull();
    expect(after.note).toBe("Collector's box");
    const { before } = coll.updateOwned(w.id, { shelf: "Games", priceCents: 5999, currency: "GBP" });
    coll.restoreOwned(before);
    expect(coll.getOwned(w.id).priceCents).toBeNull();
  });
});

describe("challenges extend goals", () => {
  it("existing period goals are unchanged and still listed; challenges are separate", () => {
    const year = String(new Date().getFullYear());
    setGoal({ metric: "books", period: "year", periodKey: year, target: 12 });
    const before = listGoals();
    const l = createList({ name: "Noir marathon", mediaIds: [] });
    ch.createChallenge({ kind: "collection", title: "Finish noir", listId: l, everything: true });
    const after = listGoals();
    expect(after).toEqual(before);
    const { active } = ch.listChallenges();
    expect(active.map((c) => c.kind).sort()).toEqual(["collection", "metric"]);
    const row = db.prepare(`SELECT metric, period, period_key, target FROM goal WHERE kind = 'metric'`).get();
    expect(row).toEqual({ metric: "books", period: "year", period_key: year, target: 12 });
  });

  it("collection progress comes from your completions; the target follows the collection", () => {
    const a = createMedia({ type: "movie", metadata: { title: "N1" }, review: { status: "completed", watchedOn: "2026-02-01" } });
    const b = createMedia({ type: "movie", metadata: { title: "N2" } });
    const l = createList({ name: "Noir", mediaIds: [a.id, b.id] });
    const c = ch.createChallenge({ kind: "collection", title: "All noir", listId: l, everything: true });
    expect(c.current).toBe(1);
    expect(c.target).toBe(2);
    expect(c.reached).toBe(false);
    cap.captureLogMovie({ mediaId: b.id, watchedOn: "2026-02-03" });
    const c2 = ch.getChallenge(c.id);
    expect(c2.current).toBe(2);
    expect(c2.reached).toBe(true);
    expect(c2.status).toBe("active"); // never completed automatically
    expect(c2.counted.map((x) => x.title).sort()).toEqual(["N1", "N2"]);
    ch.setChallengeState(c.id, { completed: true });
    expect(ch.listChallenges().history.map((x) => x.id)).toContain(c.id);
  });

  it("dated kind challenges count only finishes inside the window; franchise challenges resolve by uid", () => {
    const g1 = createMedia({ type: "game", metadata: { title: "G1" }, review: { status: "completed" } });
    const r1 = startRun(g1.id, { startedOn: "2026-06-01" });
    updateRun(r1.id, { outcome: "finished", finishedOn: "2026-06-20" });
    const g2 = createMedia({ type: "game", metadata: { title: "G2" } });
    const r2 = startRun(g2.id, { startedOn: "2026-01-01" });
    updateRun(r2.id, { outcome: "finished", finishedOn: "2026-01-10" });
    const c = ch.createChallenge({ kind: "kind_count", title: "Summer games", mediaType: "game", target: 3, startsOn: "2026-06-01", endsOn: "2026-08-31" });
    expect(c.current).toBe(1);
    const f = createFranchise({ name: "Saga", mediaIds: [g1.id, g2.id] });
    const fc = ch.createChallenge({ kind: "franchise", title: "The whole saga", franchiseId: f.id, everything: true });
    expect(fc.target).toBe(2);
    expect(() => ch.createChallenge({ kind: "range", title: "x", metric: "books", target: 1 })).toThrow();
  });
});

describe("quick capture", () => {
  it("the same opId twice records one change", () => {
    const show = createMedia({ type: "tv", metadata: { title: "Cap Show" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 3 }] });
    const r1 = cap.captureNextEpisode({ mediaId: show.id, opId: "op-aaaa-0001", deviceId: "phone" });
    const r2 = cap.captureNextEpisode({ mediaId: show.id, opId: "op-aaaa-0001", deviceId: "phone" });
    expect(r1.status).toBe("applied");
    expect(r2.status).toBe("duplicate");
    const watched = getMediaDetail(show.id)!.segments[0].episodes.filter((e) => e.state === "watched");
    expect(watched.length).toBe(1);
    // Same opId with different arguments is rejected, not applied.
    expect(cap.captureNextEpisode({ mediaId: show.id, episodeId: watched[0].id + 1, opId: "op-aaaa-0001" }).status).toBe("rejected");
    // Moments too.
    cap.captureMoment({ mediaId: show.id, title: "The reveal", opId: "op-mom-0001" });
    cap.captureMoment({ mediaId: show.id, title: "The reveal", opId: "op-mom-0001" });
    expect((db.prepare(`SELECT COUNT(*) n FROM moment`).get() as { n: number }).n).toBe(1);
  });

  it("logging a film twice never overwrites the first watch", () => {
    const f = createMedia({ type: "movie", metadata: { title: "Twice" } });
    cap.captureLogMovie({ mediaId: f.id, watchedOn: "2026-03-01", rating: 4 });
    expect(reviewOf(f.id)).toMatchObject({ watched_on: "2026-03-01", rating: 4, status: "completed" });
    const r = cap.captureLogMovie({ mediaId: f.id, watchedOn: "2026-04-01", rating: 2 });
    expect((r.result as { first: boolean }).first).toBe(false);
    expect(reviewOf(f.id)).toMatchObject({ watched_on: "2026-03-01", rating: 4 });
    expect(listRewatches(f.id).length).toBe(1);
  });

  it("a rating changed elsewhere is a conflict, never last-write-wins", () => {
    const f = createMedia({ type: "movie", metadata: { title: "Rated" }, review: { rating: 3 } });
    const r = cap.captureRate({ mediaId: f.id, rating: 4, baseRating: 2.5, opId: "op-rate-0001" });
    expect(r.status).toBe("conflict");
    expect(reviewOf(f.id).rating).toBe(3);
    expect(cap.captureRate({ mediaId: f.id, rating: 4, baseRating: 3 }).status).toBe("applied");
    expect(reviewOf(f.id).rating).toBe(4);
  });

  it("watchlist leaves a title you're into alone; next unit, sessions and notes work", () => {
    const f = createMedia({ type: "movie", metadata: { title: "Seen" }, review: { status: "completed", rating: 5 } });
    cap.captureWatchlist({ mediaId: f.id });
    expect(reviewOf(f.id).status).toBe("completed");
    const m = createMedia({ type: "manga", metadata: { title: "Cap Manga" } });
    addUnits(m.id, [{ kind: "chapter", number: "1" }, { kind: "chapter", number: "2" }]);
    cap.captureNextUnit({ mediaId: m.id, opId: "op-unit-0001" });
    cap.captureNextUnit({ mediaId: m.id, opId: "op-unit-0001" });
    expect(unitsFor(m.id).filter((u) => u.state === "read").length).toBe(1);
    const g = createMedia({ type: "game", metadata: { title: "Cap Game" } });
    const st = cap.captureSession({ mediaId: g.id, op: "start" });
    expect(cap.captureSession({ mediaId: g.id, op: "start" }).result).toMatchObject({ alreadyRunning: true });
    cap.captureSession({ mediaId: g.id, op: "finish", sessionId: (st.result as { sessionId: number }).sessionId });
    expect(cap.captureSession({ mediaId: g.id, op: "finish" }).status).toBe("conflict");
    const n = cap.captureNote({ mediaId: g.id, text: "Remember the hidden door" });
    expect(n.status).toBe("applied");
    expect((db.prepare(`SELECT COUNT(*) n FROM wiki_link WHERE subject = 'media' AND subject_id = ?`).get(g.id) as { n: number }).n).toBe(1);
  });

  it("is reachable through the action registry with strict schemas", () => {
    const f = createMedia({ type: "movie", metadata: { title: "Via API" } });
    const r = runAction("capture.logMovie", { mediaId: f.id, rating: 4.5, opId: "op-api-00001" }) as { status: string };
    expect(r.status).toBe("applied");
    expect(() => runAction("capture.logMovie", { mediaId: f.id, extra: 1 })).toThrow();
    expect((runAction("capture.logMovie", { mediaId: f.id, rating: 4.5, opId: "op-api-00001" }) as { status: string }).status).toBe("duplicate");
  });
});

describe("home layout", () => {
  it("defaults, customises, ignores unknown keys and brings new sections back", () => {
    expect(getHomeLayout().order).toEqual(DEFAULT_ORDER);
    setHomeLayout({ order: ["together", "continue"], hidden: ["pulse"] });
    const l = getHomeLayout();
    expect(l.order[0]).toBe("together");
    expect(l.order).toHaveLength(DEFAULT_ORDER.length);
    expect(l.hidden).toEqual(["pulse"]);
    db.prepare(`UPDATE app_setting SET value = ? WHERE key = 'home.layout'`).run(JSON.stringify({ order: ["bogus", "recent"], hidden: ["bogus"] }));
    const o = getHomeLayout().order;
    expect(new Set(o)).toEqual(new Set(DEFAULT_ORDER));
    expect(o).toHaveLength(DEFAULT_ORDER.length);
    expect(getHomeLayout().hidden).toEqual([]);
    expect(() => setHomeLayout({ order: ["nope"], hidden: [] })).toThrow();
    expect(resetHomeLayout().customised).toBe(false);
  });
});
