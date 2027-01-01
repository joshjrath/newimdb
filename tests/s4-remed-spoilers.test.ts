import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { progressFor } from "@/lib/spoiler/shield";
import { filterRevealed, isRevealed, rolesRevealed, roleRowsFor, charactersRevealed } from "@/lib/spoiler/guard";
import { redactSegments, redactSegmentsCounted, titleCharacters, titleMilestones } from "@/lib/spoiler/titlePanels";
import { addCharacter, getCharacter, setFirstAppearance } from "@/lib/repo/eco/ratings";
import { addMilestones } from "@/lib/repo/eco/milestones";
import { setSettings } from "@/lib/repo/eco/prefs";
import { runAction } from "@/lib/eco/actions";
import { getMediaDetail } from "@/lib/repo/media";

let db: DB;
const NOW = "2026-06-01T10:00:00.000Z";
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

type Ep = { number: number; title: string | null; airDate: string | null; overview: string | null; providerRef: null };
function show(n: number, opts: { air?: (i: number) => string | null; specials?: number; status?: string } = {}) {
  const eps = (k: number, air?: (i: number) => string | null): Ep[] => Array.from({ length: k }, (_, i) => ({ number: i + 1, title: `Ep ${i + 1} title`, airDate: air ? air(i) : null, overview: `Plot of ${i + 1}`, providerRef: null }));
  const segments = [
    { kind: "season" as const, label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: eps(n, opts.air) },
    ...(opts.specials ? [{ kind: "ova" as const, label: "OVA", seasonNumber: null, courNumber: null, episodeCount: opts.specials, episodes: eps(opts.specials) }] : []),
  ];
  const m = createMedia({ type: "anime", metadata: { title: "Show" }, segments, ...(opts.status ? { review: { status: opts.status } } : {}) } as Parameters<typeof createMedia>[0]);
  const rows = db.prepare(`SELECT e.id, s.kind FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY s.position, e.number`).all(m.id) as { id: number; kind: string }[];
  return { id: m.id, eps: rows.filter((r) => r.kind === "season").map((r) => r.id), specials: rows.filter((r) => r.kind !== "season").map((r) => r.id) };
}
const mark = (id: number) => db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(id, NOW, NOW);
const complete = (id: number) => db.prepare(`INSERT INTO review (media_id, status, created_at, updated_at) VALUES (?, 'completed', ?, ?) ON CONFLICT(media_id) DO UPDATE SET status = 'completed'`).run(id, NOW, NOW);
function manga(n: number, continuity: string | null = null, mediaId?: number) {
  const id = mediaId ?? createMedia({ type: "manga", metadata: { title: "Manga" } }).id;
  const ins = db.prepare(`INSERT INTO reading_unit (media_id, kind, number, sort_key, continuity, order_certain, created_at) VALUES (?, 'chapter', ?, ?, ?, 1, ?) RETURNING id`);
  return { id, ids: Array.from({ length: n }, (_, i) => (ins.get(id, String(i + 1), i + 1, continuity, NOW) as { id: number }).id) };
}
const read = (u: number) => db.prepare(`INSERT INTO reading_mark (unit_id, state, read_at, updated_at) VALUES (?, 'read', ?, ?)`).run(u, NOW, NOW);

