import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { saveService, deleteService } from "@/lib/repo/eco/services";
import { addAccess, accessFor } from "@/lib/repo/eco/works";
import { createFranchise, getFranchise, removeMember, setOrder, deleteFranchise } from "@/lib/repo/eco/franchises";
import { createSpace, setSpaceItem, getSpace, deleteSpace, markSharedEpisodes } from "@/lib/repo/eco/spaces";
import { addCharacter, deleteCharacter } from "@/lib/repo/eco/ratings";
import { undoDelete, captureDelete, restoreDeleted } from "@/lib/repo/eco/exactDelete";
import { runAction } from "@/lib/eco/actions";

let db: DB;
const dump = (t: string) => db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all();
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

describe("exact undo for deletes", () => {
  it("service: restores the service and re-links every access record to it", () => {
    const a = createMedia({ type: "game", metadata: { title: "A" } });
    const b = createMedia({ type: "book", metadata: { title: "B" } });
    const s = saveService({ name: "Vault", category: "gaming", costCents: 999, currency: "EUR", billing: "monthly" });
    addAccess(a.id, { access: "subscription", serviceId: s.id, platform: "PC" });
    addAccess(b.id, { access: "subscription", serviceId: s.id });
    const before = { service: dump("service"), access: dump("media_access") };
    const r = deleteService(s.id);
    expect(dump("service")).toEqual([]);
    expect(accessFor(a.id).every((x) => x.serviceId == null)).toBe(true);
    const u = undoDelete(db, r.undoToken!);
    expect(u).toMatchObject({ restored: 1, relinked: 2, alreadyRestored: false });
    expect({ service: dump("service"), access: dump("media_access") }).toEqual(before);
  });

  it("is idempotent and keeps newer choices (an access re-pointed meanwhile stays)", () => {
    const a = createMedia({ type: "game", metadata: { title: "A" } });
    const s = saveService({ name: "Vault", category: "gaming" });
    const s2 = saveService({ name: "Other", category: "gaming" });
    const acc = addAccess(a.id, { access: "subscription", serviceId: s.id });
    const r = deleteService(s.id);
    db.prepare(`UPDATE media_access SET service_id = ? WHERE id = ?`).run(s2.id, acc[0].id);
    expect(undoDelete(db, r.undoToken!).relinked).toBe(0);
    expect(accessFor(a.id)[0].serviceId).toBe(s2.id);
    expect(undoDelete(db, r.undoToken!).alreadyRestored).toBe(true);
  });

  it("franchise member comes back at its exact position, continuity and source", () => {
    const ids = ["One", "Two", "Three"].map((t) => createMedia({ type: "movie", metadata: { title: t } }).id);
    const f = createFranchise({ name: "Saga", kind: "universe", mediaIds: ids });
    setOrder(f.id, [ids[2], ids[0], ids[1]]);
    const before = dump("franchise_member");
    const r = removeMember(f.id, ids[0]);
    expect(getFranchise(f.id).members.map((m) => m.mediaId)).not.toContain(ids[0]);
    undoDelete(db, r.undoToken!);
    expect(dump("franchise_member")).toEqual(before);
  });

  it("deleting a franchise or a space brings back all their rows exactly", () => {
    const m = createMedia({ type: "tv", metadata: { title: "Show" } });
    const f = createFranchise({ name: "Saga", kind: "series", mediaIds: [m.id] });
    const sp = createSpace({ name: "Couch", members: ["Sam"] });
    setSpaceItem(sp.id, m.id, "active");
    const snap = ["franchise", "franchise_member", "space", "space_member", "space_item"].map(dump);
    const r1 = deleteFranchise(f.id);
    const r2 = deleteSpace(sp.id);
    undoDelete(db, r2.undoToken!);
    undoDelete(db, r1.undoToken!);
    expect(["franchise", "franchise_member", "space", "space_member", "space_item"].map(dump)).toEqual(snap);
    expect(getSpace(sp.id).items?.length ?? 1).toBeGreaterThan(0);
  });

  it("a removed shared-space title returns to its list and position", () => {
    const sp = createSpace({ name: "Couch" });
    const ids = ["A", "B", "C"].map((t) => createMedia({ type: "movie", metadata: { title: t } }).id);
    for (const id of ids) setSpaceItem(sp.id, id, "watchlist");
    const before = dump("space_item");
    const r = runAction("space.item", { id: sp.id, mediaId: ids[1], list: null }) as { undoToken: string };
    runAction("undo", { token: r.undoToken });
    expect(dump("space_item")).toEqual(before);
  });

  it("refuses to overwrite something that took the record's place (changes nothing)", () => {
    const c = addCharacter({ name: "Mira" });
    const r = deleteCharacter(c.id);
    db.prepare(`INSERT INTO character (id, uid, name, created_at, updated_at) VALUES (?, 'new-uid', 'Someone new', '2030-01-01', '2030-01-01')`).run(c.id);
    const before = dump("character");
    expect(() => undoDelete(db, r.undoToken!)).toThrow(/new now uses this record's place/);
    expect(dump("character")).toEqual(before);
  });

  it("expired or unknown tokens say so; forged tokens are rejected by validation", () => {
    expect(() => undoDelete(db, "nope-nope-nope")).toThrow(/expired/);
    expect(() => runAction("undo", { token: "x'; DROP TABLE media;--" })).toThrow();
  });

  it("cascaded children (shared episode marks) come back with their parent", () => {
    const show = createMedia({
      type: "anime",
      metadata: { title: "S" },
      segments: [{ kind: "season", label: "S1", seasonNumber: 1, courNumber: null, episodeCount: 2, episodes: [1, 2].map((n) => ({ number: n, title: null, airDate: null, overview: null, providerRef: null })) }],
    });
    const sp = createSpace({ name: "Couch" });
    const eps = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ?`).all(show.id) as { id: number }[]).map((e) => e.id);
    markSharedEpisodes(sp.id, eps, true, { alsoPersonal: false });
    const before = dump("shared_episode");
    const snap = captureDelete(db, "space", { id: sp.id })!;
    expect(dump("shared_episode")).toEqual([]);
    restoreDeleted(db, snap);
    expect(dump("shared_episode")).toEqual(before);
  });
});

describe("exact undo for older records (lists, rankings, rewatches)", () => {
  it("list item removal, list deletion, board deletion and rewatch deletion all restore exactly", async () => {
    const { createList, addToList, removeFromList, deleteList } = await import("@/lib/repo/lists");
    const { createBoard, deleteBoard } = await import("@/lib/repo/boards");
    const { addRewatch, deleteRewatch } = await import("@/lib/repo/rewatches");
    const ids = ["A", "B", "C"].map((t) => createMedia({ type: "movie", metadata: { title: t }, review: { status: "completed", watchedOn: "2026-01-01" } }).id);
    const l = { id: createList({ name: "Favs" }) };
    addToList(l.id, ids);
    const tables = ["list", "list_item", "ranking_board", "ranking_item", "watch_log"];
    const before0 = tables.map(dump);
    const r1 = removeFromList(l.id, [ids[0], ids[2]]);
    expect(r1.deleted).toBe(2);
    undoDelete(db, r1.undoToken!);
    for (const [i, t] of tables.entries()) expect([t, dump(t)]).toEqual([t, before0[i]]);

    const b = { id: createBoard({ name: "Best", source: "kind", sourceRef: "movie" }) };
    const wId = addRewatch(ids[1], { watchedOn: "2026-02-02", note: "again" })!;
    const before = tables.map(dump);
    const rl = deleteList(l.id), rb = deleteBoard(b.id), rw = deleteRewatch(wId);
    for (const t of [rw.undoToken, rb.undoToken, rl.undoToken]) undoDelete(db, t!);
    for (const [i, t] of tables.entries()) expect([t, dump(t)]).toEqual([t, before[i]]);
  });
});
