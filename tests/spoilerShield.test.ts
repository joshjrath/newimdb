import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { progressFor, shouldHide } from "@/lib/spoiler/shield";
import { addCharacter, isSpoilerFor } from "@/lib/repo/eco/ratings";

let db: DB;
const NOW = "2026-06-01T10:00:00.000Z";
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
function show(n: number, seasons = 1) {
  const m = createMedia({
    type: "anime",
    metadata: { title: "Show" },
    segments: Array.from({ length: seasons }, (_, s) => ({ kind: "season" as const, label: `Season ${s + 1}`, seasonNumber: s + 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: null, airDate: null, overview: null, providerRef: null })) })),
  });
  const eps = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY s.position, e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
  return { id: m.id, eps };
}
const mark = (id: number, state = "watched") => db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?,?,?,?)`).run(id, state, state === "watched" ? NOW : null, NOW);
function manga(chapters: number, opts: { continuity?: string | null; certain?: boolean } = {}) {
  const m = createMedia({ type: "manga", metadata: { title: "Manga" } });
  const ins = db.prepare(`INSERT INTO reading_unit (media_id, kind, number, sort_key, continuity, order_certain, created_at) VALUES (?, 'chapter', ?, ?, ?, ?, ?) RETURNING id`);
  const ids = Array.from({ length: chapters }, (_, i) => (ins.get(m.id, String(i + 1), i + 1, opts.continuity ?? null, opts.certain === false ? 0 : 1, NOW) as { id: number }).id);
  return { id: m.id, ids };
}
const read = (unitId: number) => db.prepare(`INSERT INTO reading_mark (unit_id, state, read_at, updated_at) VALUES (?, 'read', ?, ?)`).run(unitId, NOW, NOW);

describe("Spoiler Shield: contiguous progress", () => {
  it("out-of-order watching doesn't unlock the gap", () => {
    const s = show(12);
    [0, 1, 2].forEach((i) => mark(s.eps[i]));
    mark(s.eps[9]); // episode 10 watched early
    const p = progressFor([s.id]).get(s.id)!;
    expect(p).toMatchObject({ frontier: 3, furthest: 10, started: true });
    expect(shouldHide(p, 5, { shield: true }).hidden).toBe(true);
    expect(shouldHide(p, 3, { shield: true }).hidden).toBe(false);
  });
  it("skipped episodes count as passed; positions run across seasons", () => {
    const s = show(3, 2);
    mark(s.eps[0]);
    mark(s.eps[1], "skipped");
    mark(s.eps[2]);
    mark(s.eps[3]);
    expect(progressFor([s.id]).get(s.id)!.frontier).toBe(4);
  });
  it("reading ahead doesn't unlock skipped-over chapters; main continuity only", () => {
    const m = manga(10);
    [0, 1].forEach((i) => read(m.ids[i]));
    read(m.ids[7]);
    expect(progressFor([m.id]).get(m.id)).toMatchObject({ frontier: 2, furthest: 8 });
  });
  it("an adaptation never inherits the source's progress", () => {
    const src = manga(5);
    src.ids.forEach(read);
    const anime = show(5);
    const p = progressFor([src.id, anime.id]);
    expect(p.get(src.id)!.frontier).toBe(5);
    expect(p.get(anime.id)!.frontier).toBeNull();
    const c = addCharacter({ name: "Twist", mediaId: anime.id, role: "antagonist", firstSort: 4 });
    expect(isSpoilerFor(c, anime.id, p.get(anime.id))).toBe(true);
  });
  it("unknown first appearance: hidden on unfinished titles, protagonists included (Sprint 04)", () => {
    const s = show(4);
    mark(s.eps[0]);
    const p = progressFor([s.id]).get(s.id)!;
    const villain = addCharacter({ name: "V", mediaId: s.id, role: "antagonist" });
    const hero = addCharacter({ name: "H", mediaId: s.id, role: "protagonist" });
    expect(isSpoilerFor(villain, s.id, p)).toBe(true);
    expect(isSpoilerFor(hero, s.id, p)).toBe(true); // no role is assumed safe
    db.prepare(`INSERT INTO review (media_id, status, created_at, updated_at) VALUES (?, 'completed', ?, ?) ON CONFLICT(media_id) DO UPDATE SET status = 'completed'`).run(s.id, NOW, NOW);
    // Completed with gaps in your own episode ticks: not trusted (conservative).
    expect(isSpoilerFor(villain, s.id, progressFor([s.id]).get(s.id))).toBe(true);
    s.eps.slice(1).forEach((e) => mark(e));
    expect(isSpoilerFor(villain, s.id, progressFor([s.id]).get(s.id))).toBe(false);
    expect(isSpoilerFor(villain, s.id, p, false)).toBe(false);
  });
  it("uncertain reading order is reported and stays conservative beyond the frontier", () => {
    const m = manga(4, { certain: false });
    read(m.ids[0]);
    const p = progressFor([m.id]).get(m.id)!;
    expect(p.orderUncertain).toBe(true);
    expect(shouldHide(p, 2, { shield: true })).toEqual({ hidden: true, reason: "order-uncertain" });
  });
});
