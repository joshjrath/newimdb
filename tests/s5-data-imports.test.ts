import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { applyImport, previewImport, rollbackImport, getBatch } from "@/lib/s4/imports/engine";
import { IMPORT_SOURCES, type ImportSource } from "@/lib/s4/imports/types";

const fx = (f: string) => readFileSync(path.join(__dirname, "fixtures/imports", f), "utf8");
const FILES: Record<ImportSource, string> = {
  steam: "steam-owned-games.json", playstation: "playstation.csv", xbox: "xbox.csv", anilist: "anilist.json", mal: "mal.xml",
  letterboxd: "letterboxd-diary.csv", goodreads: "goodreads.csv", storygraph: "storygraph.csv",
};
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
/** Every table that holds titles, activity or personal values (import bookkeeping excluded), row by row. */
function activity() {
  const t = ["media", "review", "watch_log", "episode_assessment", "activity_session", "reading_mark", "run", "media_external_id", "media_creator", "history_event"];
  return Object.fromEntries(t.map((n) => [n, db.prepare(`SELECT * FROM ${n} ORDER BY rowid`).all()]));
}
const importFile = (source: ImportSource, text: string) => {
  const p = previewImport(source, text);
  const res = applyImport(p.batchId);
  return { p, res };
};

describe("importing the same file twice never duplicates anything (every format)", () => {
  for (const source of IMPORT_SOURCES)
    it(source, () => {
      const text = fx(FILES[source]);
      const first = importFile(source, text);
      expect(first.res.created).toBeGreaterThan(0);
      const after1 = activity();
      const records1 = db.prepare(`SELECT COUNT(*) n FROM import_record`).get();
      const second = importFile(source, text);
      expect(second.res.created, "no title created twice").toBe(0);
      expect(second.res.filled).toBe(0);
      expect(second.p.counts.create).toBe(0);
      expect(activity()).toEqual(after1);
      expect(db.prepare(`SELECT COUNT(*) n FROM import_record`).get()).toEqual(records1);
      // every imported row carries its content fingerprint
      const fps = db.prepare(`SELECT json_extract(payload, '$.fp') fp FROM import_record`).all() as { fp: string | null }[];
      expect(fps.every((r) => typeof r.fp === "string" && r.fp.length === 32)).toBe(true);
    });
});

describe("stable matching and duplicate detection", () => {
  it("a re-export with different ids (same entries) is recognised by fingerprint and skipped", () => {
    importFile("letterboxd", fx(FILES.letterboxd));
    const before = activity();
    const reexport = fx(FILES.letterboxd).replace(/fict00/g, "renamed00");
    const { p, res } = importFile("letterboxd", reexport);
    expect(res.created).toBe(0);
    expect(p.counts.unchanged).toBe(2);
    expect(activity()).toEqual(before);
    const page = getBatch(p.batchId).summary.items;
    expect(page.every((i) => i.duplicateOf?.startsWith("https://boxd.it/fict00"))).toBe(true);
  });

  it("the same title twice in one file is created once; the second diary date becomes a rewatch, once", () => {
    const csv = `Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date
2026-05-02,Velvet Static,2025,https://boxd.it/fict101,4,,,2026-05-01
2026-07-02,Velvet Static,2025,https://boxd.it/fict102,4.5,Yes,,2026-07-01
`;
    const { res } = importFile("letterboxd", csv);
    expect(res.created).toBe(1);
    expect(db.prepare(`SELECT COUNT(*) n FROM media`).get()).toEqual({ n: 1 });
    expect(db.prepare(`SELECT watched_on, rating FROM watch_log`).all()).toEqual([{ watched_on: "2026-07-01", rating: 4.5 }]);
    expect(db.prepare(`SELECT watched_on, rating FROM review`).get()).toEqual({ watched_on: "2026-05-01", rating: 4 });
    // history records the import as such (never as if it was logged live)
    expect(db.prepare(`SELECT kind, source, occurred_at FROM history_event`).all()).toEqual([{ kind: "rewatch_logged", source: "import", occurred_at: "2026-07-01" }]);
    const before = activity();
    importFile("letterboxd", csv);
    expect(activity()).toEqual(before);
  });

  it("a diary date on a title you already dated adds a rewatch without touching your date or rating; declining adds nothing", () => {
    const m = createMedia({ type: "movie", metadata: { title: "The Long Orchard", year: 2024 }, review: { rating: 5, watchedOn: "2020-01-01", status: "completed" } });
    const p = previewImport("letterboxd", fx(FILES.letterboxd));
    const row = getBatch(p.batchId).summary.items.find((i) => i.item.title === "The Long Orchard")!;
    expect(row.matchBy).toBe("title_year");
    expect(row.conflicts.map((c) => c.field).sort()).toEqual(["rating", "watchedOn"]);
    expect(row.activity).toMatchObject({ on: "2026-06-10", exists: false });
    const other = getBatch(p.batchId).summary.items.find((i) => i.item.title === "Velvet Static")!;
    applyImport(p.batchId, [{ n: row.n, action: "link", activity: false }, { n: other.n, action: "skip" }]);
    expect(db.prepare(`SELECT COUNT(*) n FROM watch_log`).get()).toEqual({ n: 0 });
    const m2 = createMedia({ type: "movie", metadata: { title: "Velvet Static", year: 2025 }, review: { rating: 2, watchedOn: "2019-05-05" } });
    const p3 = previewImport("letterboxd", `Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\n2026-05-02,Velvet Static,2025,https://boxd.it/fict201,4,,,2026-05-01\n`);
    applyImport(p3.batchId);
    expect(db.prepare(`SELECT rating, watched_on FROM review WHERE media_id = ?`).get(m2.id)).toEqual({ rating: 2, watched_on: "2019-05-05" });
    expect(db.prepare(`SELECT watched_on FROM watch_log WHERE media_id = ?`).all(m2.id)).toEqual([{ watched_on: "2026-05-01" }]);
    expect(db.prepare(`SELECT rating, watched_on FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 5, watched_on: "2020-01-01" });
    // rolling that batch back removes exactly the watch it added
    rollbackImport(p3.batchId);
    expect(db.prepare(`SELECT COUNT(*) n FROM watch_log WHERE media_id = ?`).get(m2.id)).toEqual({ n: 0 });
  });

  it("incremental: a later export with one new entry imports only that entry", () => {
    importFile("goodreads", fx(FILES.goodreads));
    const more = fx(FILES.goodreads).trimEnd() + `\n5000003,Lantern Sea,Ada Fictional,"=""""","=""""",4,3.9,2024,2024,2026/03/03,2026/03/01,,read,,1\n`;
    const { res, p } = importFile("goodreads", more);
    expect(res.created).toBe(1);
    expect(p.counts.unchanged).toBe(2);
  });

  it("title-only matches are suggestions (skipped until you decide); external ids win over titles", () => {
    createMedia({ type: "anime", metadata: { title: "Starlit Vanguard" } }); // no year: title only
    const ext = createMedia({ type: "anime", metadata: { title: "Completely Different Name", malId: 880001 } });
    const p = previewImport("mal", fx(FILES.mal));
    const row = getBatch(p.batchId).summary.items.find((i) => i.item.externalId === "anime:880001")!;
    expect(row).toMatchObject({ mediaId: ext.id, matchBy: "provider_id", proposed: "link" });
  });
});
