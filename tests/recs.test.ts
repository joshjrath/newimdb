import { beforeEach, describe, expect, it } from "vitest";
import type { DB } from "@/lib/db";
import { REC_MODES } from "@/lib/intel/contracts";
import { recommend, featuresOf } from "@/lib/intel/recs";
import { giveFeedback, undoFeedback } from "@/lib/intel/recs/feedback";
import { setAdjustment } from "@/lib/intel/dna";
import { createMedia } from "@/lib/repo/media";
import { NOW, seedTaste, tasteDb, title } from "./tasteHelpers";

let db: DB;
beforeEach(() => {
  db = tasteDb();
  delete process.env.CATALOG_FIXTURES;
});
const keys = (mode: Parameters<typeof recommend>[0], opts = {}) => recommend(mode, opts, db).items.map((i) => i.title);

describe("recommendations: insufficient data", () => {
  it("empty library: every taste mode says insufficient, with no items", () => {
    for (const m of ["for-you", "hidden-gems", "something-different", "favorites"] as const) {
      const r = recommend(m, {}, db);
      expect(r.state).toBe("insufficient");
      expect(r.items).toEqual([]);
      expect(r.basis).toMatch(/Rate at least 5/);
    }
  });
  it("four ratings are not enough for For You; other modes still answer honestly", () => {
    ["A", "B", "C", "D"].forEach((t) => title(t, "movie", { rating: 4, genres: ["Drama"] }));
    title("Later", "movie", { genres: ["Drama"] });
    expect(recommend("for-you", {}, db).state).toBe("insufficient");
    expect(recommend("backlog", {}, db).state).toBe("ok");
    expect(recommend("together", {}, db).state).toBe("insufficient");
    expect(recommend("services", {}, db).state).toBe("empty");
  });
  it("every mode returns a valid result shape", () => {
    seedTaste(db);
    for (const m of REC_MODES) {
      const r = recommend(m, {}, db);
      expect(r.mode).toBe(m);
      expect(["ok", "insufficient", "empty", "unavailable"]).toContain(r.state);
      for (const it of r.items) expect(it.reasons.length).toBeGreaterThan(0);
    }
  });
});

describe("recommendations: ranking correctness", () => {
  it("For You ranks the Fantasy pick above Comedy above Horror, and explains why", () => {
    const ids = seedTaste(db);
    const r = recommend("for-you", {}, db);
    expect(r.state).toBe("ok");
    const order = r.items.map((i) => i.mediaId);
    // Horror (rated low) never outranks Fantasy (rated high); with nothing positive to say it isn't offered at all.
    if (order.includes(ids.ph)) expect(order.indexOf(ids.pf)).toBeLessThan(order.indexOf(ids.ph));
    const top = r.items[0];
    expect(top.mediaId).toBe(ids.pf);
    expect(top.origin).toBe("library");
    expect(top.reasons.some((x) => /Fantasy/.test(x.text) && /rated/.test(x.text))).toBe(true);
    // The evidence links to a real record.
    expect(top.reasons.find((x) => x.href)?.href).toMatch(/^\/watch\//);
  });
  it("never recommends something already experienced; deterministic", () => {
    const ids = seedTaste(db);
    const a = recommend("for-you", {}, db).items;
    expect(a.map((i) => i.mediaId)).not.toContain(ids.f1);
    expect(recommend("for-you", {}, db).items).toEqual(a);
  });
  it("a Horror pick carries a heads-up instead of hiding the negative", () => {
    const ids = seedTaste(db);
    const h = recommend("backlog", {}, db).items.find((i) => i.mediaId === ids.ph)!;
    expect(h.reasons.some((x) => /Heads-up/.test(x.text) && /Horror/.test(x.text))).toBe(true);
    expect(recommend("backlog", {}, db).items.at(-1)?.mediaId).toBe(ids.ph);
  });
  it("types filter and limit", () => {
    seedTaste(db);
    const r = recommend("backlog", { types: ["tv"], limit: 1 }, db);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].type).toBe("tv");
  });
  it("Short respects the time budget and labels how the length is known", () => {
    const ids = seedTaste(db);
    const r = recommend("short", { maxMinutes: 100 }, db);
    expect(r.items.map((i) => i.mediaId)).toContain(ids.pf);
    expect(r.items.every((i) => (i.commitment?.minutes ?? 0) <= 100)).toBe(true);
    expect(r.items.find((i) => i.mediaId === ids.pf)!.commitment).toMatchObject({ minutes: 100, basis: "verified" });
  });
  it("Finish Something orders by closeness to done and stays spoiler-safe", () => {
    seedTaste(db);
    const mk = (t: string, n: number, watched: number) => {
      const m = createMedia({ type: "anime", metadata: { title: t }, review: { status: "watching" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: `Secret twist ${i + 1}`, airDate: null, overview: null, providerRef: null })) }] } as Parameters<typeof createMedia>[0]);
      const eps = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
      eps.slice(0, watched).forEach((e) => db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(e, NOW, NOW));
      return m.id;
    };
    const near = mk("Nearly Done", 12, 11);
    const far = mk("Just Started", 12, 2);
    const r = recommend("finish-something", {}, db);
    const order = r.items.map((i) => i.mediaId);
    expect(order.indexOf(near)).toBeLessThan(order.indexOf(far));
    const item = r.items.find((i) => i.mediaId === near)!;
    expect(item.line).toBe("11 of 12 episodes done");
    expect(item.commitment?.label).toMatch(/left/);
    // Never names what's ahead.
    expect(JSON.stringify(r)).not.toMatch(/Secret twist/);
  });
});

