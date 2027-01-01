import type { DB } from "../../db";
import { authorizedBridgeRecords } from "../../s5/bridge/permissions";
import { APP_LABEL, IMPORT_RESOURCES } from "../bridge/protocol";

/**
 * INTEGRATION POINT (Sprint 05, BRIDGE area): approved cross-platform records for Search.
 *
 * Search may only ever show bridge records the owner has authorised, from a connection that is
 * still permitted, for a scope that is still granted, and that are not deleted or hidden by the
 * connection's retention setting. That decision belongs to the Bridge area, which provides
 * `authorizedBridgeRecords(kind)` (src/lib/s5/bridge/permissions.ts). It is wired below for a
 * deliberately small set of kinds: interests, entertainment goals and research topics. Kinds that
 * name other people (shared_interest) or carry work items (research_request, content_context) and
 * calendar-shaped kinds are NOT searchable. Records from the mock counterpart say so.
 *
 * The same function is called again at response time, so a record whose permission was revoked
 * after indexing is never returned (the index row is dropped as "gone").
 */
export interface BridgeSearchRecord { ref: string; title: string; body: string; href: string | null; subtitle: string }

/** Which authorised kinds Search may show. */
export const SEARCHABLE_BRIDGE_KINDS = ["interest", "entertainment_goal", "research_priority"] as const;
const pick = (d: Record<string, unknown>, keys: string[]) => {
  for (const k of keys) if (typeof d[k] === "string" && (d[k] as string).trim()) return (d[k] as string).trim();
  return "";
};
export function authorizedBridgeSearch(db: DB): BridgeSearchRecord[] {
  return SEARCHABLE_BRIDGE_KINDS.flatMap((kind) =>
    authorizedBridgeRecords<Record<string, unknown>>(kind, db, 200).flatMap((r) => {
      const title = pick(r.data, ["title", "topic", "name", "label", "interest"]);
      if (!title) return [];
      const from = APP_LABEL[r.originApp] ?? r.originApp;
      return [{
        ref: `${r.id}`,
        title: title.slice(0, 200),
        body: pick(r.data, ["note", "description", "summary", "priority"]).slice(0, 500),
        href: "/studio/connections",
        subtitle: `${IMPORT_RESOURCES[kind].label} · from ${from}${r.provenance === "mock" ? " (mock data)" : ""}`,
      }];
    }),
  );
}

let provider: ((db: DB) => BridgeSearchRecord[]) | null = authorizedBridgeSearch;

/** Replace (or, with null, switch off) the provider. The default is authorizedBridgeSearch. */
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
