import { z } from "zod";
import { def, id, txt, type Def } from "../../eco/actionKit";
import { getDb } from "../../db";
import { IMPORT_SOURCES } from "../../s4/imports/types";
import { applyImport, batchPage, discardPreview, listBatches, previewImport, rollbackImport } from "../../s4/imports/engine";
import { sourceStatuses } from "../../s4/imports/status";
import { COUNTERPART_APPS } from "../../s4/bridge/protocol";
import { createConnection, disconnect, getWatchlistSelection, rotateToken, setBaseUrl, setOutboundToken, setPaused, setScope, setWatchlistSelection } from "../../s4/bridge/connections";
import { bridgeStatus, history, importedCopies } from "../../s4/bridge/status";
import { leisureWindows, researchPriorities, researchSuggestions, vacations } from "../../s4/bridge/suggestions";

const field = z.enum(["rating", "status", "watchedOn", "review"]);

/**
 * External imports (import.*) and the Ecosystem Bridge (bridge.*). Owner only (POST /api/eco).
 * Network operations (live Steam fetch, synthetic test, sync now) are in POST /api/bridge/owner.
 */
export const ACTIONS_S4_BRIDGE: Record<string, Def<z.ZodTypeAny>> = {
  "import.sources": def(z.object({}).strict(), () => sourceStatuses()),
  "import.list": def(z.object({}).strict(), () => listBatches()),
  /** Dry run: nothing in your library changes. */
  /** provenance (Sprint 05): "file" = your own export (default), "fixture" = test/sample file, "mock" = synthetic data. Live only comes from a live fetch. */
  "import.preview": def(z.object({ source: z.enum(IMPORT_SOURCES), text: z.string().min(1).max(25_000_000), fileName: txt(200).nullable().optional(), provenance: z.enum(["file", "fixture", "mock"]).optional() }).strict(), (a) => previewImport(a.source, a.text, { fileName: a.fileName ?? null, sourceStatus: a.provenance ?? "file" })),
  "import.page": def(z.object({ batchId: id, page: z.number().int().min(1).max(100000).optional(), filter: z.enum(["all", "create", "link", "skip", "conflicts", "review"]).optional() }).strict(), (a) => batchPage(a.batchId, { page: a.page, filter: a.filter })),
  "import.apply": def(
    z.object({ batchId: id, decisions: z.array(z.object({ n: z.number().int().min(0), action: z.enum(["create", "link", "skip"]), fill: z.array(field).max(4).optional(), activity: z.boolean().optional() }).strict()).max(10000) }).strict(),
    (a) => applyImport(a.batchId, a.decisions),
  ),
  "import.rollback": def(z.object({ batchId: id }).strict(), (a) => rollbackImport(a.batchId)),
  "import.discard": def(z.object({ batchId: id }).strict(), (a) => discardPreview(a.batchId)),

  "bridge.status": def(z.object({}).strict(), () => bridgeStatus()),
  "bridge.create": def(z.object({ app: z.enum(COUNTERPART_APPS), label: txt(80).optional(), baseUrl: z.string().max(300).nullable().optional() }).strict(), (a) => createConnection(a)),
  "bridge.scope": def(z.object({ id, scope: z.string().max(80), granted: z.boolean() }).strict(), (a) => setScope(a.id, a.scope, a.granted)),
  "bridge.rotate": def(z.object({ id }).strict(), (a) => rotateToken(a.id)),
  "bridge.pause": def(z.object({ id, paused: z.boolean() }).strict(), (a) => setPaused(a.id, a.paused)),
  "bridge.baseUrl": def(z.object({ id, baseUrl: z.string().max(300).nullable() }).strict(), (a) => setBaseUrl(a.id, a.baseUrl)),
  "bridge.outboundToken": def(z.object({ id, token: z.string().min(20).max(500).nullable() }).strict(), (a) => setOutboundToken(a.id, a.token)),
  /** Revoke now; you choose whether copies received from that app are kept or removed. */
  "bridge.disconnect": def(z.object({ id, keepImported: z.boolean().optional(), retention: z.enum(["keep", "hide", "delete"]).optional() }).strict().refine((a) => a.keepImported !== undefined || a.retention !== undefined, "Choose what happens to received copies."), (a) => disconnect(a.id, a.retention ?? a.keepImported!)),
  "bridge.watchlists": def(z.object({ id, queue: z.boolean().optional(), lists: z.array(id).max(200).optional() }).strict(), (a) => {
    if (a.queue === undefined && a.lists === undefined) return getWatchlistSelection(a.id);
    const cur = getWatchlistSelection(a.id);
    return setWatchlistSelection(a.id, { queue: a.queue ?? cur.queue, lists: a.lists ?? cur.lists });
  }),
  "bridge.history": def(z.object({ id: id.nullable().optional(), page: z.number().int().min(1).max(100000).optional() }).strict(), (a) => history(a.id ?? null, a.page ?? 1)),
  "bridge.copies": def(z.object({ id }).strict(), (a) => importedCopies(a.id)),
  /** Suggestions from connected apps (read-only; nothing is created from them automatically). */
  "bridge.suggestions": def(z.object({}).strict(), () => {
    const db = getDb();
    return { leisureWindows: leisureWindows(db), vacations: vacations(db), researchPriorities: researchPriorities(db), researchSuggestions: researchSuggestions(db) };
  }),
};
