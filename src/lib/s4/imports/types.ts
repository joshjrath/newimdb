import type { MediaType, WatchStatus } from "../../domain/types";

/**
 * External imports (Sprint 04). Every source is a documented export or a file you supply.
 * Nothing here scrapes a website or asks for a password.
 */
export const IMPORT_SOURCES = ["steam", "playstation", "xbox", "anilist", "mal", "letterboxd", "goodreads", "storygraph"] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

/** Honest status of a source: where its data comes from right now. */
export type SourceStatus = "live" | "mock" | "fixture" | "cached" | "unconfigured" | "unavailable" | "file";

/** One record from an export, normalised. Incoming values are suggestions, never authoritative. */
export interface ImportItem {
  /** Stable id inside the source (app id, list entry id, book id, URI…). */
  externalId: string;
  kind: MediaType;
  title: string;
  year: number | null;
  ids: { mal?: number; anilist?: number; isbn?: string; steam?: number };
  fields: ImportFields;
  contentHash: string;
}
export interface ImportFields {
  /** Converted to your 0.5–5 scale (rounded to the nearest half star); null = unrated. */
  rating?: number | null;
  /** The source's own rating text, e.g. "8/10", so nothing is lost in conversion. */
  ratingRaw?: string | null;
  status?: WatchStatus | null;
  watchedOn?: string | null;
  review?: string | null;
  /** Progress as the source reports it. Kept as reference; not turned into episode/chapter marks. */
  progress?: { value: number; unit: "episode" | "chapter" | "volume" | "percent" | "page" } | null;
  /** Playtime the platform recorded (minutes). Reference only: never added to your recorded time. */
  playtimeMin?: number | null;
  platform?: string | null;
  creator?: string | null;
  achievements?: { done: number; total: number | null } | null;
  lastPlayed?: string | null;
}

export type FieldKey = "rating" | "status" | "watchedOn" | "review";
/** Fields that can be filled into YOUR record — only ever when yours is empty and you approve. */
export const FILLABLE: FieldKey[] = ["rating", "status", "watchedOn", "review"];

export type MatchBy = "external_id" | "provider_id" | "title_year" | "title_only" | null;
export type Proposed = "create" | "link" | "skip";

export interface PreviewItem {
  n: number;
  item: ImportItem;
  mediaId: number | null;
  mediaTitle: string | null;
  matchBy: MatchBy;
  /** Same source + external id already imported with identical content. */
  unchanged: boolean;
  duplicateInBatch: boolean;
  /** Fields where you have a value and the export says something else. Yours is always kept. */
  conflicts: { field: FieldKey; yours: unknown; incoming: unknown }[];
  /** Fields that are empty on your record and the export has a value (filled only if you approve). */
  fills: { field: FieldKey; incoming: unknown }[];
  proposed: Proposed;
  /** Why the proposal is what it is, in plain words. */
  reason: string;
}

export interface BatchSummary {
  source: ImportSource;
  sourceStatus: SourceStatus;
  fileName: string | null;
  counts: { total: number; create: number; link: number; skip: number; conflicts: number; unchanged: number; review: number };
  items: PreviewItem[];
  rollback?: RollbackData;
  result?: { created: number; linked: number; filled: number; skipped: number };
  warnings: string[];
}

export interface RollbackData {
  created: number[];
  /** Review rows as they were before fills, and as they were right after (to detect later edits). */
  reviews: { mediaId: number; before: Record<string, unknown> | null; after: Record<string, unknown> | null }[];
  externalIds: { mediaId: number; provider: string; externalId: string }[];
  importRecords: { source: string; externalId: string; before: Record<string, unknown> | null }[];
  createdStamps: { mediaId: number; updatedAt: string; version: number; reviewAt?: string | null }[];
}
