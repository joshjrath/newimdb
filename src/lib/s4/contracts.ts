/**
 * Sprint 04 shared contracts. Areas exchange these types; each area owns its own modules.
 * Keep this file small and stable: add fields, don't rename them.
 */
import type { MediaType } from "../domain/types";

/** Where a value came from. Personal values are never overwritten by 'provider' or 'import'. */
export type Provenance = "user" | "provider" | "import";
export type Certainty = "exact" | "approximate" | "unknown";
/** Adaptation mapping precision (anime ↔ manga etc.). */
export type MapPrecision = "exact" | "approximate" | "user" | "unknown";

/** A structured point inside a work, used for spoiler reveal and moments. */
export interface PositionRef {
  mediaId: number;
  segmentId?: number | null;
  episodeId?: number | null;
  unitId?: number | null;
  partId?: number | null;
  continuity?: string | null;
}

/** Any rateable / rankable / linkable subject. */
export type SubjectKind =
  | "media" | "segment" | "episode" | "story_part" | "arc" | "unit" | "character" | "franchise"
  | "lore" | "moment" | "game_item" | "theme_song" | "memory" | "wiki" | "person" | "plan" | "session" | "space" | "list";
export interface SubjectRef { subject: SubjectKind; id: number }

/** A resolved subject for display (title, artwork, link) after spoiler checks. */
export interface SubjectCard extends SubjectRef {
  title: string;
  subtitle?: string | null;
  imageUrl?: string | null;
  href?: string | null;
  mediaType?: MediaType | null;
  /** True when details were withheld by the Spoiler Shield (no hidden data is included). */
  withheld?: boolean;
}

/** Global search. */
export interface SearchHit extends SubjectCard {
  kind: string;
  snippet?: string | null;
  score: number;
}

/** Offline Quick Capture operation, replayed through /api/sync (idempotent by opId). */
export interface SyncOp {
  opId: string;
  deviceId: string;
  action: string;
  args: Record<string, unknown>;
  /** Server version the device last saw for the record (conflict detection). */
  baseVersion?: string | null;
  createdAt: string;
}
/**
 * What the server did with an op. `duplicate` ONLY ever means the op (or its resolution) was
 * genuinely applied before; a repeat of a rejected op is `rejected` again and a repeat of an
 * unresolved conflict is `conflict` again (with the server's current state). `resolved` means the
 * conflict was settled by keeping the server's version: nothing of the op was applied.
 * `unknown` (status checks only) means the server holds no receipt for that op id.
 */
export type SyncStatus = "applied" | "duplicate" | "conflict" | "rejected" | "resolved" | "unknown";
export type SyncResolution = "server" | "mine" | "acknowledged";
export type SyncOutcome = { opId: string; status: SyncStatus; message?: string; result?: unknown; server?: unknown; resolution?: SyncResolution | null };

/** Actions that may be queued offline. Nothing destructive. Owned by the device area. */
export const OFFLINE_ACTIONS = ["capture.nextEpisode", "capture.logMovie", "capture.nextUnit", "capture.session", "capture.rate", "capture.watchlist", "capture.moment", "capture.note"] as const;

/** Ecosystem Bridge (provisional). Apps and scopes, shared by the bridge, search and AI areas. */
export const BRIDGE_APPS = ["ash_hq", "specular_hq"] as const;
export type BridgeApp = (typeof BRIDGE_APPS)[number] | "mock";
export const BRIDGE_EXPORT_SCOPES = [
  "entertainment.activity.read", "entertainment.time.read", "entertainment.completed.read", "entertainment.watchlist.read",
  "entertainment.franchises.read", "entertainment.interests.read", "entertainment.memories.read", "entertainment.releases.read",
  "entertainment.recommendations.read", "entertainment.stats.read", "entertainment.research.read",
  // Sprint 05 (additive): goals/challenges and explicitly approved journal excerpts (Ash HQ only).
  "entertainment.goals.read", "entertainment.journal_excerpts.read",
] as const;
export const BRIDGE_IMPORT_SCOPES = ["life.leisure_windows.read", "life.interests.read", "life.goals.entertainment.read", "life.vacations.read", "business.research_priorities.read", "business.availability.read",
  // Sprint 05 (additive): shared interests (names only, as Ash sends them), time constraints, Specular research requests and content context.
  "life.shared_interests.read", "life.time_constraints.read", "business.research_requests.read", "business.content_context.read"] as const;
