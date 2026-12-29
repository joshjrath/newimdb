import { ownerApi } from "@/lib/guard";
import { catalogSize, catalogState, runCatalog } from "@/lib/repo/catalog";

/** The anime catalogue's build progress, and a way to start a refresh now. */
export const GET = ownerApi(async () => ({ ...catalogState(), size: catalogSize() }));
export const POST = ownerApi(async () => {
  void runCatalog();
  return { ...catalogState(), size: catalogSize() };
});
