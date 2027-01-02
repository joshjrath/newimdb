import path from "node:path";
import { z } from "zod";
import { dataSubdir, getDb, nowIso, type DB } from "../db";
import { REVIEW_SOURCES } from "../domain/types";
import { ECO_STANDALONE, ECO_TABLES, LEGACY_STANDALONE, exportEco, importEco, onlyTables, repointEco, POLYMORPHIC_TABLES, type EcoImportResult } from "./ecoBackup";
import { backupEpisodeSchema, backupSegmentSchema, metadataSchema, mediaTypeSchema, reviewSchema } from "../schemas";
import { audit } from "./audit";
import { withoutHistory } from "../s5/history/record";
import { RESTORE_EPOCH_KEY, RESTORED_UNDO_KEY } from "./eco/exactDelete";
import { getMediaDetail, insertMedia, metadataOf, restoreAssessments } from "./media";
import { personIdForName } from "./people";
import { exportRankings, restoreRankings } from "./rankings";
import { exportReleaseOrder, restoreReleaseOrder } from "./releaseRanking";
import { exportRewatches, restoreRewatches } from "./rewatches";
import { exportAnticipation, restoreAnticipation } from "./calendar";
import { applyGenres, listGenres, setMediaGenre } from "./genres";
import { genreRulesSchema } from "../schemas";

export const BACKUP_FORMAT = "specular-watch-backup";

/**
 * Sprint 05 fix: media columns a backup carries verbatim in `record` (refreshed metadata, keywords, sync
 * notes, timestamps). Identity and external-id columns are carried by `metadata` (and feed a trigger), so
 * they are left out here.
 */
const MEDIA_RECORD_SKIP = new Set(["id", "uid", "type", "title", "original_title", "year", "poster_url", "backdrop_url", "tmdb_id", "imdb_id", "mal_id", "tvmaze_id", "anilist_id", "letterboxd_url", "locked_fields", "type_locked", "episode_view", "watch_default", "created_at"]);
const recordValue = z.union([z.string().max(2_000_000), z.number(), z.null()]);

const mediaBackup = z.object({
  uid: z.string().min(8).max(64),
  type: mediaTypeSchema,
  // Sprint 05: a backup must accept every value the library can hold. Older imports stored
  // year-only or year-month release dates ("2022"), which the stricter form schema rejects; a backup
  // containing one couldn't be restored (found by the migration/restore rehearsals).
  metadata: metadataSchema.extend({ releaseDate: z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/).nullable().optional() }),
  review: reviewSchema.extend({
    source: z.enum(REVIEW_SOURCES),
    sourceRef: z.string().nullable(),
    lastWatchedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    /** Sprint 05 fix: when you set the status yourself (older backups don't have it). */
    statusManualAt: z.string().nullable().optional(),
  }),
  tags: z.array(z.string()),
  /** Names of the people you watched it with (older backups don't have this). */
  people: z.array(z.string().max(60)).max(100).optional(),
  /** Genre filters you set yourself on this title: on, or off (never auto-added). */
  genreChoices: z.array(z.object({ name: z.string().max(40), on: z.boolean() })).max(200).optional(),
  /** Shows you watch with someone: usually together, or usually on your own. */
  watchDefault: z.enum(["together", "alone"]).optional(),
  /** Sprint 05 fix: genre filters the rules added, exactly as recorded (older backups: recalculated). */
  autoGenres: z.array(z.string().max(40)).max(200).optional(),
  /** Sprint 05 fix: the rest of the title's stored columns, verbatim (older backups don't have it). */
  record: z.record(z.string().regex(/^[a-z_]{1,40}$/), recordValue).optional(),
  segments: z.array(
    backupSegmentSchema.extend({
      /** Sprint 05 fix: stored position and times (older backups: renumbered, and the restore time). */
      position: z.number().int().optional(),
      createdAt: z.string().max(40).optional(),
      updatedAt: z.string().max(40).optional(),
      episodes: z.array(
        backupEpisodeSchema.extend({
          providerRef: z.string().max(500).nullable().optional(),
          /** Set when the episode has an assessment row: that row's last-updated time. */
          assessmentUpdatedAt: z.string().max(40).optional(),
        }),
      ).max(5000),
    }),
  ),
  createdAt: z.string(),
  /** v2: how the episodes are grouped on its page (season, cour, arc, ...). */
  episodeView: z.string().max(40).nullable().optional(),
  /** v2: fields you locked against automatic metadata, and a locked category. */
  lockedFields: z.array(z.string().max(40)).max(50).optional(),
  typeLocked: z.boolean().optional(),
  /** v2: arcs you defined. */
  arcs: z.array(z.object({ name: z.string().max(200), firstEp: z.number().int().min(1), lastEp: z.number().int().min(1), createdAt: z.string() })).max(2000).optional(),
  /** v2: titles folded into this one (segmentIndex: which season they became). */
  aliases: z
    .array(z.object({ segmentIndex: z.number().int().nullable(), imdbId: z.string().nullable(), tmdbId: z.number().int().nullable(), title: z.string().max(500), year: z.number().int().nullable(), createdAt: z.string() }))
    .max(2000)
    .optional(),
});

