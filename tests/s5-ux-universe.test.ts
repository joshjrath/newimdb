import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { addCharacter, setFirstAppearance, updateCharacter } from "@/lib/repo/eco/ratings";
import { createFranchise } from "@/lib/repo/eco/franchises";
import { franchisePersonal, franchiseInsightsSlot, registerFranchiseInsights, defaultFranchiseInsights } from "@/lib/s5/ux/universe";
import { setSpoilerPrefs } from "@/lib/spoiler/prefs";

// ALL DATA IS FICTIONAL.
let db: DB;
const NOW = "2026-06-01T10:00:00.000Z";
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

function world() {
  const eps = Array.from({ length: 6 }, (_, i) => ({ number: i + 1, title: `Ep ${i + 1}`, airDate: null, overview: null, providerRef: null }));
  const show = createMedia({ type: "anime", metadata: { title: "Fictional Glass Tide" }, segments: [{ kind: "season", label: "S1", seasonNumber: 1, courNumber: null, episodeCount: 6, episodes: eps }] } as Parameters<typeof createMedia>[0]);
  const novel = createMedia({ type: "book", metadata: { title: "Fictional Glass Tide (novel)" } });
  const film = createMedia({ type: "movie", metadata: { title: "Fictional Glass Tide: Harbour" } });
  const f = createFranchise({ name: "Fictional Glass Tide universe", mediaIds: [show.id, novel.id, film.id] });
  const epIds = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(show.id) as { id: number }[]).map((r) => r.id);
  db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', '2026-05-02T20:00:00Z', ?), (?, 'watched', '2026-05-02T21:00:00Z', ?)`).run(epIds[0], NOW, epIds[1], NOW);
  db.prepare(`INSERT INTO watch_log (media_id, watched_on, created_at) VALUES (?, '2026-05-10', ?)`).run(film.id, NOW);
  return { show, novel, film, f, epIds };
}

