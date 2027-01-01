import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, getDb } from "@/lib/db";
import { createMedia, applyMetadataRefresh, fillEmptyMetadata, getMedia } from "@/lib/repo/media";
import { healthReport, dismissHealth, reattachOrphan, undismissHealth } from "@/lib/s5/health/checks";
import { runAction } from "@/lib/eco/actions";
import { buildInventory } from "@/lib/backup/inventory";
import { sprint05Library } from "./helpers/sprint05Library";

beforeEach(() => void setDbForTests(openDatabase(":memory:")));
/** Every row of every table except the health dismissals and the audit log. */
const everything = () => {
  const db = getDb();
  const out: Record<string, unknown[]> = {};
  for (const { name } of db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_index%' AND name NOT IN ('health_dismissal','audit_event')`).all() as { name: string }[])
    out[name] = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
  return out;
};

describe("metadata refresh never overwrites your corrections", () => {
  it("locked fields survive a provider refresh and a background fill; unlocked empty fields are filled", () => {
    const m = createMedia({ type: "movie", metadata: { title: "My Corrected Title", year: 1999, lockedFields: ["title", "year", "posterUrl"], posterUrl: "/api/uploads/mine.png" } });
    applyMetadataRefresh(m.id, { title: "Provider Title", year: 2001, posterUrl: "https://image.tmdb.org/t/p/x.jpg", overview: "From the provider" });
    const after = getMedia(m.id)!;
    expect([after.title, after.year, after.posterUrl, after.overview]).toEqual(["My Corrected Title", 1999, "/api/uploads/mine.png", "From the provider"]);
    fillEmptyMetadata(m.id, { title: "Other", backdropUrl: "https://image.tmdb.org/t/p/b.jpg" });
    expect(getMedia(m.id)!.title).toBe("My Corrected Title");
    const inv = buildInventory(getDb());
    expect(inv.personal.lockedFieldValues.count).toBe(3);
  });
});

describe("library health", () => {
  it("finds every kind of issue, and listing it changes nothing", () => {
    sprint05Library(getDb());
    const db = getDb();
    db.prepare(`INSERT INTO media_relation (from_media_id, to_media_id, relation, created_at) SELECT a.id, b.id, 'sequel', '2026-01-01' FROM media a, media b WHERE a.type = 'anime' AND b.type = 'game'`).run();
    db.prepare(`UPDATE media SET mal_id = 123 WHERE type = 'anime'`).run();
    db.prepare(`UPDATE media SET type = 'tv' WHERE type = 'anime'`).run();
    const before = everything();
    const r = healthReport({ limit: 200 });
    expect(everything()).toEqual(before);
    for (const c of ["artwork", "metadata", "format", "franchise", "first-appearance", "orphans"]) expect(r.counts[c as keyof typeof r.counts], c).toBeGreaterThan(0);
    const orphans = r.items.filter((i) => i.check === "orphans");
    expect(orphans.map((o) => o.subject.split(":").slice(0, 2).join(":")).sort()).toEqual(["rating_history:game_item", "subject_rating:game_item", "subject_score:game_item"]);
  });

  it("dismissing is remembered by a stable key and undoable; nothing is deleted", () => {
    sprint05Library(getDb());
    const before = everything();
    const item = healthReport().items.find((i) => i.check === "artwork")!;
    expect(item.subject).toMatch(/^media:[0-9a-f-]{36}$/);
    dismissHealth(item.check, item.subject, "no art exists");
    expect(healthReport().items.some((i) => i.subject === item.subject && i.check === item.check)).toBe(false);
    undismissHealth(item.check, item.subject);
    expect(healthReport().items.some((i) => i.subject === item.subject && i.check === item.check)).toBe(true);
    expect(everything()).toEqual(before);
  });

  it("orphaned boss/milestone ratings are kept; reattaching needs approval, moves (never deletes) and is undoable", () => {
    sprint05Library(getDb());
    const db = getDb();
    const orphan = healthReport({ check: "orphans" }).items.find((i) => i.reattach?.table === "subject_rating")!;
    const boss = (db.prepare(`SELECT id FROM game_item WHERE uid = 'gi1'`).get() as { id: number }).id;
    expect(() => reattachOrphan({ ...orphan.reattach!, toId: boss, approve: false })).toThrow(/approval/);
    const r = reattachOrphan({ ...orphan.reattach!, toId: boss, approve: true });
    expect(db.prepare(`SELECT rating, review FROM subject_rating WHERE subject = 'game_item' AND subject_id = ?`).get(boss)).toEqual({ rating: 4, review: "Brutal" });
    expect(db.prepare(`SELECT COUNT(*) n FROM subject_rating`).get()).toEqual({ n: 3 });
    runAction(r.undo.action, r.undo.args);
    expect(db.prepare(`SELECT COUNT(*) n FROM subject_rating WHERE subject = 'game_item' AND subject_id = ?`).get(boss)).toEqual({ n: 0 });
    expect(healthReport({ check: "orphans" }).items.some((i) => i.reattach?.table === "subject_rating")).toBe(true);
    // a target that already has its own rating is refused
    db.prepare(`INSERT INTO subject_rating (subject, subject_id, rating, created_at, updated_at) VALUES ('game_item', ?, 2, 'x', 'x')`).run(boss);
    expect(() => reattachOrphan({ ...orphan.reattach!, toId: boss, approve: true })).toThrow(/already has its own rating/);
    // an "undo" can't move a real rating onto another real record
    expect(() => runAction("data.health.reattach", { table: "subject_rating", subjectKind: "game_item", subjectId: boss, toId: boss, approve: true, undo: true })).toThrow();
  });

  it("deleting a game item never deletes its ratings (they become orphans shown here)", async () => {
    const { deleteItem } = await import("@/lib/s4/track/games");
    const lib = sprint05Library(getDb());
    const db = getDb();
    const item = db.prepare(`SELECT id FROM game_item WHERE uid = 'gi2'`).get() as { id: number };
    db.prepare(`INSERT INTO subject_rating (subject, subject_id, rating, created_at, updated_at) VALUES ('game_item', ?, 3.5, 'x', 'x')`).run(item.id);
    deleteItem(item.id);
    expect(db.prepare(`SELECT rating FROM subject_rating WHERE subject = 'game_item' AND subject_id = ?`).get(item.id)).toEqual({ rating: 3.5 });
    expect(healthReport({ check: "orphans" }).items.some((i) => i.subject === `subject_rating:game_item:${item.id}`)).toBe(true);
    void lib;
  });
});