export const backupSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  exportedAt: z.string(),
  /** Your top lists and tier list (older backups don't have them). */
  rankings: z
    .object({
      top: z.array(z.object({ kind: mediaTypeSchema, uids: z.array(z.string()).max(5000), positions: z.array(z.number().int()).max(5000).optional() })).max(3),
      tiers: z.array(z.object({ uid: z.string(), tier: z.enum(["S", "A", "B", "C", "D", "F"]), position: z.number().int() })).max(20000),
    })
    .optional(),
  /** Your order for movies tied on rating in the release-year rankings (older backups don't have it). */
  releaseOrder: z.array(z.object({ year: z.number().int(), uids: z.array(z.string()).max(5000) })).max(500).optional(),
  /** Rewatches, by title (older backups don't have them). */
  rewatches: z
    .array(z.object({ uid: z.string(), watchedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), rating: z.number().nullable(), note: z.string().max(4000), watchedIn: z.enum(["theater", "streaming"]).nullable(), sourceRef: z.string().nullable(), createdAt: z.string().optional() }))
    .max(100000)
    .optional(),
  /** Movies you want to see from the release calendar (older backups don't have them). */
  anticipation: z
    .array(z.object({ uid: z.string(), addedAt: z.string(), releaseDate: z.string().nullable(), digitalDate: z.string().nullable(), plannedIn: z.enum(["theater", "streaming"]).nullable(), priority: z.number().int(), note: z.string().max(4000), skippedAt: z.string().nullable() }))
    .max(100000)
    .optional(),
  /** Your genre filters from Settings (older backups don't have them). */
  genres: z.array(z.object({ name: z.string().min(1).max(40), rules: genreRulesSchema, createdAt: z.string().max(40).optional() })).max(500).optional(),
  /** v2: your lists with their items in order. */
  lists: z
    .array(
      z.object({
        name: z.string().max(200),
        description: z.string().max(4000),
        sort: z.string().max(20),
        sortKey: z.string().max(20).nullable(),
        position: z.number().int().nullable(),
        shareToken: z.string().max(200).nullable(),
        shareRatings: z.number().int().nullable(),
        createdAt: z.string(),
        items: z.array(z.object({ uid: z.string(), position: z.number().int(), addedAt: z.string() })).max(20000),
      }),
    )
    .max(2000)
    .optional(),
  /** v2: custom ranking boards. */
  boards: z
    .array(
      z.object({
        name: z.string().max(200),
        source: z.string().max(40).nullable(),
        sourceRef: z.string().max(200).nullable(),
        mode: z.string().max(20),
        createdAt: z.string(),
        top: z.array(z.object({ uid: z.string(), position: z.number().int() })).max(20000),
        tiers: z.array(z.object({ uid: z.string(), tier: z.string().max(10), position: z.number().int() })).max(20000),
      }),
    )
    .max(500)
    .optional(),
  /** v2: everyone you watch with, including people with no titles yet. */
  people: z.array(z.object({ name: z.string().max(60), createdAt: z.string() })).max(5000).optional(),
  /** v2: recommendations you dismissed. */
  dismissed: z.array(z.object({ key: z.string().max(300), title: z.string().max(500), dismissedAt: z.string() })).max(100000).optional(),
  /** v2: import history (what came from Letterboxd/IMDb, and what was decided). */
  imports: z
    .array(z.object({ source: z.string().max(40), externalId: z.string().max(500), uid: z.string().nullable(), contentHash: z.string().nullable(), decision: z.string().max(40), payload: z.string().nullable(), importedAt: z.string() }))
    .max(200000)
    .optional(),
  /** v2: background jobs you switched on or off. */
  jobSettings: z.array(z.object({ key: z.string().max(80), enabled: z.boolean() })).max(200).optional(),
  /**
   * Sprint 05: Recently deleted (undo snapshots of deleted records, e.g. journal entries), carried
   * verbatim so a logical backup never loses them. They hold rows by internal id, so on restore they
   * are listed and kept intact but never put back automatically (see assertRestorableAfterBackupRestore).
   */
  recentlyDeleted: z.array(z.object({
    token: z.string().min(1).max(200), label: z.string().max(2000), snapshot: z.string().max(50_000_000), createdAt: z.string().max(40), restoredAt: z.string().max(40).nullable(),
    entity: z.string().max(80).nullable().optional(), entityId: z.number().int().nullable().optional(), expiresAt: z.string().max(40).nullable().optional(),
  })).max(100_000).optional(),
  /** v3: games, books, manga and comics, sessions, characters, franchises, queue, calendar, Together, services… */
  ecosystem: z
    .object({
      tables: z.record(z.string().max(40), z.array(z.record(z.string().max(40), z.unknown())).max(500000)),
      covers: z.array(z.string().max(40)).max(200).optional(),
      listExtras: z.array(z.object({ name: z.string(), createdAt: z.string(), kind: z.string().max(20), rules: z.string().max(20000).nullable(), coverUrl: z.string().max(2000).nullable(), favorite: z.boolean(), note: z.string().max(4000), itemNotes: z.array(z.object({ uid: z.string(), note: z.string().max(4000) })).max(20000) })).max(5000),
      boardSubjects: z.array(z.object({ name: z.string(), createdAt: z.string(), subject: z.string().max(20) })).max(5000),
      arcScopes: z.array(z.object({ uid: z.string(), name: z.string(), firstEp: z.number().int(), scope: z.string().max(20) })).max(20000),
      importRecordLinks: z.array(z.object({ source: z.string().max(80), externalId: z.string().max(400), batch: z.string().max(80).nullable(), fields: z.string().max(200000).nullable() })).max(500000).optional(),
    })
    .optional(),
  media: z.array(mediaBackup),
});

export type Backup = z.infer<typeof backupSchema>;