describe("Universe Explorer: you and this universe", () => {
  it("builds a personal timeline from your own dated records only", () => {
    const { f } = world();
    const p = franchisePersonal(f.id, db);
    expect(p.timeline.map((t) => [t.day, t.title, t.what])).toEqual([
      ["2026-05-10", "Fictional Glass Tide: Harbour", "Watched"],
      ["2026-05-02", "Fictional Glass Tide", "2 episodes"],
    ]);
    expect(p.span).toEqual({ first: "2026-05-02", last: "2026-05-10", activeDays: 2 });
  });

  it("favourite characters: hidden ones are counted, never named (when you ask to hide them)", () => {
    const { f, show, epIds } = world();
    const seen = addCharacter({ name: "Fictional Captain Mireille", mediaId: show.id, role: "protagonist" });
    setFirstAppearance(seen.id, show.id, { episodeId: epIds[0] });
    updateCharacter(seen.id, { rating: 5 });
    const later = addCharacter({ name: "Fictional Traitor Osk", mediaId: show.id, role: "antagonist" });
    setFirstAppearance(later.id, show.id, { episodeId: epIds[5] });
    updateCharacter(later.id, { favorite: true });
    // default: characters you rated/favourited are shown (Sprint 04 behaviour)
    expect(franchisePersonal(f.id, db).favouriteCharacters.map((c) => c.name).sort()).toEqual(["Fictional Captain Mireille", "Fictional Traitor Osk"]);
    setSpoilerPrefs({ showKnownCharacters: false });
    const p = franchisePersonal(f.id, db);
    expect(p.favouriteCharacters.map((c) => c.name)).toEqual(["Fictional Captain Mireille"]);
    expect(p.hiddenFavourites).toBe(1);
    expect(JSON.stringify(p)).not.toContain("Osk");
  });

  it("collects journal entries (not deleted), memories, adaptations, awards, drafts and tournaments", () => {
    const { f, show, novel } = world();
    const j = db.prepare(`INSERT INTO journal_entry (uid, title, body, entry_date, created_at, updated_at) VALUES ('j1', 'Why the finale worked', '', '2026-05-03', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number };
    const gone = db.prepare(`INSERT INTO journal_entry (uid, title, body, created_at, updated_at, deleted_at) VALUES ('j2', 'Deleted musing', '', ?, ?, ?) RETURNING id`).get(NOW, NOW, NOW) as { id: number };
    db.prepare(`INSERT INTO journal_link (entry_id, subject, subject_id) VALUES (?, 'franchise', ?), (?, 'franchise', ?)`).run(j.id, f.id, gone.id, f.id);
    const mem = db.prepare(`INSERT INTO memory (uid, title, created_at, updated_at) VALUES ('m1', 'Marathon weekend', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number };
    db.prepare(`INSERT INTO memory_link (memory_id, subject, subject_id) VALUES (?, 'media', ?)`).run(mem.id, show.id);
    db.prepare(`INSERT INTO media_relation (from_media_id, to_media_id, relation, created_at) VALUES (?, ?, 'adaptation', ?)`).run(show.id, novel.id, NOW);
    db.prepare(`UPDATE review SET rating = 4.5 WHERE media_id = ?`).run(show.id);
    const cer = db.prepare(`INSERT INTO award_ceremony (uid, name, year, created_at, updated_at) VALUES ('a', 'My 2026 awards', 2026, ?, ?) RETURNING id`).get(NOW, NOW) as { id: number };
    const cat = db.prepare(`INSERT INTO award_category (ceremony_id, name) VALUES (?, 'Best universe') RETURNING id`).get(cer.id) as { id: number };
    db.prepare(`INSERT INTO award_nominee (category_id, subject, subject_id, status, created_at) VALUES (?, 'franchise', ?, 'winner', ?)`).run(cat.id, f.id, NOW);
    const t = db.prepare(`INSERT INTO tournament (uid, name, created_at, updated_at) VALUES ('t', 'Best universes bracket', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number };
    db.prepare(`INSERT INTO tournament_entrant (tournament_id, seed, entity, entity_id) VALUES (?, 1, 'franchise', ?)`).run(t.id, f.id);
    const d = db.prepare(`INSERT INTO draft (uid, name, pool, created_at, updated_at) VALUES ('d', 'Anime fantasy draft', 'media', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number };
    const part = db.prepare(`INSERT INTO draft_participant (draft_id, name, position, is_owner) VALUES (?, 'Me', 0, 1) RETURNING id`).get(d.id) as { id: number };
    db.prepare(`INSERT INTO draft_pick (draft_id, participant_id, pick_no, entity, entity_id, created_at) VALUES (?, ?, 1, 'media', ?, ?)`).run(d.id, part.id, show.id, NOW);

    const p = franchisePersonal(f.id, db);
    expect(p.journal.map((x) => x.title)).toEqual(["Why the finale worked"]);
    expect(JSON.stringify(p)).not.toContain("Deleted musing");
    expect(p.memories.map((x) => x.title)).toEqual(["Marathon weekend"]);
    expect(p.adaptations).toHaveLength(1);
    expect(p.adaptations[0].a.rating).toBe(4.5);
    expect(p.awards).toEqual([expect.objectContaining({ category: "Best universe", status: "winner", subject: "The franchise" })]);
    expect(p.arena.map((a) => [a.kind, a.name]).sort()).toEqual([["draft", "Anime fantasy draft"], ["tournament", "Best universes bracket"]]);
  });

  it("franchiseInsights slot: wired to the intel area by default, replaceable, never throws", () => {
    const { f, show, film } = world();
    db.prepare(`UPDATE review SET rating = 4 WHERE media_id = ?`).run(show.id);
    db.prepare(`INSERT INTO review (media_id, rating, status, created_at, updated_at) VALUES (?, 5, 'completed', ?, ?) ON CONFLICT(media_id) DO UPDATE SET rating = 5`).run(film.id, NOW, NOW);
    const def = franchiseInsightsSlot(f.id, db);
    expect(def.find((i) => i.label === "Your average here")?.value).toBe("4.5★");
    expect(def.find((i) => i.label === "Not yet explored")?.value).toBe("1 title");
    registerFranchiseInsights(null);
    expect(franchiseInsightsSlot(f.id, db)).toEqual([]);
    registerFranchiseInsights((id) => [{ label: "Rating trend", value: `universe ${id}` }]);
    expect(franchiseInsightsSlot(f.id, db)).toEqual([{ label: "Rating trend", value: `universe ${f.id}` }]);
    registerFranchiseInsights(() => {
      throw new Error("boom");
    });
    expect(franchiseInsightsSlot(f.id, db)).toEqual([]);
    registerFranchiseInsights(defaultFranchiseInsights);
  });
});
