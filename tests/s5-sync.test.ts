import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, nowIso, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { applyBatch, applyOp, listReceipts, pruneReceipts, receiptStatus, receiptSummary, recordVersion, resolveOp } from "@/lib/s4/device/sync";
import type { SyncOp } from "@/lib/s4/contracts";
import { runAction } from "@/lib/eco/actions";

/**
 * Sprint 05 sync hardening: a repeated op gets its REAL recorded outcome; unsaved activity is
 * never reported as saved; conflicts stay conflicts until resolved; resolution is atomic.
 * These use the real capture actions (runAction) against an in-memory database.
 */
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

let n = 0;
const op = (action: string, args: Record<string, unknown>, extra: Partial<SyncOp> = {}): SyncOp => ({ opId: `s5op_${++n}_abcdefgh`, deviceId: "phone_1", action, args, baseVersion: null, createdAt: nowIso(), ...extra });
const run = (a: string, b: unknown) => runAction(a, b);
const count = (sql: string, ...p: unknown[]) => (db.prepare(sql).get(...p) as { n: number }).n;

function show(eps: number) {
  const m = createMedia({
    type: "anime",
    metadata: { title: "Fictional Sync Show" },
    segments: [{ kind: "season" as const, label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: eps, episodes: Array.from({ length: eps }, (_, i) => ({ number: i + 1, title: null, airDate: null, overview: null, providerRef: null })) }],
  });
  const ids = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
  return { id: m.id, eps: ids };
}
const film = (title = "Fictional Sync Film") => createMedia({ type: "movie", metadata: { title } });
const watched = (epId: number) => count(`SELECT COUNT(*) n FROM episode_assessment WHERE episode_id = ? AND state = 'watched'`, epId);