export function exportAll(db = getDb()): Backup {
  const ids = (db.prepare(`SELECT id FROM media ORDER BY id`).all() as { id: number }[]).map((r) => r.id);
  const choices = new Map<number, { name: string; on: boolean }[]>();
  for (const c of db.prepare(`SELECT mg.media_id, g.name, mg.state FROM media_genre mg JOIN genre g ON g.id = mg.genre_id WHERE mg.state != 'auto'`).all() as {
    media_id: number;
    name: string;
    state: string;
  }[])
    choices.set(c.media_id, [...(choices.get(c.media_id) ?? []), { name: c.name, on: c.state === "manual" }]);
  const autoGenres = new Map<number, string[]>();
  for (const c of db.prepare(`SELECT mg.media_id, g.name FROM media_genre mg JOIN genre g ON g.id = mg.genre_id WHERE mg.state = 'auto' ORDER BY g.name`).all() as { media_id: number; name: string }[])
    autoGenres.set(c.media_id, [...(autoGenres.get(c.media_id) ?? []), c.name]);
  const uidOf = new Map((db.prepare(`SELECT id, uid FROM media`).all() as { id: number; uid: string }[]).map((r) => [r.id, r.uid]));
  const rows = <T,>(sql: string, ...a: unknown[]) => db.prepare(sql).all(...a) as T[];
  const extra = (id: number) => {
    const m = db.prepare(`SELECT episode_view, locked_fields, type_locked FROM media WHERE id = ?`).get(id) as { episode_view: string | null; locked_fields: string; type_locked: number };
    const segIds = rows<{ id: number }>(`SELECT id FROM segment WHERE media_id = ? ORDER BY position, id`, id).map((r) => r.id);
    return {
      episodeView: m.episode_view,
      lockedFields: JSON.parse(m.locked_fields || "[]") as string[],
      typeLocked: Boolean(m.type_locked),
      arcs: rows<{ name: string; first_ep: number; last_ep: number; created_at: string }>(`SELECT name, first_ep, last_ep, created_at FROM arc WHERE media_id = ? ORDER BY first_ep`, id).map((a) => ({
        name: a.name, firstEp: a.first_ep, lastEp: a.last_ep, createdAt: a.created_at,
      })),
      aliases: rows<{ segment_id: number | null; imdb_id: string | null; tmdb_id: number | null; title: string; year: number | null; created_at: string }>(
        `SELECT segment_id, imdb_id, tmdb_id, title, year, created_at FROM media_alias WHERE media_id = ? ORDER BY id`, id,
      ).map((a) => ({ segmentIndex: a.segment_id == null ? null : segIds.indexOf(a.segment_id) >= 0 ? segIds.indexOf(a.segment_id) : null, imdbId: a.imdb_id, tmdbId: a.tmdb_id, title: a.title, year: a.year, createdAt: a.created_at })),
    };
  };
  return {
    format: BACKUP_FORMAT,
    version: 3,
    ecosystem: exportEco(db),
    exportedAt: nowIso(),
    lists: rows<{ id: number; name: string; description: string; sort: string; sort_key: string | null; position: number | null; share_token: string | null; share_ratings: number | null; created_at: string }>(
      `SELECT id, name, description, sort, sort_key, position, share_token, share_ratings, created_at FROM list ORDER BY COALESCE(position, id), id`,
    ).map((l) => ({
      name: l.name, description: l.description, sort: l.sort, sortKey: l.sort_key, position: l.position, shareToken: l.share_token, shareRatings: l.share_ratings, createdAt: l.created_at,
      items: rows<{ media_id: number; position: number; added_at: string }>(`SELECT media_id, position, added_at FROM list_item WHERE list_id = ? ORDER BY position`, l.id).map((i) => ({ uid: uidOf.get(i.media_id)!, position: i.position, addedAt: i.added_at })),
    })),
    boards: rows<{ id: number; name: string; source: string | null; source_ref: string | null; mode: string; created_at: string }>(`SELECT id, name, source, source_ref, mode, created_at FROM ranking_board ORDER BY id`).map((b) => ({
      name: b.name, source: b.source, sourceRef: b.source_ref, mode: b.mode, createdAt: b.created_at,
      top: rows<{ media_id: number; position: number }>(`SELECT media_id, position FROM board_top WHERE board_id = ? ORDER BY position`, b.id).map((t) => ({ uid: uidOf.get(t.media_id)!, position: t.position })),
      tiers: rows<{ media_id: number; tier: string; position: number }>(`SELECT media_id, tier, position FROM board_tier WHERE board_id = ? ORDER BY tier, position`, b.id).map((t) => ({ uid: uidOf.get(t.media_id)!, tier: t.tier, position: t.position })),
    })),
    people: rows<{ name: string; created_at: string }>(`SELECT name, created_at FROM person ORDER BY id`).map((p) => ({ name: p.name, createdAt: p.created_at })),
    dismissed: rows<{ key: string; title: string; dismissed_at: string }>(`SELECT key, title, dismissed_at FROM recommendation_dismissed`).map((d) => ({ key: d.key, title: d.title, dismissedAt: d.dismissed_at })),
    imports: rows<{ source: string; external_id: string; media_id: number | null; content_hash: string | null; decision: string; payload: string | null; imported_at: string }>(
      `SELECT source, external_id, media_id, content_hash, decision, payload, imported_at FROM import_record ORDER BY id`,
    ).map((r) => ({ source: r.source, externalId: r.external_id, uid: r.media_id == null ? null : uidOf.get(r.media_id) ?? null, contentHash: r.content_hash, decision: r.decision, payload: r.payload, importedAt: r.imported_at })),
    jobSettings: rows<{ key: string; enabled: number }>(`SELECT key, enabled FROM job_setting ORDER BY key`).map((j) => ({ key: j.key, enabled: Boolean(j.enabled) })),
    recentlyDeleted: rows<{ token: string; label: string; snapshot: string; created_at: string; restored_at: string | null; entity?: string | null; entity_id?: number | null; expires_at?: string | null }>(
      `SELECT * FROM undo_entry ORDER BY created_at, rowid`,
    ).map((u) => ({ token: u.token, label: u.label, snapshot: u.snapshot, createdAt: u.created_at, restoredAt: u.restored_at, entity: u.entity ?? null, entityId: u.entity_id ?? null, expiresAt: u.expires_at ?? null })),
    // Sprint 05: with its creation time, so a restored genre filter is identical (older backups lack it).
    genres: listGenres(db).map(({ name, rules }) => ({ name, rules, createdAt: (db.prepare(`SELECT created_at FROM genre WHERE name = ?`).get(name) as { created_at: string } | undefined)?.created_at })),
    rankings: exportRankings(db),
    releaseOrder: exportReleaseOrder(db),
    rewatches: exportRewatches(db),
    anticipation: exportAnticipation(db),
    media: ids.map((id) => {
      const m = getMediaDetail(id, db)!;
      const raw = db.prepare(`SELECT * FROM media WHERE id = ?`).get(id) as Record<string, string | number | null>;
      const statusManualAt = (db.prepare(`SELECT status_manual_at FROM review WHERE media_id = ?`).get(id) as { status_manual_at: string | null } | undefined)?.status_manual_at ?? null;
      const segRow = db.prepare(`SELECT position, created_at, updated_at FROM segment WHERE id = ?`);
      const epRows = db.prepare(`SELECT e.number, e.provider_ref, a.updated_at FROM episode e LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE e.segment_id = ?`);
      return {
        uid: m.uid,
        type: m.type,
        metadata: metadataOf(m),
        review: m.review ? { ...m.review, statusManualAt } : m.review,
        autoGenres: autoGenres.get(id) ?? [],
        record: Object.fromEntries(Object.entries(raw).filter(([k]) => !MEDIA_RECORD_SKIP.has(k))),
        tags: m.tags,
        people: m.people.map((p) => p.name),
        genreChoices: choices.get(id) ?? [],
        ...(m.watchDefault ? { watchDefault: m.watchDefault } : {}),
        segments: m.segments.map(({ id: segmentId, kind, label, seasonNumber, courNumber, provider, providerRef, episodes }) => {
          const sr = segRow.get(segmentId) as { position: number; created_at: string; updated_at: string };
          const er = new Map((epRows.all(segmentId) as { number: number; provider_ref: string | null; updated_at: string | null }[]).map((r) => [r.number, r]));
          return {
            kind,
            label,
            seasonNumber,
            courNumber,
            provider,
            providerRef,
            position: sr.position,
            createdAt: sr.created_at,
            updatedAt: sr.updated_at,
            episodes: episodes.map(({ number, title, airDate, overview, state, rating, filler, favorite, company, watchedAt }) => ({
              number, title, airDate, overview, state, rating, filler, favorite: Boolean(favorite), ...(company ? { company } : {}), watchedAt,
              providerRef: er.get(number)?.provider_ref ?? null,
              ...(er.get(number)?.updated_at ? { assessmentUpdatedAt: er.get(number)!.updated_at! } : {}),
            })),
          };
        }),
        createdAt: m.createdAt,
        ...extra(id),
      };
    }),
  };
}

