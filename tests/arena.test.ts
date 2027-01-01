import { beforeEach, describe, expect, it } from "vitest";
import type { DB } from "@/lib/db";
import { fit, pickPair, pWin, PRIOR_SD, tierFor, toRating, toUncertainty, type Match } from "@/lib/intel/arena/math";
import { applyConfirm, applyPreview, applyUndo, arenaHistory, arenaView, leaderboard, recordMatch, redoMatch, undoMatch } from "@/lib/intel/arena";
import { candidates } from "@/lib/intel/arena/entities";
import { createMedia } from "@/lib/repo/media";
import { getBoard } from "@/lib/repo/boards";
import { getSubjectBoard } from "@/lib/repo/eco/subjectBoards";
import { NOW, tasteDb, title } from "./tasteHelpers";

describe("arena maths", () => {
  it("no matches: everyone at 1500 ± 340", () => {
    const f = fit([1, 2, 3], []);
    expect([...f.theta.values()]).toEqual([0, 0, 0]);
    expect(toRating(0)).toBe(1500);
    expect(toUncertainty(PRIOR_SD)).toBe(340);
  });
  it("a consistent order is recovered; more evidence means less uncertainty", () => {
    const ms: Match[] = [];
    for (let k = 0; k < 3; k++) ms.push({ left: 1, right: 2, result: "left" }, { left: 2, right: 3, result: "left" }, { left: 1, right: 3, result: "left" });
    const f = fit([1, 2, 3], ms);
    expect(f.theta.get(1)!).toBeGreaterThan(f.theta.get(2)!);
    expect(f.theta.get(2)!).toBeGreaterThan(f.theta.get(3)!);
    // Prior keeps an undefeated item finite.
    expect(Number.isFinite(f.theta.get(1)!)).toBe(true);
    const one = fit([1, 2, 3], ms.slice(0, 3));
    expect(f.sd.get(1)!).toBeLessThan(one.sd.get(1)!);
    // Symmetry: the fit is centred (prior mean 0).
    expect(f.theta.get(2)!).toBeCloseTo(0, 6);
  });
  it("order of matches doesn't matter; ties pull together; skips are ignored", () => {
    const ms: Match[] = [{ left: 1, right: 2, result: "left" }, { left: 2, right: 3, result: "tie" }, { left: 3, right: 1, result: "right" }];
    const a = fit([1, 2, 3], ms);
    const b = fit([1, 2, 3], [...ms].reverse());
    for (const i of [1, 2, 3]) expect(a.theta.get(i)!).toBeCloseTo(b.theta.get(i)!, 8);
    const withSkip = fit([1, 2, 3], [...ms, { left: 1, right: 3, result: "skip" }]);
    for (const i of [1, 2, 3]) expect(withSkip.theta.get(i)!).toBeCloseTo(a.theta.get(i)!, 10);
    const tie = fit([1, 2], [{ left: 1, right: 2, result: "tie" }]);
    expect(tie.theta.get(1)!).toBeCloseTo(0, 10);
  });
  it("satisfies the MAP condition (gradient ≈ 0)", () => {
    const ms: Match[] = [{ left: 1, right: 2, result: "left" }, { left: 1, right: 2, result: "right" }, { left: 1, right: 2, result: "left" }, { left: 2, right: 3, result: "left" }];
    const f = fit([1, 2, 3], ms);
    const th = (i: number) => f.theta.get(i)!;
    for (const i of [1, 2, 3]) {
      let g = -th(i) / PRIOR_SD ** 2;
      for (const m of ms) {
        const s = m.result === "left" ? 1 : m.result === "right" ? 0 : 0.5;
        if (m.left === i) g += s - pWin(th(i), th(m.right));
        if (m.right === i) g += 1 - s - pWin(th(i), th(m.left));
      }
      expect(Math.abs(g)).toBeLessThan(1e-6);
    }
  });
  it("pair selection prefers uncompared items and close contests, avoids repeats and skips", () => {
    const ids = [1, 2, 3, 4];
    const hist: Match[] = [{ left: 1, right: 2, result: "left" }, { left: 1, right: 2, result: "left" }];
    const p = pickPair(ids, fit(ids, hist), hist)!;
    expect(new Set(p)).toEqual(new Set([3, 4]));
    const skipped: Match[] = [...hist, { left: 3, right: 4, result: "skip" }];
    const q = pickPair(ids, fit(ids, skipped), skipped)!;
    expect(new Set(q)).not.toEqual(new Set([3, 4]));
    expect(pickPair([1], fit([1], []), [])).toBeNull();
  });
  it("pair selection scales to large pools", () => {
    const ids = Array.from({ length: 3000 }, (_, i) => i + 1);
    const t = Date.now();
    const p = pickPair(ids, fit(ids, []), []);
    expect(p).not.toBeNull();
    expect(Date.now() - t).toBeLessThan(2000);
  });
  it("tiers by rank percentile", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((r) => tierFor(r, 10)).join("")).toBe("SAABBBCCDD");
    expect(tierFor(1, 1)).toBe("S");
    expect(tierFor(20, 20)).toBe("F");
  });
});

