import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { PARSERS, toStars } from "@/lib/s4/imports/parsers";
import { applyImport, batchPage, previewImport, rollbackImport, discardPreview, getBatch } from "@/lib/s4/imports/engine";
import { sourceStatuses, fetchSteamOwnedGames } from "@/lib/s4/imports/status";
import { runAction } from "@/lib/eco/actions";

const fx = (f: string) => readFileSync(path.join(__dirname, "fixtures/imports", f), "utf8");
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
/** Everything except history/volatile bookkeeping, row by row. */
const VOLATILE = new Set(["audit_event", "import_batch", "schema_version"]);
function snapshot() {
  const out: Record<string, unknown[]> = {};
  for (const { name } of db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_index%'`).all() as { name: string }[]) {
    if (VOLATILE.has(name)) continue;
    out[name] = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
  }
  return out;
}
const review = (id: number) => db.prepare(`SELECT rating, status, watched_on, body FROM review WHERE media_id = ?`).get(id) as Record<string, unknown>;

describe("parsers (fictional fixtures)", () => {
  it("parses every supported export", () => {
    expect(PARSERS.steam(fx("steam-owned-games.json")).map((g) => g.title)).toContain("Lanternfall Chronicles");
    expect(PARSERS.steam(fx("steam-owned-games.json"))[0].fields.playtimeMin).toBe(1835);
    expect(PARSERS.playstation(fx("playstation.csv"))[0]).toMatchObject({ kind: "game", fields: { achievements: { done: 34, total: 51 }, playtimeMin: 2490, status: "completed" } });
    expect(PARSERS.xbox(fx("xbox.csv"))[0].fields.platform).toBe("Xbox Series X");
    const ani = PARSERS.anilist(fx("anilist.json"));
    expect(ani.map((a) => [a.kind, a.fields.rating])).toEqual([["anime", 4.5], ["manga", null], ["anime", null]]);
    expect(ani[0].ids).toEqual({ anilist: 990001, mal: 880001 });
    const mal = PARSERS.mal(fx("mal.xml"));
    expect(mal.map((m) => m.fields.status)).toEqual(["completed", "watching", "watching"]);
    expect(mal[1].fields.watchedOn).toBeNull(); // 0000-00-00 is "no date", never invented
    expect(PARSERS.goodreads(fx("goodreads.csv"))[0]).toMatchObject({ kind: "book", year: 2020, ids: { isbn: "9780000000011" }, fields: { rating: 5, watchedOn: "2026-01-18", creator: "Imani Vell" } });
    expect(PARSERS.storygraph(fx("storygraph.csv")).map((b) => b.fields.rating)).toEqual([4.5, null]);
    expect(PARSERS.storygraph(fx("storygraph.csv"))[1].fields.status).toBe("dropped");
    expect(PARSERS.letterboxd(fx("letterboxd-diary.csv"))[0]).toMatchObject({ kind: "movie", year: 2025, fields: { rating: 4 } });
  });
  it("rejects malformed files and XML entity tricks", () => {
    expect(() => PARSERS.steam("not json")).toThrow(/GetOwnedGames/);
    expect(() => PARSERS.goodreads("a,b\n1,2")).toThrow(/Goodreads/);
    expect(() => PARSERS.mal(`<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><myanimelist></myanimelist>`)).toThrow(/not accepted/);
  });
  it("converts scales to half stars without inventing ratings", () => {
    expect(toStars(0, 10)).toBeNull();
    expect(toStars(7, 10)).toBe(3.5);
    expect(toStars(85, 100)).toBe(4.5);
    expect(toStars(4.25, 5)).toBe(4.5); // ties round up to the nearer half star
    expect(toStars(4.2, 5)).toBe(4);
  });
  it("labels source status honestly", () => {
    expect(sourceStatuses({}).find((s) => s.source === "steam")!.status).toBe("unconfigured");
    expect(sourceStatuses({ STEAM_API_KEY: "x", STEAM_ID: "76561190000000000" }).find((s) => s.source === "steam")!.status).toBe("live");
    expect(sourceStatuses({}).find((s) => s.source === "goodreads")!.status).toBe("file");
  });
  it("live Steam fetch refuses without configuration and uses only the documented HTTPS endpoint", async () => {
    await expect(fetchSteamOwnedGames({})).rejects.toThrow(/isn't configured/);
    let seen = "";
    const txt = await fetchSteamOwnedGames({ STEAM_API_KEY: "k", STEAM_ID: "76561190000000000" }, (async (u: string) => {
      seen = u;
      return new Response(fx("steam-owned-games.json"));
    }) as unknown as typeof fetch);
    expect(seen.startsWith("https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/")).toBe(true);
    expect(PARSERS.steam(txt)).toHaveLength(4);
  });
});

describe("workflow: game import without changing ratings", () => {
  it("links existing games, creates new ones, never touches your rating/status/review", () => {
    const mine = createMedia({ type: "game", metadata: { title: "Lanternfall Chronicles" }, review: { rating: 4.5, status: "completed", body: "My own words." } });
    const before = review(mine.id);
    const p = previewImport("steam", fx("steam-owned-games.json"));
    expect(p.counts).toMatchObject({ total: 4, create: 3, review: 1, skip: 1 }); // name-only match waits for you
    // Preview is a dry run: library untouched apart from the batch record.
    expect(db.prepare(`SELECT COUNT(*) n FROM media`).get()).toEqual({ n: 1 });
    const r = applyImport(p.batchId, [{ n: 0, action: "link", fill: ["rating", "status", "review"] }]);
    expect(r).toMatchObject({ created: 3, linked: 1, filled: 0 });
    expect(review(mine.id)).toEqual(before);
    // Playtime is kept as reference only: no recorded sessions were invented.
    expect(db.prepare(`SELECT COUNT(*) n FROM activity_session`).get()).toEqual({ n: 0 });
    const rec = db.prepare(`SELECT payload FROM import_record WHERE source = 'import:steam' AND external_id = '9000001'`).get() as { payload: string };
    expect(JSON.parse(rec.payload).incoming.playtimeMin).toBe(1835);
    expect(db.prepare(`SELECT media_id FROM media_external_id WHERE provider = 'steam' AND external_id = '9000001'`).get()).toEqual({ media_id: mine.id });
  });

  it("conflicts keep yours; empty fields fill only when approved", () => {
    const a = createMedia({ type: "anime", metadata: { title: "Starlit Vanguard", year: 2024 }, review: { rating: 3, status: "completed" } });
    const p = previewImport("anilist", fx("anilist.json"));
    const row = batchPage(p.batchId, { filter: "link" }).items[0];
    expect(row.conflicts).toEqual([{ field: "rating", yours: 3, incoming: 4.5 }]);
    expect(row.fills.map((f) => f.field)).toEqual(["watchedOn", "review"]);
    applyImport(p.batchId, [{ n: row.n, action: "link", fill: ["rating", "watchedOn"] }]);
    expect(review(a.id)).toEqual({ rating: 3, status: "completed", watched_on: "2026-03-09", body: "" });
  });

  it("re-import is incremental and title-only matches wait for you", () => {
    createMedia({ type: "book", metadata: { title: "The Cartographer of Ash" } }); // no year → name-only
    const p = previewImport("goodreads", fx("goodreads.csv"));
    const first = batchPage(p.batchId).items[0];
    expect(first.matchBy).toBe("title_only");
    expect(first.proposed).toBe("skip");
    applyImport(p.batchId);
    const p2 = previewImport("goodreads", fx("goodreads.csv"));
    expect(p2.counts.unchanged).toBe(1); // the created "Quiet Engines" is unchanged now
  });

  it("rollback restores the exact prior state, and refuses if you've edited since", () => {
    const mine = createMedia({ type: "movie", metadata: { title: "Velvet Static", year: 2025 } });
    const base = snapshot();
    const p = previewImport("letterboxd", fx("letterboxd-diary.csv"));
    applyImport(p.batchId, [{ n: 0, action: "link", fill: ["rating", "watchedOn"] }]);
    expect(review(mine.id).rating).toBe(4);
    expect(snapshot()).not.toEqual(base);
    const r = rollbackImport(p.batchId);
    expect(r.alreadyRolledBack).toBe(false);
    expect(snapshot()).toEqual(base);
    expect(rollbackImport(p.batchId).alreadyRolledBack).toBe(true);

    const p2 = previewImport("letterboxd", fx("letterboxd-diary.csv"));
    applyImport(p2.batchId);
    const created = db.prepare(`SELECT id FROM media WHERE title = 'The Long Orchard'`).get() as { id: number };
    db.prepare(`UPDATE review SET rating = 5, updated_at = '2999-01-01T00:00:00.000Z' WHERE media_id = ?`).run(created.id);
    const mid = snapshot();
    expect(() => rollbackImport(p2.batchId)).toThrow(/changed 1 of these titles/);
    expect(snapshot()).toEqual(mid);
    expect(getBatch(p2.batchId).status).toBe("applied");
  });

  it("applies once; previews can be discarded; works through the owner action API", () => {
    const p = runAction("import.preview", { source: "xbox", text: fx("xbox.csv"), fileName: "xbox.csv" }) as { batchId: number };
    expect(runAction("import.page", { batchId: p.batchId })).toMatchObject({ total: 1 });
    runAction("import.apply", { batchId: p.batchId, decisions: [] });
    expect(() => runAction("import.apply", { batchId: p.batchId, decisions: [] })).toThrow(/already applied/);
    const q = previewImport("playstation", fx("playstation.csv"));
    expect(discardPreview(q.batchId)).toEqual({ discarded: true });
    expect(() => runAction("import.preview", { source: "nope", text: "" })).toThrow();
  });
});