/** File-level SQLite snapshot (consistent even while the app runs). */
export async function snapshotDatabase(label = "manual", db = getDb()): Promise<string> {
  const file = path.join(dataSubdir("backups"), `watch-${nowIso().replace(/[:.]/g, "-")}-${label}.db`);
  await db.backup(file);
  return file;
}

function existingUids(db: DB): Set<string> {
  return new Set((db.prepare(`SELECT uid FROM media`).all() as { uid: string }[]).map((r) => r.uid));
}

/** Titles in the backup that you've changed in the library since the backup was made. */
function newerInLibrary(b: Backup, db: DB): Set<string> {
  const out = new Set<string>();
  const q = db.prepare(`SELECT m.updated_at AS mu, r.updated_at AS ru FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.uid = ?`);
  for (const m of b.media) {
    const r = q.get(m.uid) as { mu: string; ru: string | null } | undefined;
    if (r && (r.mu > b.exportedAt || (r.ru ?? "") > b.exportedAt)) out.add(m.uid);
  }
  return out;
}

export function summarizeBackup(b: Backup, db = getDb()) {
  const existing = existingUids(db);
  const matched = b.media.filter((m) => existing.has(m.uid)).length;
  return {
    version: b.version,
    entries: b.media.length,
    wouldReplace: matched,
    wouldCreate: b.media.length - matched,
    /** Replaced only if you choose to overwrite newer changes. */
    newerInLibrary: newerInLibrary(b, db).size,
    episodes: b.media.reduce((n, m) => n + m.segments.reduce((k, s) => k + s.episodes.length, 0), 0),
    ecosystem: b.ecosystem ? Object.fromEntries(Object.entries(b.ecosystem.tables).map(([k, v]) => [k, v.length])) : null,
    currentEntries: existing.size,
  };
}

