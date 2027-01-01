import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { createList, deleteList } from "@/lib/repo/lists";
import { addCharacter, deleteCharacter } from "@/lib/repo/eco/ratings";
import { listRecentlyDeleted, previewRestore, restoreRecentlyDeleted } from "@/lib/repo/eco/recovery";
import { runAction } from "@/lib/eco/actions";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

describe("Recently deleted (Sprint 04 recovery)", () => {
  it("records what was deleted and when it expires; restores ids, order and timestamps exactly", () => {
    const a = createMedia({ type: "movie", metadata: { title: "A" } }).id;
    const b = createMedia({ type: "movie", metadata: { title: "B" } }).id;
    const id = createList({ name: "Favourites", mediaIds: [b, a] });
    const before = { list: db.prepare(`SELECT * FROM list WHERE id = ?`).get(id), items: db.prepare(`SELECT * FROM list_item WHERE list_id = ? ORDER BY position`).all(id) };
    deleteList(id);
    const r = listRecentlyDeleted();
    expect(r.retentionDays).toBe(14);
    expect(r.items).toHaveLength(1);
    const e = r.items[0];
    expect(e).toMatchObject({ entity: "list", entityId: id, name: "Favourites", derived: false, restoredAt: null });
    expect(e.contents).toEqual([{ table: "list", count: 1 }, { table: "list_item", count: 2 }]);
    expect(Date.parse(e.expiresAt) - Date.parse(e.deletedAt)).toBe(14 * 86_400_000);
    expect(previewRestore(e.token)).toEqual({ ok: true, restored: 3, relinked: 0, alreadyRestored: false });
    // The preview changed nothing.
    expect(db.prepare(`SELECT COUNT(*) n FROM list`).get()).toEqual({ n: 0 });
    restoreRecentlyDeleted(e.token);
    expect(db.prepare(`SELECT * FROM list WHERE id = ?`).get(id)).toEqual(before.list);
    expect(db.prepare(`SELECT * FROM list_item WHERE list_id = ? ORDER BY position`).all(id)).toEqual(before.items);
    expect(listRecentlyDeleted().items).toHaveLength(0);
    expect(listRecentlyDeleted({ includeRestored: true }).items[0].restoredAt).not.toBeNull();
  });

  it("conflict-aware: never overwrites something newer that took the record's place", () => {
    const c = addCharacter({ name: "Original" });
    deleteCharacter(c.id);
    const token = listRecentlyDeleted().items[0].token;
    db.prepare(`INSERT INTO character (id, uid, name, created_at, updated_at) VALUES (?, 'newer', 'Newer', '2030-01-01', '2030-01-01')`).run(c.id);
    const p = previewRestore(token);
    expect(p.ok).toBe(false);
    expect(() => restoreRecentlyDeleted(token)).toThrow(/wasn't restored/);
    expect(db.prepare(`SELECT name FROM character WHERE id = ?`).get(c.id)).toEqual({ name: "Newer" });
  });

  it("older entries without recovery columns are described by derivation, not rewritten", () => {
    const c = addCharacter({ name: "Legacy" });
    deleteCharacter(c.id);
    db.prepare(`UPDATE undo_entry SET entity = NULL, entity_id = NULL, expires_at = NULL`).run();
    const raw = db.prepare(`SELECT * FROM undo_entry`).get();
    const e = listRecentlyDeleted().items[0];
    expect(e).toMatchObject({ entity: "character", entityId: c.id, name: "Legacy", derived: true });
    expect(db.prepare(`SELECT * FROM undo_entry`).get()).toEqual(raw);
  });

  it("is available through owner actions, with pagination", () => {
    for (let i = 0; i < 3; i++) deleteCharacter(addCharacter({ name: `C${i}` }).id);
    const page = runAction("recovery.list", { offset: 2 }) as { items: unknown[]; total: number };
    expect(page.total).toBe(3);
    expect(page.items).toHaveLength(1);
    expect(() => runAction("recovery.restore", { token: "x" })).toThrow();
  });
});