describe("repeated ops return their actual recorded outcome", () => {
  it("interrupted request (server applied, reply lost): the replay is 'duplicate' with the original result and exactly one record", () => {
    const m = film();
    const first = op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-20" });
    const a = applyOp(first, run);
    expect(a.status).toBe("applied");
    const second = op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-28" });
    applyOp(second, run); // a rewatch
    // the device never saw either reply: it resends both (twice)
    const again = applyBatch([first, second], run);
    const third = applyBatch([first, second], run);
    expect(again.map((o) => o.status)).toEqual(["duplicate", "duplicate"]);
    expect(third.map((o) => o.status)).toEqual(["duplicate", "duplicate"]);
    expect(again[0].result).toEqual(a.result);
    expect(db.prepare(`SELECT watched_on FROM review WHERE media_id = ?`).get(m.id)).toEqual({ watched_on: "2026-12-20" });
    expect(count(`SELECT COUNT(*) n FROM watch_log WHERE media_id = ?`, m.id)).toBe(1);
  });

  it("a rejected op stays rejected on replay (same reason) and is never reported as 'duplicate'", () => {
    const m = film();
    const bad = op("capture.nextEpisode", { mediaId: m.id, episodeId: 999_999 });
    const r1 = applyOp(bad, run);
    expect(r1.status).not.toBe("applied");
    const notOffline = op("media.delete", { id: m.id });
    const d1 = applyOp(notOffline, run);
    expect(d1.status).toBe("rejected");
    const d2 = applyOp(notOffline, run);
    expect(d2).toMatchObject({ status: "rejected", message: d1.message });
    // an action that throws a validation error is rejected, and stays rejected
    const invalid = op("capture.note", { mediaId: m.id, text: "   " });
    const i1 = applyOp(invalid, run);
    expect(i1.status).toBe("rejected");
    expect(applyOp(invalid, run)).toMatchObject({ status: "rejected", message: i1.message });
    expect(count(`SELECT COUNT(*) n FROM wiki_note`)).toBe(0);
  });

  it("a conflict stays a conflict on replay, with the server's CURRENT state, until resolved", () => {
    const m = film();
    const v0 = recordVersion(m.id)!;
    runAction("capture.rate", { mediaId: m.id, rating: 3 });
    const mine = op("capture.rate", { mediaId: m.id, rating: 5 }, { baseVersion: v0 });
    const c1 = applyOp(mine, run);
    expect(c1.status).toBe("conflict");
    expect(c1.server).toMatchObject({ rating: 3, kind: "version", canApplyMine: true });
    runAction("capture.rate", { mediaId: m.id, rating: 2 }); // changes again elsewhere
    const c2 = applyOp(mine, run);
    expect(c2.status).toBe("conflict");
    expect(c2.server).toMatchObject({ rating: 2, version: recordVersion(m.id) });
    expect(receiptStatus([mine.opId])[0].status).toBe("conflict");
    expect(db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 2 });
  });

  it("op-id reuse with different content is refused; the original op still replays as itself", () => {
    const m = film();
    const o = op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-01" });
    applyOp(o, run);
    expect(applyOp({ ...o, args: { mediaId: m.id, watchedOn: "2020-01-01" } }, run).status).toBe("rejected");
    expect(applyOp({ ...o, action: "capture.note", args: { mediaId: m.id, text: "x" } }, run).status).toBe("rejected");
    expect(applyOp(o, run).status).toBe("duplicate");
    expect(db.prepare(`SELECT watched_on FROM review WHERE media_id = ?`).get(m.id)).toEqual({ watched_on: "2026-12-01" });
    expect(count(`SELECT COUNT(*) n FROM wiki_note`)).toBe(0);
  });

  it("Quick Capture's online attempt ended in a conflict: its offline replay is a conflict, not 'rejected' or 'duplicate'", () => {
    const m = film();
    runAction("capture.rate", { mediaId: m.id, rating: 4 });
    const opId = "cap-5555-test-conflict";
    const online = runAction("capture.rate", { mediaId: m.id, rating: 1, baseRating: 2, opId, deviceId: "web-test" }) as { status: string };
    expect(online.status).toBe("conflict");
    const [o] = applyBatch([{ opId, deviceId: "web-test", action: "capture.rate", args: { mediaId: m.id, rating: 1, baseRating: 2, at: nowIso() }, createdAt: nowIso() }], run);
    expect(o.status).toBe("conflict");
    expect(db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 4 });
    // and its online rejection stays a rejection
    const s = show(1);
    runAction("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] });
    const rejId = "cap-6666-test-rejected";
    const onl = runAction("capture.nextEpisode", { mediaId: s.id, opId: rejId, deviceId: "web-test" }) as { status: string };
    expect(onl.status).toBe("rejected"); // caught up
    const [r] = applyBatch([{ opId: rejId, deviceId: "web-test", action: "capture.nextEpisode", args: { mediaId: s.id }, createdAt: nowIso() }], run);
    expect(r.status).toBe("rejected");
  });

  it("an action that itself refuses (timer already stopped) is recorded as a conflict, with nothing changed", () => {
    const g = createMedia({ type: "game", metadata: { title: "Fictional Game" } });
    const started = runAction("capture.session", { mediaId: g.id, op: "start" }) as { result: { sessionId: number } };
    runAction("capture.session", { mediaId: g.id, op: "finish", sessionId: started.result.sessionId });
    const late = op("capture.session", { mediaId: g.id, op: "finish", sessionId: started.result.sessionId });
    const r = applyOp(late, run);
    expect(r.status).toBe("conflict");
    expect(r.server).toMatchObject({ kind: "taken", canApplyMine: false });
    expect(applyOp(late, run).status).toBe("conflict");
  });
});