describe("arena: storage, undo, spoiler safety, apply", () => {
  let db: DB;
  let films: number[];
  beforeEach(() => {
    db = tasteDb();
    films = ["Alpha", "Bravo", "Charlie", "Delta"].map((t, i) => title(t, "movie", { rating: 3 + i * 0.5 }));
  });
  const vote = (l: number, r: number, result: "left" | "right" | "tie" | "skip" = "left") => recordMatch({ subject: "media", scope: "all", left: l, right: r, result }, db);

  it("only experienced titles are offered; planned ones aren't", () => {
    const plan = title("Unseen", "movie", {});
    const ids = candidates(db, "media", "all").map((e) => e.id);
    expect(ids).toEqual(expect.arrayContaining(films));
    expect(ids).not.toContain(plan);
    expect(() => vote(films[0], plan)).toThrow(/can't be compared/);
  });
  it("leaderboard follows the choices, not the star ratings", () => {
    // Alpha has the lowest stars but wins everything.
    for (const o of films.slice(1)) vote(films[0], o);
    vote(films[1], films[2]);
    const lb = leaderboard("media", "all", db);
    expect(lb[0]).toMatchObject({ entityId: films[0], rank: 1, wins: 3, losses: 0 });
    expect(lb[0].uncertainty).toBeGreaterThan(0);
    expect(lb.map((s) => s.rank)).toEqual([1, 2, 3, 4]);
  });
  it("undo removes a match from the ratings but keeps it in history; redo restores", () => {
    vote(films[3], films[0]);
    const before = leaderboard("media", "all", db);
    const m = vote(films[0], films[3]);
    expect(leaderboard("media", "all", db)).not.toEqual(before);
    expect(undoMatch({ subject: "media" }, db).id).toBe(m.id);
    expect(leaderboard("media", "all", db).map((s) => [s.entityId, s.rating])).toEqual(before.map((s) => [s.entityId, s.rating]));
    const h = arenaHistory("media", null, db);
    expect(h[0]).toMatchObject({ id: m.id, undone: true });
    redoMatch(m.id, db);
    expect(leaderboard("media", "all", db).find((s) => s.entityId === films[0])!.matches).toBe(2);
  });
  it("skip is stored, carries no rating, and the pair isn't offered straight back", () => {
    const v0 = arenaView("media", "all", db);
    const [l, r] = v0.pair!;
    recordMatch({ subject: "media", scope: "all", left: l.id, right: r.id, result: "skip" }, db);
    expect(leaderboard("media", "all", db)).toEqual([]);
    const v1 = arenaView("media", "all", db);
    expect(new Set([v1.pair![0].id, v1.pair![1].id])).not.toEqual(new Set([l.id, r.id]));
  });
  it("scopes filter the pool; matches count across scopes", () => {
    const show = title("Show", "tv", { rating: 4, status: "completed" });
    const show2 = title("Show 2", "tv", { rating: 4, status: "completed" });
    expect(candidates(db, "media", "kind:tv").map((e) => e.id).sort()).toEqual([show, show2].sort());
    recordMatch({ subject: "media", scope: "kind:movie", left: films[0], right: films[1], result: "left" }, db);
    expect(leaderboard("media", "all", db)[0].entityId).toBe(films[0]);
    expect(leaderboard("media", "kind:tv", db)).toEqual([]);
    expect(() => candidates(db, "media", "kind:nonsense")).toThrow();
  });
  it("movement compares with the standings before the last 10 comparisons", () => {
    for (let i = 0; i < 6; i++) vote(films[1], films[0]);
    for (let i = 0; i < 10; i++) vote(films[0], films[1]);
    const a = leaderboard("media", "all", db).find((s) => s.entityId === films[0])!;
    expect(a.movement).toBe(1);
  });
  it("episodes and seasons: only watched ones are offered (spoiler-safe)", () => {
    const m = createMedia({ type: "anime", metadata: { title: "Series" }, review: { status: "watching" }, segments: [1, 2].map((s) => ({ kind: "season" as const, label: `Season ${s}`, seasonNumber: s, courNumber: null, episodeCount: 2, episodes: [1, 2].map((n) => ({ number: n, title: `Twist ${s}.${n}`, airDate: null, overview: null, providerRef: null })) })) } as Parameters<typeof createMedia>[0]);
    const eps = db.prepare(`SELECT e.id, s.id AS sid FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY s.position, e.number`).all(m.id) as { id: number; sid: number }[];
    for (const e of eps.slice(0, 2)) db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(e.id, NOW, NOW);
    expect(candidates(db, "episode", "all").map((e) => e.label)).toEqual(["Twist 1.1", "Twist 1.2"]);
    expect(candidates(db, "segment", "all").map((e) => e.id)).toEqual([eps[0].sid]);
    db.prepare(`INSERT INTO arc (media_id, name, first_ep, last_ep, created_at) VALUES (?, 'Early arc', 1, 2, ?), (?, 'Late arc', 3, 4, ?)`).run(m.id, NOW, m.id, NOW);
    expect(candidates(db, "arc", "all").map((e) => e.label)).toEqual(["Early arc"]);
    // A character first seen later is hidden; one you rated yourself is shown.
    const c1 = (db.prepare(`INSERT INTO character (uid, name, created_at, updated_at) VALUES ('x1', 'Late Villain', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number }).id;
    const c2 = (db.prepare(`INSERT INTO character (uid, name, rating, created_at, updated_at) VALUES ('x2', 'Hero', 4, ?, ?) RETURNING id`).get(NOW, NOW) as { id: number }).id;
    const c3 = (db.prepare(`INSERT INTO character (uid, name, created_at, updated_at) VALUES ('x3', 'Early Friend', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number }).id;
    db.prepare(`INSERT INTO character_role (character_id, media_id, role, first_sort) VALUES (?, ?, 'antagonist', 4), (?, ?, 'protagonist', NULL), (?, ?, 'supporting', 1)`).run(c1, m.id, c2, m.id, c3, m.id);
    expect(candidates(db, "character", "all").map((e) => e.label).sort()).toEqual(["Early Friend", "Hero"]);
  });

  it("apply to a new board: preview → confirm → undo, ratings and other rankings untouched", () => {
    for (const o of films.slice(1)) vote(films[0], o);
    vote(films[1], films[2]);
    vote(films[2], films[3]);
    const ratings = db.prepare(`SELECT media_id, rating, status FROM review ORDER BY media_id`).all();
    const rankings = db.prepare(`SELECT * FROM ranking_item`).all();
    const matches = db.prepare(`SELECT * FROM arena_match`).all();
    const p = applyPreview({ subject: "media", scope: "all", mode: "tiers", boardId: null, name: "Arena films" }, db);
    expect(p.proposed.map((x) => x.id)).toEqual([films[0], films[1], films[2], films[3]]);
    expect(p.changes).toEqual({ added: 4, removed: 0, moved: 0 });
    // Preview writes nothing.
    expect((db.prepare(`SELECT COUNT(*) n FROM ranking_board`).get() as { n: number }).n).toBe(0);
    expect(() => applyConfirm({ subject: "media", scope: "all", mode: "tiers", boardId: null, name: "Arena films", fingerprint: "0000000000000000" }, db)).toThrow(/Preview again/);
    const r = applyConfirm({ subject: "media", scope: "all", mode: "tiers", boardId: null, name: "Arena films", fingerprint: p.fingerprint }, db);
    const b = getBoard(r.boardId, db);
    expect(b.tiers.S.map((x) => x.id)).toEqual([films[0]]);
    expect(db.prepare(`SELECT media_id, rating, status FROM review ORDER BY media_id`).all()).toEqual(ratings);
    expect(db.prepare(`SELECT * FROM ranking_item`).all()).toEqual(rankings);
    expect(db.prepare(`SELECT * FROM arena_match`).all()).toEqual(matches);
    applyUndo(r.undo, db);
    expect((db.prepare(`SELECT COUNT(*) n FROM ranking_board`).get() as { n: number }).n).toBe(0);
    expect(db.prepare(`SELECT media_id, rating, status FROM review ORDER BY media_id`).all()).toEqual(ratings);
  });
  it("apply to an existing board restores its exact previous contents on undo; a stale preview is refused", () => {
    vote(films[3], films[0]);
    const { id } = db.prepare(`INSERT INTO ranking_board (name, source, mode, created_at, updated_at) VALUES ('Mine', 'any', 'top', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number };
    db.prepare(`INSERT INTO board_top (board_id, media_id, position) VALUES (?, ?, 1), (?, ?, 2)`).run(id, films[1], id, films[2]);
    const p = applyPreview({ subject: "media", scope: "all", mode: "top", boardId: id }, db);
    expect(p.current.map((c) => c.id)).toEqual([films[1], films[2]]);
    expect(p.changes).toMatchObject({ added: 2, removed: 2 });
    vote(films[0], films[3]);
    expect(() => applyConfirm({ subject: "media", scope: "all", mode: "top", boardId: id, fingerprint: p.fingerprint }, db)).toThrow(/changed since the preview/);
    const p2 = applyPreview({ subject: "media", scope: "all", mode: "top", boardId: id }, db);
    const r = applyConfirm({ subject: "media", scope: "all", mode: "top", boardId: id, fingerprint: p2.fingerprint }, db);
    expect(getBoard(id, db).top.map((t) => t.id)).toEqual(p2.proposed.map((x) => x.id));
    applyUndo(r.undo, db);
    expect(getBoard(id, db).top.map((t) => t.id)).toEqual([films[1], films[2]]);
  });
  it("characters can go to a character board", () => {
    const m = title("Epic", "anime", { rating: 5, status: "completed" });
    const chars = ["Ann", "Ben", "Cy"].map((n, i) => (db.prepare(`INSERT INTO character (uid, name, created_at, updated_at) VALUES (?, ?, ?, ?) RETURNING id`).get(`k${i}`, n, NOW, NOW) as { id: number }).id);
    for (const c of chars) db.prepare(`INSERT INTO character_role (character_id, media_id, role) VALUES (?, ?, 'supporting')`).run(c, m);
    recordMatch({ subject: "character", scope: "all", left: chars[2], right: chars[0], result: "left" }, db);
    const p = applyPreview({ subject: "character", scope: "all", mode: "top", boardId: null, name: "Cast" }, db);
    const r = applyConfirm({ subject: "character", scope: "all", mode: "top", boardId: null, name: "Cast", fingerprint: p.fingerprint }, db);
    expect(getSubjectBoard(r.boardId, db).entries.map((e) => e.label)).toEqual(["Cy", "Ann"]);
  });
});
