import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { createSpace, markSharedEpisodes, setSharedRating, setSpaceItem } from "@/lib/repo/eco/spaces";
import { enqueue } from "@/lib/repo/eco/queue";
import { undoDelete } from "@/lib/repo/eco/exactDelete";
import { togetherInsight, type TogetherInsight } from "@/lib/intel/together";
import { addSlot, listSlots, nextSlot, removeSlot, weekdayOf } from "@/lib/intel/together/slots";
import { plan } from "@/lib/intel/planner";
import { ledger } from "@/lib/analytics/ledger";
import { todayIn } from "@/lib/analytics/time";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
const NOW = "2026-06-01T10:00:00.000Z";
function show(title: string, n: number) {
  const m = createMedia({
    type: "tv",
    metadata: { title, runtimeMin: 30 },
    review: { status: "watching" } as never,
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: null, airDate: null, overview: null, providerRef: null })) }],
  });
  const eps = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
  return { id: m.id, eps };
}
const personalWatched = (mediaId: number) => (db.prepare(`SELECT COUNT(*) n FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND a.state = 'watched'`).get(mediaId) as { n: number }).n;

describe("together: shared vs personal", () => {
  it("shared progress and personal progress stay independent", () => {
    const sp = createSpace({ name: "Couch", members: ["Robin"] });
    const s = show("Shared Show", 6);
    setSpaceItem(sp.id, s.id, "active");
    // Watched alone: 4 episodes personally, none together.
    for (const e of s.eps.slice(0, 4)) db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(e, NOW, NOW);
    let t = togetherInsight(sp.id) as TogetherInsight;
    expect(t.continueWatching[0].shared).toEqual({ done: 0, total: 6 });
    // The together plan starts from shared progress, not your solo progress.
    expect(plan("together", { spaceId: sp.id }).steps[0].what).toMatch(/E1/);
    expect(plan("tonight").steps[0].what).toMatch(/E5/);
    // Marking together WITHOUT syncing to personal leaves personal untouched.
    markSharedEpisodes(sp.id, [s.eps[0], s.eps[1]], true, { alsoPersonal: false });
    t = togetherInsight(sp.id) as TogetherInsight;
    expect(t.continueWatching[0].shared.done).toBe(2);
    expect(personalWatched(s.id)).toBe(4);
    // And shared marks never enter your personal ledger.
    expect(ledger(db).filter((e) => e.source === "episode").length).toBe(4);
  });

  it("never infers another person's taste; member ratings are labelled as entered by you", () => {
    const sp = createSpace({ name: "Club", members: ["Ari", "Sam"] });
    const a = createMedia({ type: "movie", metadata: { title: "Both Loved" } }).id;
    const b = createMedia({ type: "movie", metadata: { title: "Split" } }).id;
    const c = createMedia({ type: "movie", metadata: { title: "Only Watched" } }).id;
    for (const m of [a, b, c]) setSpaceItem(sp.id, m, "done");
    setSharedRating(sp.id, a, 4.5, "Ari");
    setSharedRating(sp.id, a, 4, "Sam");
    setSharedRating(sp.id, b, 5, "Ari");
    setSharedRating(sp.id, b, 2, "Sam");
    setSharedRating(sp.id, b, 3.5, "together");
    const t = togetherInsight(sp.id) as TogetherInsight;
    expect(t.mutual.map((m) => m.title)).toEqual(["Both Loved"]);
    expect(t.mutual[0].evidence.every((e) => e.text.includes("entered by you"))).toBe(true);
    expect(t.rankings.map((r) => [r.title, r.mean])).toEqual([["Both Loved", 4.25], ["Split", 3.5]]);
    // A title only watched together produces no preference at all.
    expect(JSON.stringify(t.mutual) + JSON.stringify(t.favourites)).not.toContain("Only Watched");
    expect(t.retrospectives).toHaveLength(3);
    expect(t.rules.join(" ")).toMatch(/never taken to mean/);
  });

  it("mutual interest from your own queue is explicit, and the space's plans stay in the space", () => {
    const sp = createSpace({ name: "Pair" });
    const m = createMedia({ type: "movie", metadata: { title: "Want It", runtimeMin: 90 } }).id;
    setSpaceItem(sp.id, m, "watchlist");
    enqueue(m, "normal");
    const t = togetherInsight(sp.id) as TogetherInsight;
    expect(t.mutual[0].evidence.map((e) => e.text)).toEqual(["Planned in this space", "Also on your own queue or plan-to list"]);
    expect(t.next!.steps[0]).toMatchObject({ kind: "together", spaceId: sp.id });
  });

  it("is unavailable for a missing space and empty for a new one", () => {
    expect(togetherInsight(999).state).toBe("unavailable");
    expect(togetherInsight(createSpace({ name: "New" }).id).state).toBe("empty");
  });
});

describe("together: availability slots", () => {
  it("adds, rejects overlaps, schedules the next session, and removes with undo", () => {
    const sp = createSpace({ name: "Evenings" });
    const today = todayIn("UTC");
    const wd = weekdayOf(today);
    addSlot({ spaceId: sp.id, weekday: wd, startMin: 19 * 60, endMin: 21 * 60 });
    expect(() => addSlot({ spaceId: sp.id, weekday: wd, startMin: 20 * 60, endMin: 22 * 60 })).toThrow(/overlaps/);
    expect(() => addSlot({ spaceId: sp.id, weekday: 9, startMin: 0, endMin: 10 })).toThrow();
    expect(() => addSlot({ spaceId: sp.id, weekday: 1, startMin: 100, endMin: 50 })).toThrow();
    expect(nextSlot(sp.id, today)).toMatchObject({ on: today });
    const s = show("Slot Show", 10);
    setSpaceItem(sp.id, s.id, "active");
    const p = plan("together", { spaceId: sp.id });
    expect(p.steps[0]).toMatchObject({ on: today, startTime: "19:00" });
    expect(p.totals.knownMin).toBeLessThanOrEqual(120);
    const r = removeSlot(listSlots(sp.id)[0].id);
    expect(listSlots(sp.id)).toEqual([]);
    undoDelete(db, r.undoToken!);
    expect(listSlots(sp.id)).toHaveLength(1);
  });
});