/** Rows that point at a title and aren't (all) in a backup: carried over when a title is replaced. */
const CHILD_TABLES: { table: string; cols: string[] }[] = [
  { table: "list_item", cols: ["list_id", "position", "added_at"] },
  { table: "arc", cols: ["name", "first_ep", "last_ep", "created_at"] },
  { table: "board_top", cols: ["board_id", "position"] },
  { table: "board_tier", cols: ["board_id", "tier", "position"] },
  { table: "ranking_item", cols: ["kind", "position"] },
  { table: "tier_item", cols: ["tier", "position"] },
  { table: "release_rank", cols: ["year", "position"] },
  { table: "watch_log", cols: ["watched_on", "rating", "note", "watched_in", "source_ref", "created_at"] },
  { table: "anticipation", cols: ["added_at", "release_date", "digital_date", "planned_in", "priority", "note", "skipped_at"] },
  { table: "media_external_id", cols: ["provider", "external_id", "created_at"] },
  { table: "media_tag", cols: ["tag_id"] },
  { table: "media_person", cols: ["person_id"] },
  { table: "media_genre", cols: ["genre_id", "state"] },
];

interface Captured {
  rows: Map<string, Record<string, unknown>[]>;
  aliases: (Record<string, unknown> & { segIndex: number | null })[];
  importIds: number[];
  mergeLogIds: number[];
}

/** Everything linked to an existing title, before it is replaced by the backup's copy. */
function captureLinks(db: DB, id: number): Captured {
  const rows = new Map<string, Record<string, unknown>[]>();
  for (const t of CHILD_TABLES) rows.set(t.table, db.prepare(`SELECT ${t.cols.join(", ")} FROM ${t.table} WHERE media_id = ?`).all(id) as Record<string, unknown>[]);
  const segIds = (db.prepare(`SELECT id FROM segment WHERE media_id = ? ORDER BY position`).all(id) as { id: number }[]).map((r) => r.id);
  const aliases = (db.prepare(`SELECT segment_id, imdb_id, tmdb_id, title, year, created_at FROM media_alias WHERE media_id = ?`).all(id) as Record<string, unknown>[]).map((a) => ({
    ...a,
    segIndex: a.segment_id == null ? null : segIds.indexOf(a.segment_id as number) >= 0 ? segIds.indexOf(a.segment_id as number) : null,
  }));
  const importIds = (db.prepare(`SELECT id FROM import_record WHERE media_id = ?`).all(id) as { id: number }[]).map((r) => r.id);
  const mergeLogIds = (db.prepare(`SELECT id FROM merge_log WHERE kept_media_id = ?`).all(id) as { id: number }[]).map((r) => r.id);
  return { rows, aliases, importIds, mergeLogIds };
}

/** Put captured links back onto the new row. The backup's own values win where both exist. */
function relink(db: DB, id: number, c: Captured) {
  for (const t of CHILD_TABLES) {
    const ins = db.prepare(`INSERT OR IGNORE INTO ${t.table} (media_id, ${t.cols.join(", ")}) VALUES (?, ${t.cols.map(() => "?").join(", ")})`);
    for (const r of c.rows.get(t.table) ?? []) {
      if (t.table === "watch_log" && watchLogExists(db, id, r)) continue;
      if (t.table === "arc" && db.prepare(`SELECT 1 FROM arc WHERE media_id = ? AND name = ? AND first_ep = ? AND last_ep = ?`).get(id, r.name, r.first_ep, r.last_ep)) continue;
      ins.run(id, ...t.cols.map((k) => r[k]));
    }
  }
  const segIds = (db.prepare(`SELECT id FROM segment WHERE media_id = ? ORDER BY position`).all(id) as { id: number }[]).map((r) => r.id);
  for (const a of c.aliases) insertAliasOnce(db, id, a.segIndex == null ? null : segIds[a.segIndex] ?? null, a as never);
  for (const i of c.importIds) db.prepare(`UPDATE import_record SET media_id = ? WHERE id = ?`).run(id, i);
  for (const i of c.mergeLogIds) db.prepare(`UPDATE merge_log SET kept_media_id = ? WHERE id = ?`).run(id, i);
}

function watchLogExists(db: DB, mediaId: number, r: Record<string, unknown>): boolean {
  return Boolean(
    db
      .prepare(`SELECT 1 FROM watch_log WHERE media_id = ? AND watched_on = ? AND rating IS ? AND note = ? AND watched_in IS ?`)
      .get(mediaId, r.watched_on ?? r.watchedOn, r.rating ?? null, r.note ?? "", r.watched_in ?? r.watchedIn ?? null),
  );
}