describe("Sprint 04 spoiler remediation", () => {
  it("protagonists are not assumed safe: no position → hidden until the title is fully released and completed", () => {
    const s = show(4);
    mark(s.eps[0]);
    const hero = addCharacter({ name: "Main Hero", mediaId: s.id, role: "protagonist" });
    expect(titleCharacters(s.id).shown.map((c) => c.name)).not.toContain("Main Hero");
    expect(titleCharacters(s.id).hidden).toBe(1);
    complete(s.id);
    // Completed, but your own episode ticks stop at 1 of 4: contradictory progress stays hidden.
    expect(titleCharacters(s.id).hidden).toBe(1);
    s.eps.slice(1).forEach(mark);
    expect(titleCharacters(s.id).shown.map((c) => c.id)).toEqual([hero.id]);
  });

  it("an airing show marked completed does not reveal episodes dated in the future", () => {
    const s = show(4, { air: (i) => (i < 3 ? "2020-01-0" + (i + 1) : "2999-01-01") });
    s.eps.slice(0, 3).forEach(mark);
    complete(s.id);
    const p = progressFor([s.id]).get(s.id)!;
    expect(p.revealAll).toBe(false);
    expect(p.limit).toBe(3);
    const late = addCharacter({ name: "Future Rival", mediaId: s.id, role: "antagonist" });
    const early = addCharacter({ name: "Early Friend", mediaId: s.id, role: "supporting" });
    setFirstAppearance(late.id, s.id, { episodeId: s.eps[3] });
    setFirstAppearance(early.id, s.id, { episodeId: s.eps[2] });
    const names = titleCharacters(s.id).shown.map((c) => c.name);
    expect(names).toEqual(["Early Friend"]);
    expect(isRevealed({ mediaId: s.id, episodeId: s.eps[3] }, { shield: true })).toBe(false);
  });

  it("structured first appearance beats the legacy number; out-of-order watching doesn't unlock", () => {
    const s = show(10);
    [0, 1, 2].forEach((i) => mark(s.eps[i]));
    mark(s.eps[8]);
    const c = addCharacter({ name: "Twist", mediaId: s.id, role: "supporting", firstSort: 1 });
    expect(titleCharacters(s.id).shown).toHaveLength(1);
    setFirstAppearance(c.id, s.id, { episodeId: s.eps[7] });
    expect(titleCharacters(s.id).shown).toHaveLength(0);
    // The legacy value you typed is kept as it was.
    expect(getCharacter(c.id).appearances[0]).toMatchObject({ firstSort: 1, firstEpisodeId: s.eps[7] });
    expect(isRevealed({ mediaId: s.id, episodeId: s.eps[2] }, { shield: true })).toBe(true);
    expect(isRevealed({ mediaId: s.id, episodeId: s.eps[8] }, { shield: true })).toBe(false);
  });

  it("missing episode records: a legacy position past the known episodes stays hidden", () => {
    const s = show(5);
    s.eps.forEach(mark);
    const c = addCharacter({ name: "Later Arc", mediaId: s.id, role: "supporting", firstSort: 12 });
    expect(rolesRevealed([{ media_id: s.id, first_sort: 12 }], { shield: true })[0]).toBe(false);
    expect(titleCharacters(s.id).shown.map((x) => x.id)).not.toContain(c.id);
  });

  it("approximate first appearances need one step of margin", () => {
    const s = show(6);
    [0, 1, 2].forEach((i) => mark(s.eps[i]));
    expect(rolesRevealed([{ media_id: s.id, first_sort: 3, first_certainty: "approximate" }], { shield: true })[0]).toBe(false);
    expect(rolesRevealed([{ media_id: s.id, first_sort: 3, first_certainty: "exact" }], { shield: true })[0]).toBe(true);
  });

  it("specials outside the main run are revealed only once watched", () => {
    const s = show(3, { specials: 2 });
    s.eps.forEach(mark);
    expect(isRevealed({ mediaId: s.id, episodeId: s.specials[0] }, { shield: true })).toBe(false);
    mark(s.specials[0]);
    expect(isRevealed({ mediaId: s.id, episodeId: s.specials[0] }, { shield: true })).toBe(true);
  });

  it("separate progress per continuity and per adaptation", () => {
    const m = manga(5);
    const alt = manga(3, "Alternate", m.id);
    m.ids.forEach(read);
    const c = addCharacter({ name: "Alt Version", mediaId: m.id, role: "protagonist" });
    setFirstAppearance(c.id, m.id, { unitId: alt.ids[0], continuity: "Alternate" });
    expect(titleCharacters(m.id).shown).toHaveLength(0);
    read(alt.ids[0]);
    expect(titleCharacters(m.id).shown).toHaveLength(1);
    // The anime adaptation doesn't inherit the manga's progress.
    const anime = show(5);
    const d = addCharacter({ name: "Anime Twist", mediaId: anime.id, role: "antagonist", firstSort: 2 });
    expect(charactersRevealed([d.id], { shield: true }).get(d.id)).toBe(false);
    const roles = roleRowsFor([{ characterId: d.id, mediaId: anime.id }]);
    expect(roles.get(`${d.id}:${anime.id}`)!.first_sort).toBe(2);
  });

  it("title page data omits withheld characters entirely; reveal is explicit and writes nothing", () => {
    const s = show(4);
    mark(s.eps[0]);
    const v = addCharacter({ name: "Secret Villain", mediaId: s.id, role: "antagonist", firstSort: 4, description: "Is the hero's father", imageUrl: "https://example.test/v.png" });
    const payload = JSON.stringify(titleCharacters(s.id));
    expect(payload).not.toContain("Secret Villain");
    expect(payload).not.toContain("father");
    expect(payload).not.toContain("v.png");
    const before = db.prepare(`SELECT COUNT(*) n FROM audit_event`).get();
    const r = runAction("spoiler.reveal", { mediaId: s.id, kind: "characters" }) as { characters: { id: number; name: string }[] };
    expect(r.characters.map((c) => c.id)).toEqual([v.id]);
    expect(db.prepare(`SELECT COUNT(*) n FROM audit_event`).get()).toEqual(before);
  });

  it("milestone titles are withheld until done or revealed", () => {
    const g = createMedia({ type: "game", metadata: { title: "Game" } });
    addMilestones(g.id, [{ kind: "milestone", title: "The king betrays you", spoiler: true }, { kind: "milestone", title: "Reach the capital" }]);
    const t = titleMilestones(g.id);
    expect(JSON.stringify(t)).not.toContain("betrays");
    expect(t.hidden).toBe(1);
    expect(t.items.find((m) => m.masked)).toMatchObject({ title: "", masked: true });
    const r = runAction("spoiler.reveal", { mediaId: g.id, kind: "milestones" }) as { milestones: { title: string }[] };
    expect(r.milestones.map((m) => m.title)).toEqual(["The king betrays you"]);
  });

  it("episode titles and plot beyond your progress are not sent; reveal is on request; shield off sends all", () => {
    const s = show(5);
    mark(s.eps[0]);
    const segs = getMediaDetail(s.id, db, { overview: true })!.segments;
    const c = redactSegmentsCounted(s.id, segs);
    const red = c.segments[0].episodes;
    expect(red.map((e) => e.overview)).toEqual(["Plot of 1", null, null, null, null]);
    expect(red.map((e) => e.title)).toEqual(["Ep 1 title", null, null, null, null]);
    expect(c.hidden).toBe(4);
    expect(JSON.stringify(c.segments)).not.toContain("Ep 5 title");
    const before = (db.prepare(`SELECT COUNT(*) n FROM audit_event`).get() as { n: number }).n;
    const r = runAction("spoiler.revealEpisodes", { mediaId: s.id }) as { episodes: { id: number; title: string }[] };
    expect(r.episodes.map((e) => e.title)).toEqual(["Ep 2 title", "Ep 3 title", "Ep 4 title", "Ep 5 title"]);
    expect((db.prepare(`SELECT COUNT(*) n FROM audit_event`).get() as { n: number }).n).toBe(before);
    // Out-of-order: watching episode 4 alone reveals episode 4 only.
    mark(s.eps[3]);
    expect(redactSegments(s.id, getMediaDetail(s.id, db, { overview: true })!.segments)[0].episodes.map((e) => e.title)).toEqual(["Ep 1 title", null, null, "Ep 4 title", null]);
    setSettings({ spoilerShield: false });
    expect(redactSegments(s.id, segs)[0].episodes[4].overview).toBe("Plot of 5");
    // The database is untouched.
    expect(db.prepare(`SELECT overview FROM episode WHERE id = ?`).get(s.eps[4])).toEqual({ overview: "Plot of 5" });
  });

  it("filterRevealed drops unknown positions unless told they carry no spoiler", () => {
    const s = show(3);
    mark(s.eps[0]);
    const items = [{ e: s.eps[0] }, { e: s.eps[2] }, { e: null }];
    const toRef = (x: { e: number | null }) => (x.e ? { mediaId: s.id, episodeId: x.e } : null);
    expect(filterRevealed(items, toRef, { shield: true })).toEqual([{ e: s.eps[0] }]);
    expect(filterRevealed(items, toRef, { shield: true, noSpoilerWithoutPosition: true })).toEqual([{ e: s.eps[0] }, { e: null }]);
  });

  it("a structured first appearance must belong to the same title", () => {
    const a = show(2);
    const b = show(2);
    const c = addCharacter({ name: "X", mediaId: a.id });
    expect(() => setFirstAppearance(c.id, a.id, { episodeId: b.eps[0] })).toThrow(/another title/);
  });

  it("NULL continuity (existing data) is the main continuity, same as 'main'", () => {
    const m = manga(4); // continuity NULL, like every existing reading_unit
    // Newer rows may say 'main' explicitly (chapters 5–6).
    const insMain = db.prepare(`INSERT INTO reading_unit (media_id, kind, number, sort_key, continuity, order_certain, created_at) VALUES (?, 'chapter', ?, ?, 'main', 1, ?) RETURNING id`);
    const more = { ids: [5, 6].map((n) => (insMain.get(m.id, String(n), n, NOW) as { id: number }).id) };
    read(m.ids[0]);
    read(m.ids[1]);
    const p = progressFor([m.id], db).get(m.id)!;
    expect(Object.keys(p.continuities)).toEqual(["main"]);
    expect(p.frontier).toBe(2);
    expect(isRevealed({ mediaId: m.id, unitId: m.ids[1] })).toBe(true);
    expect(isRevealed({ mediaId: m.id, unitId: m.ids[2] })).toBe(false);
    // A PositionRef that says continuity null / '' / 'main' resolves the same way.
    for (const c of [null, "", "main"]) expect(isRevealed({ mediaId: m.id, unitId: m.ids[1], continuity: c } as never)).toBe(true);
    expect(isRevealed({ mediaId: m.id, unitId: more.ids[1] })).toBe(false);
  });
});