describe("exact targets are pinned; replacements need a version", () => {
  it("next episode without a pinned episode is a conflict with a suggestion, never applied to 'whatever is next'", () => {
    const s = show(3);
    const o = op("capture.nextEpisode", { mediaId: s.id });
    const r = applyOp(o, run);
    expect(r.status).toBe("conflict");
    expect(r.server).toMatchObject({ kind: "unpinned", canApplyMine: true, suggestion: { target: { episodeId: s.eps[0] }, label: "S1 · E1" } });
    expect(watched(s.eps[0])).toBe(0);
  });

  it("a rating with no version (no baseVersion, no baseRating) is a conflict, not last-write-wins", () => {
    const m = film();
    runAction("capture.rate", { mediaId: m.id, rating: 3 });
    const r = applyOp(op("capture.rate", { mediaId: m.id, rating: 5 }), run);
    expect(r.status).toBe("conflict");
    expect(r.server).toMatchObject({ kind: "unversioned", rating: 3 });
    expect(db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 3 });
  });

  it("two devices mark the same episode: one applies, the other is a conflict that can't overwrite", () => {
    const s = show(2);
    const a = applyOp(op("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] }, { deviceId: "phone_1" }), run);
    const bOp = op("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] }, { deviceId: "ipad_1" });
    const b = applyOp(bOp, run);
    expect([a.status, b.status]).toEqual(["applied", "conflict"]);
    expect(b.server).toMatchObject({ kind: "taken", canApplyMine: false });
    const res = resolveOp({ opId: bOp.opId, choice: "mine", op: { action: bOp.action, args: bOp.args }, seenVersion: (b.server as { version: string }).version }, run);
    expect(res.status).toBe("conflict");
    expect(count(`SELECT COUNT(*) n FROM episode_assessment WHERE episode_id = ?`, s.eps[0])).toBe(1);
  });

  it("two devices rate the same title from the same version: the first applies, the second conflicts", () => {
    const m = film();
    const v0 = recordVersion(m.id)!;
    const a = applyOp(op("capture.rate", { mediaId: m.id, rating: 2 }, { deviceId: "phone_1", baseVersion: v0 }), run);
    const b = applyOp(op("capture.rate", { mediaId: m.id, rating: 5 }, { deviceId: "ipad_1", baseVersion: v0 }), run);
    expect([a.status, b.status]).toEqual(["applied", "conflict"]);
    expect(db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 2 });
  });

  it("several ops on one title from one device, queued offline in a row, don't conflict with each other", () => {
    const s = show(3);
    const v0 = recordVersion(s.id)!;
    const out = applyBatch([op("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] }, { baseVersion: v0 }), op("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[1] }, { baseVersion: v0 }), op("capture.rate", { mediaId: s.id, rating: 4 }, { baseVersion: v0 })], run);
    expect(out.map((o) => o.status)).toEqual(["applied", "applied", "applied"]);
  });
});