function insertAliasOnce(db: DB, mediaId: number, segmentId: number | null, a: { imdb_id?: string | null; tmdb_id?: number | null; title: string; year: number | null; created_at: string }) {
  if (db.prepare(`SELECT 1 FROM media_alias WHERE media_id = ? AND title = ? AND created_at = ?`).get(mediaId, a.title, a.created_at)) return;
  db.prepare(`INSERT INTO media_alias (media_id, segment_id, imdb_id, tmdb_id, title, year, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    mediaId, segmentId, a.imdb_id ?? null, a.tmdb_id ?? null, a.title, a.year, a.created_at,
  );
}

/**
 * Restore.
 *  - "merge": titles in the backup replace the same titles (by uid) in the library; every link
 *    to them that the backup doesn't describe (lists, arcs, boards, rankings, rewatches, import
 *    records, aliases, merge history...) is carried over to the restored copy. Titles not in the
 *    backup are untouched. Lists and boards are merged by name.
 *  - "replace": the library is emptied first, then rebuilt from the backup.
 * Either way a database snapshot is taken first and it all runs in one transaction.
 */
export async function restoreBackup(b: Backup, mode: "merge" | "replace", db = getDb(), opts: { overwriteNewer?: boolean } = {}) {
  const snapshot = await snapshotDatabase("pre-restore", db);
  const counts = { created: 0, replaced: 0, skippedNewer: 0 };
  let eco = null as EcoImportResult | null;
  const startedAt = nowIso();
  withoutHistory(() => db.transaction(() => {
    // Everything the library has now, so records a restored title's rebuild removes can come back.
    const libraryEco = mode === "merge" ? exportEco(db) : null;
    const keepNewer = mode === "merge" && !opts.overwriteNewer ? newerInLibrary(b, db) : new Set<string>();
    // Sprint 05: a "replace" from a backup that doesn't cover some tables (made before they existed)
    // keeps those tables' rows, but the titles and characters they point at are rebuilt with new ids.
    // Remember their stable references now, so they can be re-pointed afterwards.
    const uncovered = mode === "replace" && b.ecosystem?.covers ? new Set(ECO_TABLES.map((t) => t.table).filter((t) => !b.ecosystem!.covers!.includes(t))) : null;
    const survivorEco = uncovered?.size ? onlyTables(exportEco(db), uncovered) : null;
    if (mode === "replace") {
      db.prepare(`DELETE FROM media`).run();
      if (b.lists) db.prepare(`DELETE FROM list`).run();
      if (b.boards) db.prepare(`DELETE FROM ranking_board`).run();
      // Standalone records are only cleared when the backup carries its own copy of them: a backup
      // made before a table existed (no `covers` entry for it) leaves that table untouched.
      if (b.ecosystem)
        for (const t of ECO_STANDALONE)
          if ((b.ecosystem.covers ? b.ecosystem.covers.includes(t) : LEGACY_STANDALONE.includes(t)) && db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t)) db.prepare(`DELETE FROM ${t}`).run();
    }
    // Genre filters first, so restored titles are tagged as they go in. Existing ones keep their rules.
    const have = new Set(listGenres(db).map((g) => g.name.toLowerCase()));
    const insGenre = db.prepare(`INSERT INTO genre (name, rules, created_at) VALUES (?, ?, ?)`);
    for (const g of b.genres ?? []) if (!have.has(g.name.toLowerCase())) insGenre.run(g.name, JSON.stringify(g.rules), g.createdAt ?? nowIso());
    const genreId = new Map(listGenres(db).map((g) => [g.name.toLowerCase(), g.id]));
    const mediaCols = new Set((db.prepare(`SELECT name FROM pragma_table_info('media')`).all() as { name: string }[]).map((c) => c.name));
    const restoredUids = new Set<string>();
    for (const p of b.people ?? [])
      if (!db.prepare(`SELECT 1 FROM person WHERE name = ? COLLATE NOCASE`).get(p.name)) db.prepare(`INSERT INTO person (name, created_at) VALUES (?, ?)`).run(p.name, p.createdAt);
    for (const m of b.media) {
      if (keepNewer.has(m.uid)) {
        counts.skippedNewer++; // changed since the backup: never silently overwritten
        continue;
      }
      const existing = db.prepare(`SELECT id FROM media WHERE uid = ?`).get(m.uid) as { id: number } | undefined;
      const links = existing ? captureLinks(db, existing.id) : null;
      if (existing) {
        db.prepare(`DELETE FROM media WHERE id = ?`).run(existing.id);
        counts.replaced++;
      } else counts.created++;
      restoredUids.add(m.uid);
      const { source, sourceRef, lastWatchedAt, createdAt, updatedAt, statusManualAt, ...review } = m.review;
      const id = insertMedia(
        {
          type: m.type,
          metadata: m.metadata,
          review,
          tags: m.tags,
          people: (m.people ?? []).flatMap((name) => personIdForName(name, db) ?? []),
          segments: m.segments.map(({ episodes, ...s }) => ({
            ...s,
            episodeCount: Math.max(0, ...episodes.map((e) => e.number)),
            episodes: episodes.map((e) => ({ number: e.number, title: e.title, airDate: e.airDate, overview: e.overview ?? null, providerRef: null })),
          })),
        },
        { source, sourceRef, uid: m.uid },
        db,
      );
      db.prepare(`UPDATE review SET last_watched_at = ?, created_at = ?, updated_at = ? WHERE media_id = ?`).run(lastWatchedAt, createdAt, updatedAt, id);
      if (statusManualAt !== undefined) db.prepare(`UPDATE review SET status_manual_at = ? WHERE media_id = ?`).run(statusManualAt, id);
      db.prepare(`UPDATE media SET created_at = ?, watch_default = ? WHERE id = ?`).run(m.createdAt, m.watchDefault ?? null, id);
      if (m.episodeView !== undefined) db.prepare(`UPDATE media SET episode_view = ? WHERE id = ?`).run(m.episodeView, id);
      if (m.lockedFields) db.prepare(`UPDATE media SET locked_fields = ? WHERE id = ?`).run(JSON.stringify(m.lockedFields), id);
      if (m.typeLocked !== undefined) db.prepare(`UPDATE media SET type_locked = ? WHERE id = ?`).run(m.typeLocked ? 1 : 0, id);
      const segIds = (db.prepare(`SELECT id FROM segment WHERE media_id = ? ORDER BY position, id`).all(id) as { id: number }[]).map((r) => r.id);
      m.segments.forEach((s, i) => restoreAssessments(db, segIds[i], s.episodes));
      // Sprint 05 fix: stored positions, times, episode provider references and assessment times, verbatim.
      m.segments.forEach((s, i) => {
        const sid = segIds[i];
        if (sid == null) return;
        if (s.position !== undefined) db.prepare(`UPDATE segment SET position = ? WHERE id = ?`).run(s.position, sid);
        if (s.createdAt !== undefined) db.prepare(`UPDATE segment SET created_at = ? WHERE id = ?`).run(s.createdAt, sid);
        if (s.updatedAt !== undefined) db.prepare(`UPDATE segment SET updated_at = ? WHERE id = ?`).run(s.updatedAt, sid);
        for (const e of s.episodes) {
          if (e.providerRef !== undefined) db.prepare(`UPDATE episode SET provider_ref = ? WHERE segment_id = ? AND number = ?`).run(e.providerRef, sid, e.number);
          if (e.assessmentUpdatedAt !== undefined) {
            db.prepare(`INSERT OR IGNORE INTO episode_assessment (episode_id, updated_at) SELECT id, ? FROM episode WHERE segment_id = ? AND number = ?`).run(e.assessmentUpdatedAt, sid, e.number);
            db.prepare(`UPDATE episode_assessment SET updated_at = ? WHERE episode_id = (SELECT id FROM episode WHERE segment_id = ? AND number = ?)`).run(e.assessmentUpdatedAt, sid, e.number);
          }
        }
      });
      for (const c of m.genreChoices ?? []) {
        const gid = genreId.get(c.name.toLowerCase());
        if (gid) setMediaGenre(db, id, gid, c.on);
      }
      for (const a of m.arcs ?? [])
        if (!db.prepare(`SELECT 1 FROM arc WHERE media_id = ? AND name = ? AND first_ep = ? AND last_ep = ?`).get(id, a.name, a.firstEp, a.lastEp))
          db.prepare(`INSERT INTO arc (media_id, name, first_ep, last_ep, created_at) VALUES (?, ?, ?, ?, ?)`).run(id, a.name, a.firstEp, Math.max(a.firstEp, a.lastEp), a.createdAt);
      for (const a of m.aliases ?? [])
        insertAliasOnce(db, id, a.segmentIndex == null ? null : segIds[a.segmentIndex] ?? null, { imdb_id: a.imdbId, tmdb_id: a.tmdbId, title: a.title, year: a.year, created_at: a.createdAt });
      if (links) relink(db, id, links);
      // Sprint 05 fix: the rule-added genre filters exactly as recorded (yours, manual or removed, stay as set above).
      if (m.autoGenres !== undefined) {
        const keep = new Set(m.autoGenres.map((n) => genreId.get(n.toLowerCase())).filter((g): g is number => g != null));
        for (const r of db.prepare(`SELECT genre_id FROM media_genre WHERE media_id = ? AND state = 'auto'`).all(id) as { genre_id: number }[])
          if (!keep.has(r.genre_id)) db.prepare(`DELETE FROM media_genre WHERE media_id = ? AND genre_id = ? AND state = 'auto'`).run(id, r.genre_id);
        for (const g of keep) db.prepare(`INSERT OR IGNORE INTO media_genre (media_id, genre_id, state) VALUES (?, ?, 'auto')`).run(id, g);
      }
      // Sprint 05 fix: the title's remaining stored columns, verbatim, last (earlier steps may touch them).
      if (m.record) {
        const cols = Object.keys(m.record).filter((k) => mediaCols.has(k) && !MEDIA_RECORD_SKIP.has(k));
        if (cols.length) db.prepare(`UPDATE media SET ${cols.map((c) => `"${c}" = ?`).join(", ")} WHERE id = ?`).run(...cols.map((c) => m.record![c]), id);
      }
    }
    const idOf = (uid: string | null) => (uid ? ((db.prepare(`SELECT id FROM media WHERE uid = ?`).get(uid) as { id: number } | undefined)?.id ?? null) : null);
    for (const l of b.lists ?? []) {
      const found = db.prepare(`SELECT id FROM list WHERE name = ? AND created_at = ?`).get(l.name, l.createdAt) as { id: number } | undefined;
      const listId =
        found?.id ??
        Number(
          (db
            .prepare(`INSERT INTO list (name, description, sort, sort_key, position, share_token, share_ratings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
            .get(l.name, l.description, l.sort, l.sortKey, l.position, l.shareToken, l.shareRatings ?? 0, l.createdAt, nowIso()) as { id: number }).id,
        );
      const ins = db.prepare(`INSERT OR IGNORE INTO list_item (list_id, media_id, position, added_at) VALUES (?, ?, ?, ?)`);
      for (const it of l.items) {
        const mid = idOf(it.uid);
        if (mid) ins.run(listId, mid, it.position, it.addedAt);
      }
    }
    for (const bd of b.boards ?? []) {
      const found = db.prepare(`SELECT id FROM ranking_board WHERE name = ? AND created_at = ?`).get(bd.name, bd.createdAt) as { id: number } | undefined;
      const boardId =
        found?.id ??
        Number(
          (db
            .prepare(`INSERT INTO ranking_board (name, source, source_ref, mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`)
            .get(bd.name, bd.source, bd.sourceRef, bd.mode, bd.createdAt, nowIso()) as { id: number }).id,
        );
      for (const t of bd.top) {
        const mid = idOf(t.uid);
        if (mid) db.prepare(`INSERT OR IGNORE INTO board_top (board_id, media_id, position) VALUES (?, ?, ?)`).run(boardId, mid, t.position);
      }
      for (const t of bd.tiers) {
        const mid = idOf(t.uid);
        if (mid) db.prepare(`INSERT OR IGNORE INTO board_tier (board_id, media_id, tier, position) VALUES (?, ?, ?, ?)`).run(boardId, mid, t.tier, t.position);
      }
    }
    for (const d of b.dismissed ?? []) db.prepare(`INSERT OR IGNORE INTO recommendation_dismissed (key, title, dismissed_at) VALUES (?, ?, ?)`).run(d.key, d.title, d.dismissedAt);
    for (const r of b.imports ?? [])
      db.prepare(`INSERT OR IGNORE INTO import_record (source, external_id, media_id, content_hash, decision, payload, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        r.source, r.externalId, idOf(r.uid), r.contentHash, r.decision, r.payload, r.importedAt,
      );
    for (const j of b.jobSettings ?? [])
      db.prepare(`INSERT ${mode === "replace" ? "OR REPLACE" : "OR IGNORE"} INTO job_setting (key, enabled, updated_at) VALUES (?, ?, ?)`).run(j.key, j.enabled ? 1 : 0, nowIso());
    if (b.genres?.length) {
      // Sprint 05 fix: titles restored from a backup that records its rule-added genres keep exactly those;
      // only the library's other titles are recalculated (older backups: everything, as before).
      if (!b.media.some((m) => m.autoGenres !== undefined)) applyGenres(db);
      else {
        const others = (db.prepare(`SELECT id, uid FROM media`).all() as { id: number; uid: string }[]).filter((r) => !restoredUids.has(r.uid)).map((r) => r.id);
        if (others.length) applyGenres(db, { mediaIds: others });
      }
    }
    if (b.rankings) restoreRankings(b.rankings, db);
    if (b.releaseOrder) restoreReleaseOrder(b.releaseOrder, db);
    if (b.rewatches) restoreRewatches(b.rewatches, db);
    if (b.anticipation) restoreAnticipation(b.anticipation, db);
    // Arena matches, ratings of arcs/moments/characters, award nominees, memory and wiki links… point at
    // entities by (kind, id), not a foreign key. A rebuilt title has new ids, so in a merge every such row
    // is re-resolved from its stable reference: the library's own rows first (your values win), then any
    // the backup alone has. (libraryEco holds all of them, exported before the rebuild.)
    if (libraryEco) for (const t of POLYMORPHIC_TABLES) if (libraryEco.tables[t]?.length) db.prepare(`DELETE FROM ${t}`).run();
    if (b.ecosystem) eco = importEco(db, b.ecosystem, undefined, libraryEco ? "plain" : undefined);
    if (survivorEco) {
      for (const t of POLYMORPHIC_TABLES) if (survivorEco.tables[t]?.length) db.prepare(`DELETE FROM ${t}`).run();
      eco = importEco(db, survivorEco, eco ?? undefined); // OR IGNORE: refills links cleared by the rebuild, re-creates polymorphic rows
      repointEco(db, survivorEco);
    }
    if (libraryEco) {
      eco = importEco(db, libraryEco, eco ?? undefined, "plain");
      eco = importEco(db, libraryEco, eco, "polymorphic");
      if (b.ecosystem) eco = importEco(db, b.ecosystem, eco, "polymorphic");
      repointEco(db, libraryEco); // Sprint 05 rows that stayed in place and point at rebuilt titles by id
    }
    // Sprint 05: external ids re-created with a restored title get back their original "added" time
    // (only rows made by this restore; an id the library already had keeps its own).
    for (const x of b.ecosystem?.tables.media_external_id ?? [])
      if (typeof x.created_at === "string")
        db.prepare(`UPDATE media_external_id SET created_at = ? WHERE media_id = (SELECT id FROM media WHERE uid = ?) AND provider = ? AND external_id = ? AND created_at >= ?`).run(x.created_at, x.media_id, x.provider, x.external_id, startedAt);
    // Sprint 05: Recently deleted entries keep rows by internal id. After a restore that rebuilt
    // titles (every replace; a merge that replaced titles), those ids can belong to other records, so
    // older entries stay listed (nothing is lost) but are no longer put back automatically.
    if (mode === "replace" || counts.replaced > 0)
      db.prepare(`INSERT OR REPLACE INTO app_setting (key, value, updated_at) VALUES (?, ?, ?)`).run(RESTORE_EPOCH_KEY, nowIso(), nowIso());
    // Recently deleted from the backup: added (never replacing an entry this library has), verbatim.
    if (b.recentlyDeleted?.length) {
      const extra = db.prepare(`SELECT 1 FROM pragma_table_info('undo_entry') WHERE name = 'expires_at'`).get();
      const ins = extra
        ? db.prepare(`INSERT OR IGNORE INTO undo_entry (token, label, snapshot, created_at, restored_at, entity, entity_id, expires_at) VALUES (?,?,?,?,?,?,?,?)`)
        : db.prepare(`INSERT OR IGNORE INTO undo_entry (token, label, snapshot, created_at, restored_at) VALUES (?,?,?,?,?)`);
      const added: string[] = [];
      for (const u of b.recentlyDeleted)
        if ((extra ? ins.run(u.token, u.label, u.snapshot, u.createdAt, u.restoredAt, u.entity ?? null, u.entityId ?? null, u.expiresAt ?? null) : ins.run(u.token, u.label, u.snapshot, u.createdAt, u.restoredAt)).changes) added.push(u.token);
      if (added.length) {
        const prev = (db.prepare(`SELECT value FROM app_setting WHERE key = ?`).get(RESTORED_UNDO_KEY) as { value: string } | undefined)?.value;
        const list = [...new Set([...(prev ? (JSON.parse(prev) as string[]) : []), ...added])];
        db.prepare(`INSERT OR REPLACE INTO app_setting (key, value, updated_at) VALUES (?, ?, ?)`).run(RESTORED_UNDO_KEY, JSON.stringify(list), nowIso());
      }
    }
    audit(db, "restore_backup", "library", null, { mode, ...counts, snapshot: path.basename(snapshot) });
  })()); // a restore never records (fabricates) Time Machine history
  return { ...counts, ecosystem: eco, snapshot: path.basename(snapshot) };
}