describe("recommendations: spoiler safety and related works", () => {
  it("a sequel waits until you've finished what it follows", () => {
    seedTaste(db);
    const first = title("Saga Part One", "anime", { status: "watching", genres: ["Fantasy"] });
    const second = title("Saga Part Two", "anime", { genres: ["Fantasy", "Adventure"] });
    db.prepare(`INSERT INTO media_relation (from_media_id, to_media_id, relation, created_at) VALUES (?, ?, 'sequel', ?)`).run(first, second, NOW);
    expect(recommend("for-you", {}, db).items.map((i) => i.mediaId)).not.toContain(second);
    db.prepare(`UPDATE review SET status = 'completed', rating = 5 WHERE media_id = ?`).run(first);
    expect(recommend("for-you", {}, db).items.map((i) => i.mediaId)).toContain(second);
  });
  it("a catalogue continuation of an unfinished library anime is held back; of a finished one it says so", () => {
    seedTaste(db);
    const mine = title("Cat Show", "anime", { status: "watching", genres: ["Fantasy"] });
    const ins = db.prepare(`INSERT INTO anime_catalog (anilist_id, title, format, year, episodes, duration, score, popularity, genres, tags, studios, relations, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    ins.run(1, "Cat Show", "TV", 2020, 12, 24, 80, 5000, '["Fantasy"]', "[]", "[]", '[{"type":"SEQUEL","id":2}]', NOW);
    ins.run(2, "Cat Show II", "TV", 2022, 12, 24, 82, 4000, '["Fantasy","Adventure"]', '[{"name":"Big Reveal","rank":90,"spoiler":true}]', "[]", '[{"type":"PREQUEL","id":1}]', NOW);
    const r1 = recommend("for-you", { limit: 50 }, db);
    expect(r1.items.map((i) => i.title)).not.toContain("Cat Show II");
    // The library copy is never duplicated by its catalogue entry.
    expect(r1.items.filter((i) => i.title === "Cat Show")).toHaveLength(0);
    db.prepare(`UPDATE review SET status = 'completed', rating = 5 WHERE media_id = ?`).run(mine);
    const r2 = recommend("for-you", { limit: 50 }, db);
    const sequel = r2.items.find((i) => i.title === "Cat Show II")!;
    expect(sequel.origin).toBe("cached");
    expect(sequel.reasons[0].text).toMatch(/Continues Cat Show, which you finished and rated 5★/);
    // Spoiler-tagged catalogue tags are never used.
    expect(JSON.stringify(r2)).not.toMatch(/Big Reveal/);
    expect(r2.providers?.find((p) => p.name === "AniList catalogue")?.state).toBe("cached");
  });
  it("an adaptation in another format is related, never a duplicate", () => {
    seedTaste(db);
    const book = title("Glass Tower", "book", { rating: 5, genres: ["Fantasy"] });
    const film = title("Glass Tower", "movie", { genres: ["Fantasy"], runtimeMin: 120 });
    db.prepare(`INSERT INTO media_relation (from_media_id, to_media_id, relation, created_at) VALUES (?, ?, 'adaptation', ?)`).run(book, film, NOW);
    const r = recommend("for-you", {}, db);
    const f = r.items.find((i) => i.mediaId === film)!;
    expect(f).toBeTruthy();
    expect(f.reasons.some((x) => /adaptation of Glass Tower \(Book\)/.test(x.text))).toBe(true);
  });
  it("sample catalogue entries appear only with CATALOG_FIXTURES=1 and are labelled sample", () => {
    seedTaste(db);
    title("Puzzle Box", "game", { rating: 5, genres: ["Puzzle"] });
    title("Tile Mind", "game", { rating: 4.5, genres: ["Puzzle"] });
    expect(recommend("for-you", { limit: 100 }, db).items.some((i) => i.origin === "sample")).toBe(false);
    process.env.CATALOG_FIXTURES = "1";
    const r = recommend("for-you", { limit: 100 }, db);
    const s = r.items.filter((i) => i.origin === "sample");
    expect(s.length).toBeGreaterThan(0);
    for (const it of s) expect(it.reasons.some((x) => /not live/.test(x.text))).toBe(true);
    expect(r.providers?.some((p) => /Sample/.test(p.name))).toBe(true);
    delete process.env.CATALOG_FIXTURES;
  });
});

describe("recommendations: feedback changes results and is undoable", () => {
  it("not interested hides everywhere; undo brings it back", () => {
    const ids = seedTaste(db);
    const f = giveFeedback({ key: `media:${ids.pf}`, kind: "not_interested", mode: "for-you" }, db);
    expect(recommend("for-you", {}, db).items.map((i) => i.mediaId)).not.toContain(ids.pf);
    expect(recommend("backlog", {}, db).items.map((i) => i.mediaId)).not.toContain(ids.pf);
    undoFeedback(f.id, db);
    expect(recommend("for-you", {}, db).items[0].mediaId).toBe(ids.pf);
  });
  it("dismiss hides only in the mode it was dismissed from", () => {
    const ids = seedTaste(db);
    giveFeedback({ key: `media:${ids.pf}`, kind: "dismiss", mode: "for-you" }, db);
    expect(recommend("for-you", {}, db).items.map((i) => i.mediaId)).not.toContain(ids.pf);
    expect(recommend("backlog", {}, db).items.map((i) => i.mediaId)).toContain(ids.pf);
  });
  it("already experienced hides it without marking anything as watched", () => {
    const ids = seedTaste(db);
    const before = db.prepare(`SELECT * FROM review WHERE media_id = ?`).get(ids.pf);
    giveFeedback({ key: `media:${ids.pf}`, kind: "experienced" }, db);
    expect(recommend("for-you", {}, db).items.map((i) => i.mediaId)).not.toContain(ids.pf);
    expect(db.prepare(`SELECT * FROM review WHERE media_id = ?`).get(ids.pf)).toEqual(before);
  });
  it("interested lifts a pick and says so; save adds a reason", () => {
    const ids = seedTaste(db);
    const before = recommend("backlog", {}, db).items.find((i) => i.mediaId === ids.pc)!.score;
    giveFeedback({ key: `media:${ids.pc}`, kind: "interested" }, db);
    giveFeedback({ key: `media:${ids.pc}`, kind: "save" }, db);
    const after = recommend("backlog", {}, db).items;
    const it = after.find((i) => i.mediaId === ids.pc)!;
    expect(it.score).toBeCloseTo(before + 0.75, 5);
    expect(it.reasons.map((r) => r.text)).toEqual(expect.arrayContaining(["You said you're interested", "You saved this for later"]));
  });
  it("less like this pushes down similar titles, and undo restores the order", () => {
    const ids = seedTaste(db);
    const other = title("Crown of Ash", "movie", { genres: ["Fantasy", "Adventure"], runtimeMin: 90 });
    const base = recommend("for-you", { limit: 50 }, db).items.find((i) => i.mediaId === other)!.score;
    const f = giveFeedback({ key: `media:${ids.pf}`, kind: "less_like_this", features: featuresOf(`media:${ids.pf}`, db) }, db);
    const after = recommend("for-you", { limit: 50 }, db).items.find((i) => i.mediaId === other);
    expect(after ? after.score : -Infinity).toBeLessThan(base);
    undoFeedback(f.id, db);
    expect(recommend("for-you", { limit: 50 }, db).items.find((i) => i.mediaId === other)!.score).toBe(base);
  });
  it("feedback is stored against the stable uid, never the numeric id", () => {
    const ids = seedTaste(db);
    giveFeedback({ key: `media:${ids.pf}`, kind: "save" }, db);
    const row = db.prepare(`SELECT subject_key FROM rec_feedback`).get() as { subject_key: string };
    const uid = (db.prepare(`SELECT uid FROM media WHERE id = ?`).get(ids.pf) as { uid: string }).uid;
    expect(row.subject_key).toBe(`media:${uid}`);
  });
  it("DNA corrections steer recommendations without touching ratings", () => {
    const ids = seedTaste(db);
    const ratings = db.prepare(`SELECT media_id, rating FROM review ORDER BY media_id`).all();
    setAdjustment({ dimension: "genre", value: "fantasy", stance: "hide" }, db);
    expect(recommend("for-you", {}, db).items.map((i) => i.mediaId)).not.toContain(ids.pf);
    setAdjustment({ dimension: "genre", value: "fantasy", stance: null }, db);
    setAdjustment({ dimension: "genre", value: "comedy", stance: "more" }, db);
    const r = recommend("for-you", {}, db).items;
    expect(r.find((i) => i.mediaId === ids.pc)!.score).toBeGreaterThan(0);
    expect(db.prepare(`SELECT media_id, rating FROM review ORDER BY media_id`).all()).toEqual(ratings);
  });
});

describe("recommendations: together and services", () => {
  it("together uses shared spaces and explains", () => {
    const ids = seedTaste(db);
    const { id: sp } = db.prepare(`INSERT INTO space (uid, name, created_at, updated_at) VALUES ('s1', 'Couch', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number };
    db.prepare(`INSERT INTO space_item (space_id, media_id, list, position, added_at) VALUES (?, ?, 'watchlist', 1, ?)`).run(sp, ids.pc, NOW);
    const r = recommend("together", {}, db);
    expect(r.state).toBe("ok");
    expect(r.items[0].mediaId).toBe(ids.pc);
    expect(r.items[0].reasons[0].text).toMatch(/Couch/);
  });
  it("services lists only titles available on an active service", () => {
    const ids = seedTaste(db);
    const { id: s } = db.prepare(`INSERT INTO service (uid, name, category, status, created_at, updated_at) VALUES ('v1', 'StreamCo', 'streaming', 'active', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number };
    const { id: gone } = db.prepare(`INSERT INTO service (uid, name, category, status, created_at, updated_at) VALUES ('v2', 'OldFlix', 'streaming', 'cancelled', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number };
    db.prepare(`INSERT INTO media_access (uid, media_id, service_id, access, created_at) VALUES ('a1', ?, ?, 'subscription', ?)`).run(ids.pf, s, NOW);
    db.prepare(`INSERT INTO media_access (uid, media_id, service_id, access, created_at) VALUES ('a2', ?, ?, 'subscription', ?)`).run(ids.pc, gone, NOW);
    const r = recommend("services", {}, db);
    expect(r.items.map((i) => i.mediaId)).toEqual([ids.pf]);
    expect(r.items[0].reasons[0].text).toMatch(/StreamCo/);
  });
});
