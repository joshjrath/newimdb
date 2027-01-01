import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import type { MediaType } from "@/lib/domain/types";

export const NOW = "2026-06-01T10:00:00.000Z";
export function tasteDb(): DB {
  const db = openDatabase(":memory:");
  setDbForTests(db);
  return db;
}
export function title(t: string, type: MediaType, o: { rating?: number | null; status?: "completed" | "watching" | "plan" | "dropped" | "on_hold" | null; genres?: string[]; year?: number; runtimeMin?: number; tags?: string[]; watchedOn?: string } = {}) {
  const m = createMedia({
    type,
    metadata: { title: t, genres: o.genres ?? [], year: o.year ?? 2020, runtimeMin: o.runtimeMin ?? null },
    review: { rating: o.rating ?? null, status: o.status === undefined ? (o.rating != null ? "completed" : "plan") : o.status, watchedOn: o.watchedOn ?? (o.rating != null ? "2026-01-10" : null) },
    ...(o.tags ? { tags: o.tags } : {}),
  } as Parameters<typeof createMedia>[0]);
  return m.id;
}
/** A library with a clear taste: loves Fantasy, dislikes Horror. */
export function seedTaste(db: DB) {
  const ids: Record<string, number> = {};
  ids.f1 = title("Dragon Vale", "movie", { rating: 5, genres: ["Fantasy", "Adventure"] });
  ids.f2 = title("Moon Court", "anime", { rating: 5, genres: ["Fantasy", "Drama"] });
  ids.f3 = title("Wyrm Road", "book", { rating: 4.5, genres: ["Fantasy"] });
  ids.f4 = title("Elder Isle", "game", { rating: 5, genres: ["Fantasy", "Adventure"] });
  ids.h1 = title("Night Cellar", "movie", { rating: 1.5, genres: ["Horror"] });
  ids.h2 = title("Pale Hall", "movie", { rating: 2, genres: ["Horror", "Drama"] });
  ids.h3 = title("Crawlspace", "tv", { rating: 1.5, genres: ["Horror"] });
  ids.c1 = title("Office Days", "tv", { rating: 3.5, genres: ["Comedy"] });
  // Unexperienced backlog.
  ids.pf = title("Stone Crown", "movie", { genres: ["Fantasy", "Adventure"], runtimeMin: 100 });
  ids.ph = title("The Basement", "movie", { genres: ["Horror"], runtimeMin: 95 });
  ids.pc = title("Sitcom Nights", "tv", { genres: ["Comedy"] });
  void db;
  return ids;
}
