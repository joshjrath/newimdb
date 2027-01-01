import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { addCharacter, setFirstAppearance } from "@/lib/repo/eco/ratings";
import { search, rebuildSearchIndex, SEARCH_KINDS, KIND_LABEL } from "@/lib/s4/search";
import { registerBridgeSearchProvider, authorizedBridgeSearch } from "@/lib/s4/search/bridge";
import { recordHistory } from "@/lib/s5/history/record";

// ALL DATA IS FICTIONAL.
let db: DB;
const NOW = "2026-06-01T10:00:00.000Z";
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
afterEach(() => registerBridgeSearchProvider(authorizedBridgeSearch));

function show(n: number, title: string) {
  const eps = Array.from({ length: n }, (_, i) => ({ number: i + 1, title: `Ep ${i + 1}`, airDate: null, overview: null, providerRef: null }));
  const m = createMedia({ type: "anime", metadata: { title }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: eps }] } as Parameters<typeof createMedia>[0]);
  const ids = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((r) => r.id);
  return { id: m.id, eps: ids };
}
const mark = (id: number) => db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(id, NOW, NOW);
const journal = (title: string, body: string, deleted = false) =>
  (db.prepare(`INSERT INTO journal_entry (uid, title, body, entry_date, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,?,?) RETURNING id`).get(`j-${title}`, title, body, "2026-05-01", NOW, NOW, deleted ? NOW : null) as { id: number }).id;
const kinds = (q: string) => search(q).hits.map((h) => h.kind);

