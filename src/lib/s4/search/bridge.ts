import type { DB } from "../../db";

/**
 * INTEGRATION POINT (Sprint 05, BRIDGE area): approved cross-platform records for Search.
 *
 * Search may only ever show bridge records the owner has authorised, from a connection that is
 * still permitted, for a scope that is still granted, and that are not deleted or hidden by the
 * connection's retention setting. That decision belongs to the Bridge area, which provides
 * `authorizedBridgeRecords(kind)`. Until it is wired here this returns NOTHING: no bridge record
 * is indexed or shown by default. To wire it:
 *
 *   import { authorizedBridgeRecords } from "../../s5/bridge/records"; // (or wherever it lives)
 *   return authorizedBridgeRecords(undefined, db).map((r) => ({ ref: String(r.id), title: r.title, body: r.summary ?? "", href: r.href ?? null, subtitle: `From ${r.originApp}` }));
 *
 * The same function is called again at response time, so a record whose permission was revoked
 * after indexing is never returned (the index row is dropped as "gone").
 */
export interface BridgeSearchRecord { ref: string; title: string; body: string; href: string | null; subtitle: string }

let provider: ((db: DB) => BridgeSearchRecord[]) | null = null;

/** The Bridge area (or the integrator) registers the authorised-records function here. */
export function registerBridgeSearchProvider(fn: ((db: DB) => BridgeSearchRecord[]) | null) {
  provider = fn;
}

export function bridgeSearchRecords(db: DB): BridgeSearchRecord[] {
  if (!provider) return [];
  try {
    return provider(db);
  } catch {
    return []; // fail closed: nothing from other apps rather than something unauthorised
  }
}
