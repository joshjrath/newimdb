import { z } from "zod";
import { ownerApi } from "@/lib/guard";
import { searchCatalog } from "@/lib/providers/catalog";

const kind = z.enum(["game", "book", "manga", "comic"]);

/** Catalogue search for games, books, manga and comics. Only the typed words go to providers. */
export const GET = ownerApi(async (req) => {
  const p = new URL(req.url).searchParams;
  return { results: await searchCatalog(kind.parse(p.get("kind")), (p.get("q") ?? "").slice(0, 120)) };
});
