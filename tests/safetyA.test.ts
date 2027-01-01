import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { getDb } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { setTopList } from "@/lib/repo/rankings";
import { listMergeLog, mergeEntries, resolveConflict } from "@/lib/repo/safeMerge";
import { findDuplicates } from "@/lib/repo/duplicates";
import { buildInventory, compareInventories, VOLATILE_TABLES } from "@/lib/backup/inventory";
import { jobAllowed, listJobs, runJob } from "@/lib/jobs";

const env = process.env as Record<string, string | undefined>;
const saved = { EPISODE_SYNC: env.EPISODE_SYNC, BACKGROUND_JOBS: env.BACKGROUND_JOBS, DATA_FREEZE: env.DATA_FREEZE };
beforeEach(() => {
  freshDb();
  delete env.EPISODE_SYNC;
  delete env.BACKGROUND_JOBS;
  delete env.DATA_FREEZE;
  (globalThis as { __jobStatus?: unknown; __jobRunning?: unknown }).__jobStatus = undefined;
  (globalThis as { __jobRunning?: unknown }).__jobRunning = undefined;
});
afterEach(() => Object.assign(env, saved));

const top = (kind: string) => (getDb().prepare(`SELECT media_id FROM ranking_item WHERE kind = ? ORDER BY position`).all(kind) as { media_id: number }[]).map((r) => r.media_id);

describe("merge safety", () => {
  it("never merges different formats, and never proposes them as duplicates", () => {
    const db = getDb();
    const film = createMedia({ type: "movie", metadata: { title: "Dune", year: 2021 } });
    const book = db.prepare(`INSERT INTO media (uid, type, title, year, created_at, updated_at) VALUES ('b1', 'book', 'Dune', 2021, 'x', 'x') RETURNING id`).get() as { id: number };
    expect(() => mergeEntries(db, film.id, book.id, "duplicate")).toThrow(/different formats/);
    expect(findDuplicates().some((g) => [g.keep.id, ...g.remove.map((r) => r.id)].includes(book.id))).toBe(false);
  });

  it("switching a ranking conflict really moves the title, and switching back restores it", () => {
    const db = getDb();
    const a = createMedia({ type: "movie", metadata: { title: "A" }, review: { status: "completed" } });
    const keep = createMedia({ type: "movie", metadata: { title: "Twin", imdbId: "tt9" }, review: { status: "completed" } });
    const b = createMedia({ type: "movie", metadata: { title: "B" }, review: { status: "completed" } });
    const other = createMedia({ type: "movie", metadata: { title: "Twin", imdbId: "tt9" }, review: { status: "completed" } });
    setTopList("movie", [a.id, b.id, keep.id, other.id]);
    // Give the other copy a better position than the kept one.
    db.prepare(`UPDATE ranking_item SET position = -1 WHERE media_id = ?`).run(other.id);
    const r = mergeEntries(db, keep.id, other.id, "duplicate");
    const c = r.conflicts.findIndex((x) => x.kind === "ranking");
    expect(c).toBeGreaterThanOrEqual(0);
    expect(top("movie")).toEqual([a.id, b.id, keep.id]);
    resolveConflict(r.logId!, c, "use_other");
    expect(top("movie")[0]).toBe(keep.id); // now first, where the other copy was
    expect(new Set(top("movie"))).toEqual(new Set([a.id, b.id, keep.id]));
    resolveConflict(r.logId!, c, "use_other");
    expect(top("movie")).toEqual([a.id, b.id, keep.id]);
  });

  it("never marks a conflict resolved when its value couldn't be applied", () => {
    const db = getDb();
    const e = (n: number) => ({ number: n, title: null, airDate: null, overview: null, providerRef: null });
    const seg = [{ kind: "season" as const, label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 1, episodes: [e(1)] }];
    const keep = createMedia({ type: "tv", metadata: { title: "S", imdbId: "tt5" }, segments: seg });
    const other = createMedia({ type: "tv", metadata: { title: "S", imdbId: "tt5" }, segments: seg });
    setAssessment(keep.id, getMediaDetail(keep.id)!.segments[0].episodes[0].id, { state: "watched", rating: 5 });
    setAssessment(other.id, getMediaDetail(other.id)!.segments[0].episodes[0].id, { state: "watched", rating: 2 });
    const r = mergeEntries(db, keep.id, other.id, "duplicate");
    const i = r.conflicts.findIndex((x) => x.kind === "episode" && x.field === "rating");
    // The episode loses its watched mark: the rating can't be switched in.
    db.prepare(`UPDATE episode_assessment SET state = 'unwatched', rating = NULL`).run();
    expect(() => resolveConflict(r.logId!, i, "use_other")).toThrow(/no longer marked watched/);
    expect(listMergeLog()[0].conflicts[i].resolved).toBeUndefined();
    expect(listMergeLog()[0].resolvedAt).toBeNull();
    // Acknowledging keeps the kept value and records the choice; the other value stays on record.
    resolveConflict(r.logId!, i, "keep");
    const after = listMergeLog()[0];
    expect(after.conflicts[i].resolved).toBeTruthy();
    expect(after.conflicts[i].other).toBe(2);
  });
});

describe("fingerprints", () => {
  it("treat provider ids and values you typed into locked fields as personal", () => {
    expect(VOLATILE_TABLES.has("media_external_id")).toBe(false);
    const db = getDb();
    const m = createMedia({ type: "movie", metadata: { title: "Mine", imdbId: "tt42", overview: "My words", lockedFields: ["overview"] } });
    const before = buildInventory(db);
    expect(before.personal.externalIds.count).toBeGreaterThan(0);
    db.prepare(`DELETE FROM media_external_id WHERE media_id = ?`).run(m.id);
    expect(compareInventories(before, buildInventory(db)).personal.map((p) => p.domain)).toContain("externalIds");
    const b2 = buildInventory(db);
    db.prepare(`UPDATE media SET overview = 'Changed' WHERE id = ?`).run(m.id);
    const d = compareInventories(b2, buildInventory(db));
    expect(d.personal.map((p) => p.domain)).toContain("lockedFieldValues");
    expect(d.titleDomainsChanged[Object.keys(d.titleDomainsChanged)[0]]).toContain("lockedFieldValues");
  });
});

describe("background jobs", () => {
  it("EPISODE_SYNC=off stops only the episode check", () => {
    env.EPISODE_SYNC = "off";
    expect(jobAllowed("episodes")).toBe(false);
    expect(jobAllowed("posters")).toBe(true);
  });

  it("report running until background work really settles, then its true outcome", async () => {
    let finish!: () => void;
    const work = new Promise<number>((r) => (finish = () => r(3)));
    expect(runJob("posters", () => work)).toBe("running");
    expect(listJobs().find((j) => j.key === "posters")!.outcome).toBe("running");
    expect(runJob("posters", () => 1)).toBe("busy"); // never twice at once
    finish();
    await work;
    await new Promise((r) => setTimeout(r, 0));
    expect(listJobs().find((j) => j.key === "posters")!.outcome).toBe("ok");
    expect(runJob("imdb", () => null)).toBe("nothing_to_do");
    runJob("catalog", () => Promise.reject(new Error("AniList down")));
    await new Promise((r) => setTimeout(r, 0));
    const c = listJobs().find((j) => j.key === "catalog")!;
    expect(c.outcome).toBe("failed");
    expect(c.lastError).toMatch(/AniList down/);
  });

  it("keeps destructive jobs frozen even when run on demand", () => {
    expect(runJob("duplicates", () => 1, { force: true })).toBe("not_allowed");
  });
});
