import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { addCharacter, setFirstAppearance, updateCharacter } from "@/lib/repo/eco/ratings";
import { progressFor } from "@/lib/spoiler/shield";
import { isRevealed, positionsRevealed } from "@/lib/spoiler/guard";
import { getSpoilerPrefs, setSpoilerPrefs, setTreatAsFinished, SPOILER_PREF_DEFAULTS } from "@/lib/spoiler/prefs";
import { titleSpoilerStatus } from "@/lib/spoiler/titleStatus";
import { charactersMissingBoundaries } from "@/lib/spoiler/boundaries";
import { characterVisibility } from "@/lib/s4/depth/reveal";
import { candidates } from "@/lib/intel/arena/entities";
import { runAction } from "@/lib/eco/actions";

// ALL DATA IS FICTIONAL.
let db: DB;
const NOW = "2026-06-01T10:00:00.000Z";
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

function show(n: number, title = "Fictional Orbit") {
  const eps = Array.from({ length: n }, (_, i) => ({ number: i + 1, title: `Secret ${i + 1}`, airDate: null, overview: null, providerRef: null }));
  const m = createMedia({ type: "anime", metadata: { title }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: eps }] } as Parameters<typeof createMedia>[0]);
  const ids = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((r) => r.id);
  return { id: m.id, eps: ids };
}
function manga(n: number, title = "Fictional Scroll") {
  const id = createMedia({ type: "manga", metadata: { title } }).id;
  const ins = db.prepare(`INSERT INTO reading_unit (media_id, kind, number, sort_key, order_certain, created_at) VALUES (?, 'chapter', ?, ?, 1, ?) RETURNING id`);
  return { id, ids: Array.from({ length: n }, (_, i) => (ins.get(id, String(i + 1), i + 1, NOW) as { id: number }).id) };
}
const mark = (id: number) => db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(id, NOW, NOW);
const read = (u: number) => db.prepare(`INSERT INTO reading_mark (unit_id, state, read_at, updated_at) VALUES (?, 'read', ?, ?)`).run(u, NOW, NOW);
const complete = (id: number) => db.prepare(`INSERT INTO review (media_id, status, created_at, updated_at) VALUES (?, 'completed', ?, ?) ON CONFLICT(media_id) DO UPDATE SET status = 'completed'`).run(id, NOW, NOW);
const watching = (id: number) => db.prepare(`UPDATE review SET status = 'watching' WHERE media_id = ?`).run(id);
const map = (anime: number, ep: number, src: number, from: number, to: number, precision: string) =>
  db.prepare(`INSERT INTO adaptation_map (uid, media_id, episode_id, source_media_id, from_unit_id, to_unit_id, precision, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?, 'user', ?, ?)`).run(`m${anime}-${ep}-${precision}-${Math.random()}`, anime, ep, src, from, to, precision, NOW, NOW);
const counts = () => ({
  marks: (db.prepare(`SELECT COUNT(*) FROM episode_assessment`).pluck().get() as number),
  reads: (db.prepare(`SELECT COUNT(*) FROM reading_mark`).pluck().get() as number),
  logs: (db.prepare(`SELECT COUNT(*) FROM watch_log`).pluck().get() as number),
});

