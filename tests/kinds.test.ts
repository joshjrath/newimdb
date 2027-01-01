import { describe, expect, it } from "vitest";
import { availableKinds, can, kind, kindBySlug, MEDIA_KINDS } from "@/lib/media/kinds";
import { MEDIA_TYPES, TYPE_TO_CATEGORY, CATEGORY_LABEL } from "@/lib/domain/types";
import { openDatabase } from "@/lib/db";

describe("media kind registry", () => {
  it("offers exactly the kinds the database can store", () => {
    expect(availableKinds().map((k) => k.key)).toEqual([...MEDIA_TYPES]);
    const db = openDatabase(":memory:");
    const sql = (db.prepare(`SELECT sql FROM sqlite_master WHERE name = 'media'`).get() as { sql: string }).sql;
    for (const k of MEDIA_KINDS) expect(sql.includes(`'${k.key}'`)).toBe(k.available);
  });
  it("agrees with existing routes and labels", () => {
    for (const k of availableKinds()) {
      expect(TYPE_TO_CATEGORY[k.key as "movie"]).toBe(k.slug);
      expect(CATEGORY_LABEL[k.slug as "movies"]).toBe(k.plural);
      expect(kindBySlug(k.slug)).toBe(k);
    }
  });
  it("describes capabilities rather than faking other kinds", () => {
    expect(can("anime", "filler")).toBe(true);
    expect(can("movie", "unitRatings")).toBe(false);
    expect(kind("game")?.progress).toBe("hour");
    expect(kind("book")?.verb.doing).toBe("Reading");
  });
});
