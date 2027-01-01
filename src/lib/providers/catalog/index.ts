import { adaptersFor, ADAPTERS } from "./adapters";
import { runSearch, type CatalogKind, type CatalogResult } from "./core";

export * from "./core";
export { ADAPTERS } from "./adapters";

/** Search every adapter for a kind. Each answers with its own status; one failing never hides another. */
export async function searchCatalog(kind: CatalogKind, q: string): Promise<CatalogResult[]> {
  const query = q.trim().slice(0, 120);
  if (!query) return [];
  return Promise.all(adaptersFor(kind).map((a) => runSearch(a, kind, query)));
}

/** Which catalogue providers are ready (for Settings and the unavailable states). */
export const catalogStatus = () => ADAPTERS.map((a) => ({ name: a.name, kinds: a.kinds, attribution: a.attribution, missing: a.missingConfig() }));