describe("preferences keep Sprint 04 behaviour by default", () => {
  it("defaults: known characters shown, adaptations don't share progress, no finished overrides", () => {
    expect(getSpoilerPrefs()).toEqual(SPOILER_PREF_DEFAULTS);
    expect(SPOILER_PREF_DEFAULTS).toEqual({ showKnownCharacters: true, adaptationReveal: false, finishedTitles: [] });
  });
  it("preferences round-trip through app_setting and ignore junk", () => {
    setSpoilerPrefs({ showKnownCharacters: false, adaptationReveal: true });
    expect(getSpoilerPrefs()).toMatchObject({ showKnownCharacters: false, adaptationReveal: true });
    db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES ('spoiler.finishedTitles', '["x", 3, -1, 3]', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(NOW);
    expect(getSpoilerPrefs().finishedTitles).toEqual([3]);
  });
});

describe("completed series with incomplete episode history", () => {
  it("default: completed with gaps only counts the contiguous run (Sprint 04 rule)", () => {
    const s = show(6);
    mark(s.eps[0]);
    complete(s.id);
    const p = progressFor([s.id]).get(s.id)!;
    expect(p.completionUnverified).toBe(true);
    expect(isRevealed({ mediaId: s.id, episodeId: s.eps[3] }, { shield: true })).toBe(false);
    const st = titleSpoilerStatus(s.id);
    expect(st.canTreatAsFinished).toBe(true);
    expect(st.explanation).toMatch(/stop at 1 of 6/);
  });

  it("'I finished this' reveals every released episode without marking anything watched", () => {
    const s = show(6);
    mark(s.eps[0]);
    complete(s.id);
    const before = counts();
    const r = runAction("ux.spoiler.treatFinished", { mediaId: s.id, on: true }) as { status: { treatedAsFinished: boolean; revealAll: boolean } };
    expect(r.status.treatedAsFinished).toBe(true);
    expect(r.status.revealAll).toBe(true);
    expect(isRevealed({ mediaId: s.id, episodeId: s.eps[5] }, { shield: true })).toBe(true);
    const hero = addCharacter({ name: "Fictional Late Arrival", mediaId: s.id, role: "supporting" });
    setFirstAppearance(hero.id, s.id, { episodeId: s.eps[5] });
    expect(characterVisibility([hero.id], db, true).get(hero.id)!.visible).toBe(true);
    // a spoiler setting only: no marks, no reads, no watch dates were created
    expect(counts()).toEqual(before);
    // pauses while the title is no longer completed (rewatching) and resumes when completed again
    watching(s.id);
    expect(isRevealed({ mediaId: s.id, episodeId: s.eps[5] }, { shield: true })).toBe(false);
    complete(s.id);
    expect(isRevealed({ mediaId: s.id, episodeId: s.eps[5] }, { shield: true })).toBe(true);
    // undo
    runAction("ux.spoiler.treatFinished", { mediaId: s.id, on: false });
    expect(isRevealed({ mediaId: s.id, episodeId: s.eps[5] }, { shield: true })).toBe(false);
  });

  it("can only be set on a completed title", () => {
    const s = show(3);
    expect(() => setTreatAsFinished(s.id, true)).toThrow(/completed first/);
    expect(getSpoilerPrefs().finishedTitles).toEqual([]);
  });

  it("future-dated episodes stay hidden even when treated as finished", () => {
    const eps = Array.from({ length: 4 }, (_, i) => ({ number: i + 1, title: `T${i}`, airDate: i < 2 ? "2020-01-01" : "2999-01-01", overview: null, providerRef: null }));
    const m = createMedia({ type: "tv", metadata: { title: "Fictional Airing" }, segments: [{ kind: "season", label: "S1", seasonNumber: 1, courNumber: null, episodeCount: 4, episodes: eps }] } as Parameters<typeof createMedia>[0]);
    const ids = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((r) => r.id);
    complete(m.id);
    setTreatAsFinished(m.id, true);
    expect(isRevealed({ mediaId: m.id, episodeId: ids[1] }, { shield: true })).toBe(true);
    expect(isRevealed({ mediaId: m.id, episodeId: ids[2] }, { shield: true })).toBe(false);
  });
});

describe("characters you rated or favourited before their first appearance", () => {
  function setup() {
    const s = show(6);
    mark(s.eps[0]);
    const c = addCharacter({ name: "Fictional Rival Vesper", mediaId: s.id, role: "antagonist" });
    setFirstAppearance(c.id, s.id, { episodeId: s.eps[4] });
    updateCharacter(c.id, { rating: 4 });
    return { s, c };
  }
  it("default shows them (Sprint 04 behaviour)", () => {
    const { s, c } = setup();
    expect(characterVisibility([c.id], db, true).get(c.id)!.visible).toBe(true);
    expect(candidates(db, "character", `media:${s.id}`).some((e) => e.id === c.id)).toBe(true);
  });
  it("the preference hides them like anyone else, in depth and in the Arena", () => {
    const { s, c } = setup();
    runAction("ux.spoiler.setPrefs", { showKnownCharacters: false });
    expect(characterVisibility([c.id], db, true).get(c.id)!.visible).toBe(false);
    expect(candidates(db, "character", `media:${s.id}`).some((e) => e.id === c.id)).toBe(false);
    // the shield off still shows everything
    expect(characterVisibility([c.id], db, false).get(c.id)!.visible).toBe(true);
  });
});

describe("adaptation-aware reveal (exact / your own mappings only)", () => {
  function pair() {
    const a = show(4, "Fictional Anime Adaptation");
    const m = manga(8, "Fictional Source Manga");
    return { a, m };
  }
  it("off by default: anime progress never reveals manga chapters", () => {
    const { a, m } = pair();
    map(a.id, a.eps[0], m.id, m.ids[0], m.ids[1], "exact");
    mark(a.eps[0]);
    expect(isRevealed({ mediaId: m.id, unitId: m.ids[1] }, { shield: true })).toBe(false);
  });
  it("on: exact mappings of contiguously watched episodes reveal the covered chapters, and no further", () => {
    const { a, m } = pair();
    setSpoilerPrefs({ adaptationReveal: true });
    map(a.id, a.eps[0], m.id, m.ids[0], m.ids[1], "exact"); // ep1 → ch1–2
    map(a.id, a.eps[1], m.id, m.ids[2], m.ids[3], "user"); // ep2 → ch3–4 (your own mapping)
    map(a.id, a.eps[2], m.id, m.ids[4], m.ids[5], "exact"); // ep3 → ch5–6 (not watched)
    mark(a.eps[0]);
    mark(a.eps[1]);
    const before = counts();
    const shown = m.ids.map((u) => isRevealed({ mediaId: m.id, unitId: u }, { shield: true }));
    expect(shown).toEqual([true, true, true, true, false, false, false, false]);
    expect(progressFor([m.id]).get(m.id)!.viaAdaptation).toEqual({ mediaId: a.id, upTo: 4 });
    expect(titleSpoilerStatus(m.id).explanation).toMatch(/exact mappings/);
    expect(counts()).toEqual(before); // nothing marked read
  });
  it("approximate or unknown mappings are conservative: they reveal nothing", () => {
    const { a, m } = pair();
    setSpoilerPrefs({ adaptationReveal: true });
    map(a.id, a.eps[0], m.id, m.ids[0], m.ids[1], "approximate");
    map(a.id, a.eps[1], m.id, m.ids[2], m.ids[3], "unknown");
    mark(a.eps[0]);
    mark(a.eps[1]);
    expect(isRevealed({ mediaId: m.id, unitId: m.ids[0] }, { shield: true })).toBe(false);
  });
  it("a gap breaks the chain: an unmapped watched episode stops inference; out-of-order watching adds nothing", () => {
    const { a, m } = pair();
    setSpoilerPrefs({ adaptationReveal: true });
    map(a.id, a.eps[1], m.id, m.ids[2], m.ids[3], "exact"); // ep2 only (ep1 unmapped)
    mark(a.eps[0]);
    mark(a.eps[1]);
    expect(isRevealed({ mediaId: m.id, unitId: m.ids[2] }, { shield: true })).toBe(false);
    const b = pair();
    map(b.a.id, b.a.eps[0], b.m.id, b.m.ids[0], b.m.ids[1], "exact");
    mark(b.a.eps[1]); // watched ep2 without ep1
    expect(isRevealed({ mediaId: b.m.id, unitId: b.m.ids[0] }, { shield: true })).toBe(false);
  });
  it("manga progress reveals the anime episodes whose mapped chapters you've read", () => {
    const { a, m } = pair();
    setSpoilerPrefs({ adaptationReveal: true });
    map(a.id, a.eps[0], m.id, m.ids[0], m.ids[1], "exact");
    map(a.id, a.eps[1], m.id, m.ids[2], m.ids[3], "exact");
    map(a.id, a.eps[2], m.id, m.ids[4], m.ids[6], "exact");
    m.ids.slice(0, 5).forEach(read); // read ch1–5 (ep3 needs up to ch7)
    const shown = a.eps.map((e) => isRevealed({ mediaId: a.id, episodeId: e }, { shield: true }));
    expect(shown).toEqual([true, true, false, false]);
  });
});

describe("arcs and story parts reveal by contiguous progress and honour their certainty", () => {
  it("an approximate arc needs one more episode; an unknown one waits for the whole title", () => {
    const s = show(6);
    const part = (name: string, certainty: string, ep: number) => {
      const pid = (db.prepare(`INSERT INTO story_part (uid, media_id, kind, name, certainty, created_at, updated_at) VALUES (?,?, 'arc', ?, ?, ?, ?) RETURNING id`).get(`p-${name}`, s.id, name, certainty, NOW, NOW) as { id: number }).id;
      db.prepare(`INSERT INTO story_part_range (part_id, position, from_episode_id, to_episode_id) VALUES (?, 0, ?, ?)`).run(pid, s.eps[ep], s.eps[ep]);
      return pid;
    };
    const exact = part("Exact Arc", "exact", 2);
    const approx = part("Approx Arc", "approximate", 2);
    const unknown = part("Unknown Arc", "unknown", 0);
    s.eps.slice(0, 3).forEach(mark);
    expect(positionsRevealed([exact, approx, unknown].map((partId) => ({ mediaId: s.id, partId })), { shield: true })).toEqual([true, false, false]);
    mark(s.eps[3]);
    expect(positionsRevealed([exact, approx, unknown].map((partId) => ({ mediaId: s.id, partId })), { shield: true })).toEqual([true, true, false]);
  });
});

describe("Library Health: characters missing a spoiler boundary", () => {
  it("lists unplaced and unknown-certainty roles, never naming a hidden character", () => {
    const s = show(4);
    mark(s.eps[0]);
    const placed = addCharacter({ name: "Fictional Placed", mediaId: s.id, role: "supporting" });
    setFirstAppearance(placed.id, s.id, { episodeId: s.eps[0] });
    const unplaced = addCharacter({ name: "Fictional Unplaced Secret", mediaId: s.id, role: "supporting" });
    const known = addCharacter({ name: "Fictional Favourite Unplaced", mediaId: s.id, role: "supporting" });
    updateCharacter(known.id, { favorite: true });
    const uncertain = addCharacter({ name: "Fictional Unknown", mediaId: s.id, role: "supporting" });
    setFirstAppearance(uncertain.id, s.id, { episodeId: s.eps[0], certainty: "unknown" });
    const r = charactersMissingBoundaries();
    expect(r.total).toBe(3);
    expect(r.items.some((i) => i.characterId === placed.id)).toBe(false);
    const hidden = r.items.filter((i) => i.hidden);
    expect(hidden.length).toBe(2);
    expect(JSON.stringify(r)).not.toContain("Unplaced Secret");
    expect(hidden.every((i) => i.characterId === 0 && i.name === null && i.href === null)).toBe(true);
    expect(r.items.find((i) => i.name === "Fictional Favourite Unplaced")!.reason).toBe("no-position");
    void unplaced;
  });
});