describe("resolution is atomic, recorded and safe to repeat", () => {
  function ratingConflict() {
    const m = film();
    const v0 = recordVersion(m.id)!;
    runAction("capture.rate", { mediaId: m.id, rating: 3 });
    const o = op("capture.rate", { mediaId: m.id, rating: 5 }, { baseVersion: v0 });
    const c = applyOp(o, run);
    return { m, o, c, seen: (c.server as { version: string }).version };
  }

  it("keep server: marked resolved, nothing applied; a replay of the op then says 'resolved'", () => {
    const { m, o } = ratingConflict();
    expect(resolveOp({ opId: o.opId, choice: "server" }, run)).toMatchObject({ status: "resolved", resolution: "server" });
    expect(applyOp(o, run)).toMatchObject({ status: "resolved", resolution: "server" });
    expect(db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 3 });
    expect(db.prepare(`SELECT resolution, resolved_at IS NOT NULL r FROM sync_receipt WHERE op_id = ?`).get(o.opId)).toEqual({ resolution: "server", r: 1 });
  });

  it("apply mine: runs only if the server is still at the version you saw; otherwise it stays a conflict", () => {
    const { m, o, seen } = ratingConflict();
    runAction("capture.rate", { mediaId: m.id, rating: 1 }); // changed again meanwhile
    const stale = resolveOp({ opId: o.opId, choice: "mine", op: { action: o.action, args: o.args }, seenVersion: seen }, run);
    expect(stale.status).toBe("conflict");
    expect(stale.server).toMatchObject({ rating: 1 });
    expect(db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 1 });
    const fresh = (stale.server as { version: string }).version;
    const ok = resolveOp({ opId: o.opId, choice: "mine", op: { action: o.action, args: o.args }, seenVersion: fresh }, run);
    expect(ok).toMatchObject({ status: "duplicate", resolution: "mine" });
    expect(db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 5 });
    // repeating the resolution (reply lost) and replaying the op change nothing
    expect(resolveOp({ opId: o.opId, choice: "mine", op: { action: o.action, args: o.args }, seenVersion: fresh }, run).status).toBe("duplicate");
    expect(resolveOp({ opId: o.opId, choice: "server" }, run)).toMatchObject({ status: "duplicate", resolution: "mine" });
    expect(applyOp(o, run)).toMatchObject({ status: "duplicate", resolution: "mine" });
  });

  it("apply mine refuses an op that doesn't match the receipt", () => {
    const { o, seen } = ratingConflict();
    const r = resolveOp({ opId: o.opId, choice: "mine", op: { action: o.action, args: { ...o.args, rating: 0.5 } }, seenVersion: seen }, run);
    expect(r.status).toBe("conflict");
  });

  it("an unpinned episode is applied only to the episode you chose (the server's suggestion), once", () => {
    const s = show(3);
    const o = op("capture.nextEpisode", { mediaId: s.id });
    const c = applyOp(o, run);
    const server = c.server as { version: string; suggestion: { target: { episodeId: number } } };
    const wrong = resolveOp({ opId: o.opId, choice: "mine", op: { action: o.action, args: o.args }, seenVersion: server.version, target: { episodeId: s.eps[2] } }, run);
    expect(wrong.status).toBe("conflict");
    const ok = resolveOp({ opId: o.opId, choice: "mine", op: { action: o.action, args: o.args }, seenVersion: server.version, target: server.suggestion.target }, run);
    expect(ok.status).toBe("duplicate");
    expect([watched(s.eps[0]), watched(s.eps[1]), watched(s.eps[2])]).toEqual([1, 0, 0]);
    resolveOp({ opId: o.opId, choice: "mine", op: { action: o.action, args: o.args }, seenVersion: server.version, target: server.suggestion.target }, run);
    expect(applyOp(o, run).status).toBe("duplicate");
    expect([watched(s.eps[0]), watched(s.eps[1])]).toEqual([1, 0]);
  });

  it("a resolution whose action fails part-way leaves nothing behind and stays a conflict", () => {
    const { m, o, seen } = ratingConflict();
    const failing = (a: string, b: unknown) => {
      runAction(a, b); // writes the rating…
      throw Object.assign(new Error("invalid"), { status: 400 }); // …then fails
    };
    const r = resolveOp({ opId: o.opId, choice: "mine", op: { action: o.action, args: o.args }, seenVersion: seen }, failing);
    expect(r.status).toBe("conflict");
    expect(db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 3 });
    expect(db.prepare(`SELECT resolved_at FROM sync_receipt WHERE op_id = ?`).get(o.opId)).toEqual({ resolved_at: null });
    // a transient fault throws (the device retries) and also leaves nothing behind
    expect(() => resolveOp({ opId: o.opId, choice: "mine", op: { action: o.action, args: o.args }, seenVersion: seen }, () => { throw new Error("disk I/O"); })).toThrow();
    expect(db.prepare(`SELECT resolved_at FROM sync_receipt WHERE op_id = ?`).get(o.opId)).toEqual({ resolved_at: null });
  });

  it("a rejected op can be acknowledged (kept as a receipt), never applied", () => {
    const m = film();
    const bad = op("capture.note", { mediaId: m.id, text: " " });
    applyOp(bad, run);
    expect(resolveOp({ opId: bad.opId, choice: "mine", op: { action: bad.action, args: bad.args } }, run).status).toBe("rejected");
    expect(resolveOp({ opId: bad.opId, choice: "acknowledge" }, run)).toMatchObject({ status: "rejected", resolution: "acknowledged" });
    expect(applyOp(bad, run)).toMatchObject({ status: "rejected", resolution: "acknowledged" });
    expect(count(`SELECT COUNT(*) n FROM wiki_note`)).toBe(0);
  });

  it("unknown op ids are reported as unknown, not as saved", () => {
    expect(receiptStatus(["never_sent_abcdef"])[0].status).toBe("unknown");
    expect(resolveOp({ opId: "never_sent_abcdef", choice: "server" }, run).status).toBe("unknown");
  });
});