describe("Search 2.0 indexes the Sprint 05 records", () => {
  it("registers the new kinds with labels", () => {
    for (const k of ["journal", "draft", "tournament", "matchup", "profile", "history", "bridge"]) {
      expect(SEARCH_KINDS).toContain(k);
      expect(KIND_LABEL[k as keyof typeof KIND_LABEL]).toBeTruthy();
    }
  });

  it("journal entries are found by title and body; deleted entries never", () => {
    const id = journal("Rainy rooftop evening", "Thinking about the lighthouse finale and why it worked");
    journal("Deleted musing", "lighthouse secret draft", true);
    const r = search("lighthouse");
    const j = r.hits.filter((h) => h.kind === "journal");
    expect(j.map((h) => h.id)).toEqual([id]);
    expect(j[0].href).toBe(`/journal/${id}`);
    expect(JSON.stringify(r)).not.toContain("secret draft");
    // soft-deleting later removes it at the next search (fingerprint changes)
    db.prepare(`UPDATE journal_entry SET deleted_at = ? WHERE id = ?`).run(NOW, id);
    expect(kinds("lighthouse")).not.toContain("journal");
  });

  it("drafts and tournaments by name and by the titles in them, not by character names", () => {
    const m = createMedia({ type: "movie", metadata: { title: "Fictional Harbour Lights" } });
    const s = show(3, "Fictional Tidewater");
    const c = addCharacter({ name: "Zephyrine Hidden", mediaId: s.id, role: "supporting" });
    setFirstAppearance(c.id, s.id, { episodeId: s.eps[2] });
    const d = (db.prepare(`INSERT INTO draft (uid, name, created_at, updated_at) VALUES ('d1', 'Summer Fantasy Draft', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number }).id;
    const p = (db.prepare(`INSERT INTO draft_participant (draft_id, name, position, is_owner) VALUES (?, 'Me', 0, 1) RETURNING id`).get(d) as { id: number }).id;
    db.prepare(`INSERT INTO draft_pick (draft_id, participant_id, pick_no, entity, entity_id, created_at) VALUES (?,?,1,'media',?,?)`).run(d, p, m.id, NOW);
    db.prepare(`INSERT INTO draft_pick (draft_id, participant_id, pick_no, entity, entity_id, created_at) VALUES (?,?,2,'character',?,?)`).run(d, p, c.id, NOW);
    const t = (db.prepare(`INSERT INTO tournament (uid, name, created_at, updated_at) VALUES ('t1', 'Best Finale Bracket', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number }).id;
    db.prepare(`INSERT INTO tournament_entrant (tournament_id, seed, entity, entity_id) VALUES (?, 1, 'media', ?)`).run(t, m.id);
    db.prepare(`INSERT INTO tournament (uid, name, created_at, updated_at, deleted_at) VALUES ('t2', 'Deleted Finale Bracket', ?, ?, ?)`).run(NOW, NOW, NOW);
    expect(search("summer fantasy").hits.find((h) => h.kind === "draft")!.href).toBe(`/arena/drafts/${d}`);
    expect(kinds("harbour lights")).toEqual(expect.arrayContaining(["media", "draft", "tournament"]));
    expect(search("finale bracket").hits.filter((h) => h.kind === "tournament").map((h) => h.id)).toEqual([t]);
    expect(kinds("zephyrine")).not.toContain("draft");
    expect(kinds("zephyrine")).not.toContain("character");
  });

  it("a matchup involving a hidden character is withheld (counted, never named)", () => {
    const s = show(4, "Fictional Duelists");
    mark(s.eps[0]);
    const a = addCharacter({ name: "Seen Fighter", mediaId: s.id, role: "protagonist" });
    setFirstAppearance(a.id, s.id, { episodeId: s.eps[0] });
    const b = addCharacter({ name: "Unseen Fighter", mediaId: s.id, role: "antagonist" });
    setFirstAppearance(b.id, s.id, { episodeId: s.eps[3] });
    db.prepare(`INSERT INTO matchup (uid, title, a_character_id, b_character_id, conclusion, created_at, updated_at) VALUES ('x1', 'Rooftop showdown', ?, ?, 'close call', ?, ?)`).run(a.id, b.id, NOW, NOW);
    db.prepare(`INSERT INTO matchup (uid, title, a_character_id, created_at, updated_at) VALUES ('x2', 'Rooftop sparring', ?, ?, ?)`).run(a.id, NOW, NOW);
    const r = search("rooftop");
    expect(r.hits.filter((h) => h.kind === "matchup").map((h) => h.title)).toEqual(["Rooftop sparring"]);
    expect(r.withheld).toBe(1);
    expect(JSON.stringify(r)).not.toContain("showdown");
  });

  it("profile (owner-only search) and Time Machine events by kind label and title", () => {
    db.prepare(`INSERT INTO profile (id, display_name, bio, updated_at) VALUES (1, 'Night Owl Cinephile', 'Slow cinema and long anime', ?)`).run(NOW);
    const m = createMedia({ type: "movie", metadata: { title: "Fictional Glass Orchard" } });
    recordHistory({ kind: "rating_changed", subject: "media", subjectId: m.id, mediaId: m.id, before: 3, after: 4.5 }, db);
    expect(search("cinephile").hits.find((h) => h.kind === "profile")!.href).toBe("/profile");
    const h = search("glass orchard").hits.find((x) => x.kind === "history")!;
    expect(h.subtitle).toMatch(/^Rating changed · \d{4}-\d{2}-\d{2}$/);
    expect(search("rating changed").hits.some((x) => x.kind === "history")).toBe(true);
  });

  it("Time Machine events about a hidden character are withheld", () => {
    const s = show(4, "Fictional Lanterns");
    const c = addCharacter({ name: "Quorra Later", mediaId: s.id, role: "supporting" });
    setFirstAppearance(c.id, s.id, { episodeId: s.eps[3] });
    recordHistory({ kind: "character_rated", subject: "character", subjectId: c.id, mediaId: s.id, after: 5, note: "brilliant entrance" }, db);
    const r = search("brilliant entrance");
    expect(r.hits.some((x) => x.kind === "history")).toBe(false);
    expect(r.withheld).toBe(1);
  });

  it("connected-app records: none unless the Bridge area's authorisation provides them; revocation removes them", () => {
    rebuildSearchIndex(db);
    expect(kinds("moonwell")).toEqual([]);
    let allowed = true;
    registerBridgeSearchProvider(() => (allowed ? [{ ref: "7", title: "Moonwell playthrough notes", body: "shared from another app", href: "/studio/connections", subtitle: "From a connected app" }] : []));
    expect(search("moonwell").hits.map((h) => h.kind)).toEqual(["bridge"]);
    allowed = false;
    expect(kinds("moonwell")).toEqual([]);
    registerBridgeSearchProvider(() => {
      throw new Error("provider failure");
    });
    expect(kinds("moonwell")).toEqual([]); // fails closed
  });

  it("wired to authorizedBridgeRecords: only granted, active, authorised kinds; mock data says so", () => {
    const conn = db.prepare(`INSERT INTO bridge_connection (uid, app, label, status, created_at, updated_at) VALUES ('c1', 'mock', 'Mock', 'active', ?, ?) RETURNING id`).get(NOW, NOW) as { id: number };
    db.prepare(`INSERT INTO bridge_scope (connection_id, scope, direction, granted_at) VALUES (?, 'life.interests.read', 'import', ?), (?, 'life.shared_interests.read', 'import', ?)`).run(conn.id, NOW, conn.id, NOW);
    const rec = db.prepare(`INSERT INTO bridge_record (connection_id, origin_app, origin_id, kind, data, version, received_at, updated_at, scope) VALUES (?, 'mock', ?, ?, ?, '1', ?, ?, ?)`);
    rec.run(conn.id, "i1", "interest", JSON.stringify({ title: "Zephyrine sea shanties" }), NOW, NOW, "life.interests.read");
    rec.run(conn.id, "s1", "shared_interest", JSON.stringify({ title: "Zephyrine with Alex" }), NOW, NOW, "life.shared_interests.read");
    const hits = search("zephyrine").hits;
    expect(hits.map((h) => [h.kind, h.title])).toEqual([["bridge", "Zephyrine sea shanties"]]);
    expect(JSON.stringify(hits)).toContain("(mock data)");
    db.prepare(`UPDATE bridge_connection SET status = 'paused' WHERE id = ?`).run(conn.id);
    expect(kinds("zephyrine")).toEqual([]);
    db.prepare(`UPDATE bridge_connection SET status = 'active' WHERE id = ?`).run(conn.id);
    db.prepare(`UPDATE bridge_scope SET revoked_at = ? WHERE scope = 'life.interests.read'`).run(NOW);
    expect(kinds("zephyrine")).toEqual([]);
  });

  it("older kinds still work alongside (titles, characters within progress)", () => {
    const s = show(2, "Fictional Meridian");
    mark(s.eps[0]);
    const c = addCharacter({ name: "Orla Visible", mediaId: s.id, role: "protagonist" });
    setFirstAppearance(c.id, s.id, { episodeId: s.eps[0] });
    expect(kinds("meridian")).toContain("media");
    expect(kinds("orla")).toContain("character");
  });
});
