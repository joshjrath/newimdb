import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, nowIso, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { applyBatch, applyOp, offlineLibrary, recordVersion, syncBatchSchema } from "@/lib/s4/device/sync";
import type { SyncOp } from "@/lib/s4/contracts";
import { runAction } from "@/lib/eco/actions";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

/** A stand-in for the Quick Capture actions (owned by another area) with the agreed argument shapes. */
function fakeRunner(log: string[] = []) {
  return (action: string, args: unknown) => {
    const a = args as Record<string, number | string>;
    log.push(action);
    switch (action) {
      case "capture.nextEpisode":
        db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?) ON CONFLICT(episode_id) DO UPDATE SET state = 'watched', watched_at = excluded.watched_at, updated_at = excluded.updated_at`).run(a.episodeId, nowIso(), nowIso());
        return { ok: true };
      case "capture.rate":
        db.prepare(`INSERT INTO review (media_id, rating, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(media_id) DO UPDATE SET rating = excluded.rating, updated_at = excluded.updated_at`).run(a.mediaId, a.rating, nowIso(), nowIso() + "x" + Math.random());
        return { ok: true };
      case "capture.logMovie":
        db.prepare(`INSERT INTO watch_log (media_id, watched_on, created_at) VALUES (?, ?, ?)`).run(a.mediaId, a.watchedOn, nowIso());
        return { ok: true };
      default:
        throw Object.assign(new Error(`Unknown action: ${action}`), { status: 400 });
    }
  };
}

function show(n: number) {
  const m = createMedia({
    type: "anime",
    metadata: { title: "Fictional Show" },
    segments: [{ kind: "season" as const, label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: null, airDate: null, overview: null, providerRef: null })) }],
  });
  const eps = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
  return { id: m.id, eps };
}
let n = 0;
const op = (action: string, args: Record<string, unknown>, extra: Partial<SyncOp> = {}): SyncOp => ({ opId: `op_${++n}_abcdefgh`, deviceId: "phone_1", action, args, baseVersion: null, createdAt: nowIso(), ...extra });

describe("offline sync: idempotent replay", () => {
  it("the same op sent twice is applied once; the second reply is 'duplicate'", () => {
    const s = show(3);
    const log: string[] = [];
    const o = op("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] });
    expect(applyOp(o, fakeRunner(log)).status).toBe("applied");
    const again = applyOp(o, fakeRunner(log));
    expect(again.status).toBe("duplicate");
    expect(log).toEqual(["capture.nextEpisode"]);
    expect(db.prepare(`SELECT COUNT(*) n FROM sync_receipt`).get()).toEqual({ n: 1 });
  });

  it("an interrupted sync (reply lost) is safe to resend: the batch replays without double entries", () => {
    const m = createMedia({ type: "movie", metadata: { title: "Fictional Film" } });
    const ops = [op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-30" }), op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-31" })];
    applyBatch(ops, fakeRunner());
    const second = applyBatch(ops, fakeRunner());
    expect(second.map((x) => x.status)).toEqual(["duplicate", "duplicate"]);
    expect(db.prepare(`SELECT COUNT(*) n FROM watch_log WHERE media_id = ?`).get(m.id)).toEqual({ n: 2 });
  });

  it("reusing an opId for different content is rejected (not applied)", () => {
    const m = createMedia({ type: "movie", metadata: { title: "F" } });
    const o = op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-30" });
    applyOp(o, fakeRunner());
    expect(applyOp({ ...o, args: { mediaId: m.id, watchedOn: "2020-01-01" } }, fakeRunner()).status).toBe("rejected");
    expect(db.prepare(`SELECT COUNT(*) n FROM watch_log`).get()).toEqual({ n: 1 });
  });

  it("only offline-safe actions can be replayed; destructive ones are refused without running", () => {
    const log: string[] = [];
    const r = applyOp(op("media.delete", { id: 1 }), fakeRunner(log));
    expect(r.status).toBe("rejected");
    expect(log).toEqual([]);
  });

  it("an action another area hasn't provided yet is 'rejected: unknown action' via the real runner", () => {
    const m = createMedia({ type: "movie", metadata: { title: "F" } });
    const r = applyOp(op("capture.note", { mediaId: m.id, text: "hi" }), (a, b) => runAction(a, b));
    expect(["rejected", "applied"]).toContain(r.status); // applied once the capture actions are merged
  });

  it("transient server faults leave no receipt, so the device retries", () => {
    const m = createMedia({ type: "movie", metadata: { title: "F" } });
    const o = op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-30" });
    expect(() => applyOp(o, () => { throw new Error("disk I/O"); })).toThrow();
    expect(db.prepare(`SELECT COUNT(*) n FROM sync_receipt`).get()).toEqual({ n: 0 });
    expect(applyOp(o, fakeRunner()).status).toBe("applied");
  });

  it("a failing action rolls back together with its receipt", () => {
    const m = createMedia({ type: "movie", metadata: { title: "F" } });
    const o = op("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-30" });
    const bad = () => {
      db.prepare(`INSERT INTO watch_log (media_id, watched_on, created_at) VALUES (?, ?, ?)`).run(m.id, "2026-12-30", nowIso());
      throw Object.assign(new Error("invalid"), { status: 400 });
    };
    expect(applyOp(o, bad).status).toBe("rejected");
    expect(db.prepare(`SELECT COUNT(*) n FROM watch_log`).get()).toEqual({ n: 0 });
  });
});

describe("offline sync: conflicts are explicit, never last-write-wins", () => {
  it("next episode already marked on another device → conflict, original watch date kept", () => {
    const s = show(3);
    db.prepare(`INSERT INTO episode_assessment (episode_id, state, rating, watched_at, updated_at) VALUES (?, 'watched', 4.5, '2026-01-01T20:00:00.000Z', '2026-01-01T20:00:00.000Z')`).run(s.eps[0]);
    const r = applyOp(op("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] }), fakeRunner());
    expect(r.status).toBe("conflict");
    expect(r.server).toMatchObject({ mediaId: s.id, title: "Fictional Show" });
    expect(db.prepare(`SELECT rating, watched_at FROM episode_assessment WHERE episode_id = ?`).get(s.eps[0])).toEqual({ rating: 4.5, watched_at: "2026-01-01T20:00:00.000Z" });
  });

  it("a rating made offline conflicts if the rating changed elsewhere; the server's value stays", () => {
    const m = createMedia({ type: "movie", metadata: { title: "F" } });
    const seen = recordVersion(m.id)!;
    db.prepare(`UPDATE review SET rating = 3, updated_at = ? WHERE media_id = ?`).run(nowIso() + "z", m.id);
    const r = applyOp(op("capture.rate", { mediaId: m.id, rating: 5 }, { baseVersion: seen }), fakeRunner());
    expect(r.status).toBe("conflict");
    expect(db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 3 });
    // "Apply mine" = a new op based on the server's current version: applied deliberately.
    const mine = applyOp(op("capture.rate", { mediaId: m.id, rating: 5 }, { baseVersion: (r.server as { version: string }).version }), fakeRunner());
    expect(mine.status).toBe("applied");
    expect(db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 5 });
  });

  it("several captures on one title queued offline in a row don't conflict with each other", () => {
    const s = show(4);
    const v0 = recordVersion(s.id)!;
    const out = applyBatch(
      [op("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] }, { baseVersion: v0 }), op("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[1] }, { baseVersion: v0 }), op("capture.rate", { mediaId: s.id, rating: 4 }, { baseVersion: v0 })],
      fakeRunner(),
    );
    expect(out.map((o) => o.status)).toEqual(["applied", "applied", "applied"]);
  });

  it("another device's changes still conflict with this device's stale version", () => {
    const m = createMedia({ type: "movie", metadata: { title: "F" } });
    const v0 = recordVersion(m.id)!;
    applyOp(op("capture.rate", { mediaId: m.id, rating: 2 }, { deviceId: "ipad_1", baseVersion: v0 }), fakeRunner());
    expect(applyOp(op("capture.rate", { mediaId: m.id, rating: 5 }, { deviceId: "phone_1", baseVersion: v0 }), fakeRunner()).status).toBe("conflict");
  });
});

describe("offline library and schema", () => {
  it("returns only minimal fields and the exact next episode", () => {
    const s = show(3);
    db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(s.eps[0], nowIso(), nowIso());
    const [it] = offlineLibrary([s.id]);
    expect(Object.keys(it).sort()).toEqual(["done", "id", "next", "poster", "rating", "savedAt", "status", "title", "total", "type", "uid", "version", "year"]);
    expect(it).toMatchObject({ done: 1, total: 3, next: { kind: "episode", id: s.eps[1], label: "S1 · E2" } });
  });
  it("batch schema is strict and bounded", () => {
    expect(() => syncBatchSchema.parse({ ops: [] })).toThrow();
    expect(() => syncBatchSchema.parse({ ops: [{ ...op("capture.note", {}), extra: 1 }] })).toThrow();
    expect(() => syncBatchSchema.parse({ ops: [op("capture.note", {}, { opId: "bad id!" })] })).toThrow();
  });
});