describe("receipts are personal records: kept, listed, and restorable", () => {
  it("are never pruned", () => {
    const m = film();
    applyOp(op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-01-01" }), run);
    db.prepare(`UPDATE sync_receipt SET received_at = '2000-01-01T00:00:00.000Z'`).run();
    expect(pruneReceipts(db, 90)).toBe(0);
    expect(count(`SELECT COUNT(*) n FROM sync_receipt`)).toBe(1);
  });

  it("after a restore that includes receipts, a device resending an applied op gets 'duplicate' (no second record)", () => {
    const m = film();
    const o = op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-02-02" });
    applyOp(o, run);
    applyOp(op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-02-03" }), run);
    const rewatchOp = op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-02-04" });
    applyOp(rewatchOp, run);
    // simulate backup → restore into a fresh database (same rows, same columns)
    const tables = ["media", "review", "watch_log", "sync_receipt"];
    const dump = Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[]]));
    const fresh = openDatabase(":memory:");
    fresh.pragma("foreign_keys = OFF");
    for (const t of tables) for (const row of dump[t]) fresh.prepare(`INSERT OR REPLACE INTO ${t} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`).run(...Object.values(row));
    fresh.pragma("foreign_keys = ON");
    setDbForTests(fresh);
    db = fresh;
    const before = count(`SELECT COUNT(*) n FROM watch_log WHERE media_id = ?`, m.id);
    expect(applyBatch([o, rewatchOp], run).map((x) => x.status)).toEqual(["duplicate", "duplicate"]);
    expect(count(`SELECT COUNT(*) n FROM watch_log WHERE media_id = ?`, m.id)).toBe(before);
  });

  it("the sync page lists real outcomes; 'open' holds unresolved conflicts and offline rejections", () => {
    const m = film();
    const v0 = recordVersion(m.id)!;
    applyOp(op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-03-01" }), run);
    runAction("capture.rate", { mediaId: m.id, rating: 3 });
    const c = op("capture.rate", { mediaId: m.id, rating: 4 }, { baseVersion: v0 });
    applyOp(c, run);
    const rj = op("capture.note", { mediaId: m.id, text: "" });
    applyOp(rj, run);
    const all = listReceipts({ filter: "all" });
    expect(all.map((r) => r.status).sort()).toEqual(["applied", "conflict", "rejected"]);
    const open = listReceipts({ filter: "open" });
    expect(open.map((r) => r.opId).sort()).toEqual([c.opId, rj.opId].sort());
    expect(open.find((r) => r.opId === c.opId)).toMatchObject({ title: "Fictional Sync Film", origin: "offline", server: { rating: 3 } });
    expect(receiptSummary()).toMatchObject({ applied: 1, openConflicts: 1, openRejected: 1 });
    resolveOp({ opId: c.opId, choice: "server" }, run);
    resolveOp({ opId: rj.opId, choice: "acknowledge" }, run);
    expect(listReceipts({ filter: "open" })).toEqual([]);
  });
});
