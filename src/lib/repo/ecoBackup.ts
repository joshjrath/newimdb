/**
 * Backup v3: the multi-media ecosystem (games, books, manga and comics, sessions, characters,
 * franchises, queue, calendar, Together, services, preferences and history corrections).
 *
 * Rows are written with stable references instead of database ids: titles by uid, rows that
 * have a uid by uid, reading units by (title, kind, continuity, number), episodes by (title,
 * season position, number), boards by (name, created). A restore translates them back, so ids
 * can differ while every record keeps its identity.
 *
 * Restoring never silently overwrites: rows are inserted only when absent ("OR IGNORE" on each
 * table's natural key). The one place a backup's copy replaces yours is a title you chose to
 * restore (the title is rebuilt); the library's own records for it fill in anything the backup
 * lacks, afterwards.
 */
import { nowIso, type DB } from "../db";

type Row = Record<string, unknown>;
type Ref = "media" | "edition" | "run" | "service" | "space" | "unit" | "character" | "franchise" | "board" | "person" | "episode" | "segment";

interface Spec {
  table: string;
  cols: string[];
  refs?: Record<string, Ref>;
  /** Columns that identify a row when the table has no UNIQUE constraint covering them. */
  manualKey?: string[];
  where?: string;
}
/** In dependency order: a row's references are always restored before it. */
export const ECO_TABLES: Spec[] = [
  { table: "media_external_id", cols: ["media_id", "provider", "external_id", "created_at"], refs: { media_id: "media" } },
  { table: "media_detail", cols: ["media_id", "subtitle", "series_name", "series_position", "publication_status", "total_chapters", "total_volumes", "page_count", "multiplayer", "coop", "completion_level", "completion_label", "order_note", "updated_at"], refs: { media_id: "media" } },
  { table: "media_creator", cols: ["media_id", "name", "role", "position"], refs: { media_id: "media" } },
  { table: "edition", cols: ["uid", "media_id", "label", "format", "platform", "publisher", "isbn", "released_on", "page_count", "duration_min", "note", "created_at"], refs: { media_id: "media" } },
  { table: "service", cols: ["uid", "name", "category", "cost_cents", "currency", "billing", "renews_on", "status", "access", "shared_with", "region", "color", "note", "created_at", "updated_at"] },
  { table: "media_access", cols: ["uid", "media_id", "edition_id", "service_id", "access", "platform", "since", "until", "note", "created_at"], refs: { media_id: "media", edition_id: "edition", service_id: "service" } },
  { table: "run", cols: ["uid", "media_id", "edition_id", "number", "label", "started_on", "finished_on", "outcome", "percent", "position", "position_unit", "note", "created_at", "updated_at"], refs: { media_id: "media", edition_id: "edition" } },
  { table: "space", cols: ["uid", "name", "color", "note", "archived", "created_at", "updated_at"] },
  { table: "space_member", cols: ["space_id", "person_id"], refs: { space_id: "space", person_id: "person" } },
  { table: "space_item", cols: ["space_id", "media_id", "list", "position", "added_at"], refs: { space_id: "space", media_id: "media" } },
  { table: "activity_session", cols: ["uid", "media_id", "run_id", "kind", "started_at", "ended_at", "duration_min", "from_pos", "to_pos", "unit", "note", "space_id", "also_personal", "source", "created_at", "updated_at"], refs: { media_id: "media", run_id: "run", space_id: "space" } },
  { table: "milestone", cols: ["uid", "media_id", "kind", "title", "position", "done_at", "percent", "spoiler", "note", "source", "created_at"], refs: { media_id: "media" } },
  { table: "reading_unit", cols: ["media_id", "kind", "parent_id", "number", "sort_key", "title", "released_on", "cover_url", "continuity", "pages", "order_certain", "created_at"], refs: { media_id: "media", parent_id: "unit" } },
  { table: "reading_mark", cols: ["unit_id", "state", "rating", "favorite", "read_at", "updated_at"], refs: { unit_id: "unit" } },
  { table: "collected_issue", cols: ["collected_id", "issue_id", "position"], refs: { collected_id: "unit", issue_id: "unit" } },
  { table: "rating_criterion", cols: ["key", "label", "kinds", "weight", "position", "hidden", "builtin", "created_at"] },
  { table: "criterion_score", cols: ["media_id", "criterion", "score", "note", "updated_at"], refs: { media_id: "media" } },
  { table: "character", cols: ["uid", "name", "image_url", "description", "provider", "external_id", "rating", "favorite", "note", "created_at", "updated_at"] },
  { table: "character_role", cols: ["character_id", "media_id", "role", "first_appearance", "first_sort", "source"], refs: { character_id: "character", media_id: "media" } },
  { table: "franchise", cols: ["uid", "name", "kind", "description", "poster_url", "rating", "note", "created_at", "updated_at"] },
  { table: "franchise_member", cols: ["franchise_id", "media_id", "order_position", "order_source", "continuity", "note", "source", "added_at"], refs: { franchise_id: "franchise", media_id: "media" } },
  { table: "media_relation", cols: ["from_media_id", "to_media_id", "relation", "source", "provider", "hidden", "note", "created_at"], refs: { from_media_id: "media", to_media_id: "media" } },
  { table: "queue_item", cols: ["uid", "media_id", "space_id", "lane", "position", "note", "added_at", "updated_at"], refs: { media_id: "media", space_id: "space" } },
  { table: "plan_event", cols: ["uid", "media_id", "title", "kind", "starts_on", "start_time", "duration_min", "target", "note", "space_id", "done_at", "created_at", "updated_at"], refs: { media_id: "media", space_id: "space" } },
  { table: "release_event", cols: ["uid", "media_id", "kind", "title", "date", "precision", "status", "previous_date", "source", "provider_ref", "note", "created_at", "updated_at"], refs: { media_id: "media" } },
  { table: "shared_episode", cols: ["space_id", "episode_id", "marked_at"], refs: { space_id: "space", episode_id: "episode" } },
  { table: "shared_unit", cols: ["space_id", "unit_id", "marked_at"], refs: { space_id: "space", unit_id: "unit" } },
  { table: "shared_rating", cols: ["space_id", "media_id", "rater", "rating", "note", "updated_at"], refs: { space_id: "space", media_id: "media" } },
  { table: "board_entry", cols: ["board_id", "entity", "entity_id", "tier", "position", "added_at"], refs: { board_id: "board" } },
  { table: "availability", cols: ["media_id", "source", "service_name", "offer", "region", "url", "verified_at"], refs: { media_id: "media" } },
  { table: "saved_filter", cols: ["name", "scope", "query", "position", "created_at"], manualKey: ["name", "scope", "created_at"] },
  { table: "goal", cols: ["metric", "period", "period_key", "target", "created_at"] },
  { table: "app_setting", cols: ["key", "value", "updated_at"] },
  // Sprint 03
  { table: "arena_match", cols: ["uid", "subject", "scope", "left_id", "right_id", "result", "created_at", "undone_at"] },
  { table: "rec_feedback", cols: ["uid", "subject_key", "title", "kind", "mode", "features", "created_at", "undone_at"] },
  { table: "taste_adjustment", cols: ["uid", "dimension", "value", "stance", "note", "created_at"] },
  { table: "duration_estimate", cols: ["media_id", "minutes", "scope", "note", "updated_at"], refs: { media_id: "media" } },
  { table: "currency_rate", cols: ["currency", "base", "rate", "updated_at"] },
  { table: "notification", cols: ["uid", "category", "dedup_key", "title", "body", "href", "sources", "created_at", "due_at", "read_at", "dismissed_at", "snoozed_until"] },
  { table: "together_slot", cols: ["space_id", "weekday", "start_min", "end_min", "note", "created_at"], refs: { space_id: "space" }, manualKey: ["space_id", "weekday", "start_min", "end_min"] },
  { table: "activity_edit", cols: ["at", "source", "source_id", "field", "before", "after", "reverted_at"], manualKey: ["at", "source", "source_id", "field"] },
  { table: "merge_log", cols: ["at", "kind", "kept_media_id", "kept_uid", "kept_title", "removed_uid", "removed_title", "snapshot", "conflicts", "resolved_at"], refs: { kept_media_id: "media" }, manualKey: ["at", "kept_uid", "removed_uid"] },
];
const ENTITY_REF: Record<string, Ref> = { media: "media", character: "character", franchise: "franchise", run: "run", unit: "unit", segment: "segment", episode: "episode" };
/** Tables whose rows point at an entity chosen by another column (board entries, arena matches). */
const ENTITY_COLS: Record<string, { kind: string; ids: string[] }> = { board_entry: { kind: "entity", ids: ["entity_id"] }, arena_match: { kind: "subject", ids: ["left_id", "right_id"] } };

export type EcoBackup = {
  tables: Record<string, Row[]>;
  /** Tables this backup describes (present even when empty). Absent in older backups. */
  covers?: string[];
  /** Extras on v2 structures: collection kind/rules/cover/favourite/note, list item notes, board subject, arc scope. */
  listExtras: { name: string; createdAt: string; kind: string; rules: string | null; coverUrl: string | null; favorite: boolean; note: string; itemNotes: { uid: string; note: string }[] }[];
  boardSubjects: { name: string; createdAt: string; subject: string }[];
  arcScopes: { uid: string; name: string; firstEp: number; scope: string }[];
};

const hasTable = (db: DB, t: string) => Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t));

// ---- stable reference encoding ------------------------------------------------------------

function encoders(db: DB) {
  const memo = new Map<string, Map<number, string>>();
  const map = (k: string, sql: string) => {
    if (!memo.has(k)) memo.set(k, new Map((db.prepare(sql).all() as { id: number; ref: string }[]).map((r) => [r.id, r.ref])));
    return memo.get(k)!;
  };
  const uidSql = (t: string) => `SELECT id, uid AS ref FROM ${t}`;
  const enc: Record<Ref, () => Map<number, string>> = {
    media: () => map("media", uidSql("media")),
    edition: () => map("edition", uidSql("edition")),
    run: () => map("run", uidSql("run")),
    service: () => map("service", uidSql("service")),
    space: () => map("space", uidSql("space")),
    character: () => map("character", uidSql("character")),
    franchise: () => map("franchise", uidSql("franchise")),
    person: () => map("person", `SELECT id, name AS ref FROM person`),
    board: () => map("board", `SELECT id, name || char(31) || created_at AS ref FROM ranking_board`),
    unit: () => map("unit", `SELECT u.id, m.uid || char(31) || u.kind || char(31) || COALESCE(u.continuity, '') || char(31) || u.number AS ref FROM reading_unit u JOIN media m ON m.id = u.media_id`),
    segment: () => map("segment", `SELECT s.id, m.uid || char(31) || s.position AS ref FROM segment s JOIN media m ON m.id = s.media_id`),
    episode: () => map("episode", `SELECT e.id, m.uid || char(31) || s.position || char(31) || e.number AS ref FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id`),
  };
  return (r: Ref, id: unknown) => (id == null ? null : (enc[r]().get(Number(id)) ?? undefined));
}
function decoders(db: DB) {
  // Only hits are cached: a row inserted later in the same restore must still resolve.
  const cache = new Map<string, number>();
  const stmts = new Map<string, { get: (...a: unknown[]) => unknown }>();
  const q = (k: string, sql: string, ...a: unknown[]) => {
    const hit = cache.get(k);
    if (hit != null) return hit;
    if (!stmts.has(sql)) stmts.set(sql, db.prepare(sql) as unknown as { get: (...a: unknown[]) => unknown });
    const id = (stmts.get(sql)!.get(...a) as { id: number } | undefined)?.id ?? null;
    if (id != null) cache.set(k, id);
    return id;
  };
  const S = String.fromCharCode(31);
  return (r: Ref, ref: unknown): number | null => {
    if (ref == null) return null;
    const s = String(ref);
    const k = `${r}:${s}`;
    switch (r) {
      case "person": return q(k, `SELECT id FROM person WHERE name = ? COLLATE NOCASE`, s);
      case "board": { const [n, c] = s.split(S); return q(k, `SELECT id FROM ranking_board WHERE name = ? AND created_at = ?`, n, c); }
      case "unit": { const [m, kind, cont, num] = s.split(S); return q(k, `SELECT u.id FROM reading_unit u JOIN media m ON m.id = u.media_id WHERE m.uid = ? AND u.kind = ? AND COALESCE(u.continuity, '') = ? AND u.number = ?`, m, kind, cont, num); }
      case "segment": { const [m, pos] = s.split(S); return q(k, `SELECT s.id FROM segment s JOIN media m ON m.id = s.media_id WHERE m.uid = ? AND s.position = ?`, m, Number(pos)); }
      case "episode": { const [m, pos, num] = s.split(S); return q(k, `SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE m.uid = ? AND s.position = ? AND e.number = ?`, m, Number(pos), Number(num)); }
      default: return q(k, `SELECT id FROM ${r === "media" ? "media" : r} WHERE uid = ?`, s);
    }
  };
}

// ---- export -------------------------------------------------------------------------------

export function exportEco(db: DB): EcoBackup {
  const enc = encoders(db);
  const tables: Record<string, Row[]> = {};
  for (const t of ECO_TABLES) {
    if (!hasTable(db, t.table)) continue;
    const rows = db.prepare(`SELECT ${t.cols.join(", ")} FROM ${t.table} ${t.where ?? ""}`).all() as Row[];
    const out: Row[] = [];
    rows: for (const r of rows) {
      const o: Row = { ...r };
      for (const [c, ref] of Object.entries(t.refs ?? {})) {
        const v = enc(ref, r[c]);
        if (v === undefined) continue rows; // dangling reference: nothing to keep
        o[c] = v;
      }
      const ec = ENTITY_COLS[t.table];
      if (ec) {
        const kind = String(r[ec.kind]);
        const ref = ENTITY_REF[kind];
        for (const col of ec.ids) {
          if (ref) {
            const v = enc(ref, r[col]);
            if (v == null) continue rows;
            o[col] = v;
          } else if (kind === "arc") {
            const a = db.prepare(`SELECT m.uid, a.name, a.first_ep FROM arc a JOIN media m ON m.id = a.media_id WHERE a.id = ?`).get(r[col]) as { uid: string; name: string; first_ep: number } | undefined;
            if (!a) continue rows;
            o[col] = [a.uid, a.name, a.first_ep].join(String.fromCharCode(31));
          }
        }
      }
      out.push(o);
    }
    if (out.length) tables[t.table] = out;
  }
  const uidOf = enc;
  const lists = hasTable(db, "list") && (db.prepare(`SELECT 1 FROM pragma_table_info('list') WHERE name = 'kind'`).get() ? true : false);
  return {
    tables,
    covers: ECO_TABLES.map((t) => t.table).filter((t) => hasTable(db, t)),
    listExtras: lists
      ? (db.prepare(`SELECT id, name, created_at, kind, rules, cover_url, favorite, note FROM list`).all() as Row[]).map((l) => ({
          name: String(l.name), createdAt: String(l.created_at), kind: String(l.kind), rules: (l.rules as string) ?? null, coverUrl: (l.cover_url as string) ?? null, favorite: Boolean(l.favorite), note: String(l.note ?? ""),
          itemNotes: (db.prepare(`SELECT media_id, note FROM list_item WHERE list_id = ? AND note <> ''`).all(l.id) as { media_id: number; note: string }[]).flatMap((i) => (uidOf("media", i.media_id) ? [{ uid: uidOf("media", i.media_id)!, note: i.note }] : [])),
        }))
      : [],
    boardSubjects: db.prepare(`SELECT 1 FROM pragma_table_info('ranking_board') WHERE name = 'subject'`).get()
      ? (db.prepare(`SELECT name, created_at, subject FROM ranking_board WHERE subject <> 'media'`).all() as { name: string; created_at: string; subject: string }[]).map((b) => ({ name: b.name, createdAt: b.created_at, subject: b.subject }))
      : [],
    arcScopes: db.prepare(`SELECT 1 FROM pragma_table_info('arc') WHERE name = 'scope'`).get()
      ? (db.prepare(`SELECT m.uid, a.name, a.first_ep, a.scope FROM arc a JOIN media m ON m.id = a.media_id WHERE a.scope <> 'episode'`).all() as { uid: string; name: string; first_ep: number; scope: string }[]).map((a) => ({ uid: a.uid, name: a.name, firstEp: a.first_ep, scope: a.scope }))
      : [],
  };
}

// ---- import -------------------------------------------------------------------------------

export interface EcoImportResult {
  inserted: Record<string, number>;
  kept: Record<string, number>;
  /** Rows whose title/parent isn't in this library (e.g. a title you didn't restore). */
  unresolved: Record<string, number>;
}

/** Insert rows that aren't there yet. Never updates an existing row. */
export function importEco(db: DB, eco: EcoBackup, result: EcoImportResult = { inserted: {}, kept: {}, unresolved: {} }): EcoImportResult {
  const bump = (m: Record<string, number>, k: string, n = 1) => (m[k] = (m[k] ?? 0) + n);
  const S = String.fromCharCode(31);
  for (const t of ECO_TABLES) {
    const rows = eco.tables[t.table];
    if (!rows?.length || !hasTable(db, t.table)) continue;
    const cols = t.table === "reading_unit" ? t.cols.filter((c) => c !== "parent_id") : t.cols;
    const ins = db.prepare(`INSERT OR IGNORE INTO ${t.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
    const dec = decoders(db);
    for (const r of rows) {
      const o: Row = { ...r };
      let bad = false;
      for (const [c, ref] of Object.entries(t.refs ?? {})) {
        if (t.table === "reading_unit" && c === "parent_id") continue;
        if (r[c] == null) continue;
        const id = dec(ref, r[c]);
        if (id == null) {
          // A missing optional link (edition, run, space on a session…) is dropped, not the row.
          if (["edition_id", "service_id", "run_id"].includes(c) || (c === "space_id" && ["activity_session", "plan_event"].includes(t.table)) || (c === "media_id" && t.table === "plan_event") || (c === "kept_media_id")) o[c] = null;
          else bad = true;
        } else o[c] = id;
      }
      const ec = ENTITY_COLS[t.table];
      if (ec && !bad) {
        const kind = String(r[ec.kind]);
        const ref = ENTITY_REF[kind];
        for (const col of ec.ids) {
          let id: number | null = null;
          if (ref) id = dec(ref, r[col]);
          else if (kind === "arc") {
            const [uid, name, first] = String(r[col]).split(S);
            id = (db.prepare(`SELECT a.id FROM arc a JOIN media m ON m.id = a.media_id WHERE m.uid = ? AND a.name = ? AND a.first_ep = ?`).get(uid, name, Number(first)) as { id: number } | undefined)?.id ?? null;
          }
          if (id == null) bad = true;
          else o[col] = id;
        }
      }
      if (bad) {
        bump(result.unresolved, t.table);
        continue;
      }
      if (t.manualKey && db.prepare(`SELECT 1 FROM ${t.table} WHERE ${t.manualKey.map((k) => `${k} IS ?`).join(" AND ")}`).get(...t.manualKey.map((k) => o[k]))) {
        bump(result.kept, t.table);
        continue;
      }
      if (t.table === "run" && !db.prepare(`SELECT 1 FROM run WHERE uid = ?`).get(o.uid) && db.prepare(`SELECT 1 FROM run WHERE media_id = ? AND number = ?`).get(o.media_id, o.number))
        o.number = Number((db.prepare(`SELECT MAX(number) + 1 n FROM run WHERE media_id = ?`).get(o.media_id) as { n: number }).n); // keep both playthroughs, renumbered
      const changes = ins.run(...cols.map((c) => o[c] ?? (c === "note" ? "" : null))).changes;
      bump(changes ? result.inserted : result.kept, t.table);
    }
    if (t.table === "reading_unit") {
      // Second pass: parents, now that every unit exists.
      const dec = decoders(db);
      for (const r of rows) {
        if (r.parent_id == null) continue;
        const self = dec("unit", [r.media_id, r.kind, r.continuity ?? "", r.number].join(S));
        const parent = dec("unit", r.parent_id);
        if (self && parent) db.prepare(`UPDATE reading_unit SET parent_id = ? WHERE id = ? AND parent_id IS NULL`).run(parent, self);
      }
    }
  }
  // A plan's title link is cleared (not deleted) when its title is rebuilt by a restore; put it back.
  for (const r of eco.tables.plan_event ?? []) {
    if (r.media_id == null) continue;
    const mid = (db.prepare(`SELECT id FROM media WHERE uid = ?`).get(r.media_id) as { id: number } | undefined)?.id;
    if (mid) db.prepare(`UPDATE plan_event SET media_id = ? WHERE uid = ? AND media_id IS NULL`).run(mid, r.uid);
  }
  for (const l of eco.listExtras ?? []) {
    const row = db.prepare(`SELECT id, kind FROM list WHERE name = ? AND created_at = ?`).get(l.name, l.createdAt) as { id: number; kind: string } | undefined;
    if (!row) continue;
    // Only fill in extras on a collection that doesn't have them (never overwrite yours).
    db.prepare(`UPDATE list SET kind = CASE WHEN kind = 'manual' THEN ? ELSE kind END, rules = COALESCE(rules, ?), cover_url = COALESCE(cover_url, ?), favorite = MAX(favorite, ?), note = CASE WHEN note = '' THEN ? ELSE note END WHERE id = ?`).run(
      l.kind, l.rules, l.coverUrl, l.favorite ? 1 : 0, l.note, row.id,
    );
    for (const n of l.itemNotes) db.prepare(`UPDATE list_item SET note = ? WHERE list_id = ? AND note = '' AND media_id = (SELECT id FROM media WHERE uid = ?)`).run(n.note, row.id, n.uid);
  }
  for (const b of eco.boardSubjects ?? []) db.prepare(`UPDATE ranking_board SET subject = ? WHERE name = ? AND created_at = ? AND subject = 'media' AND NOT EXISTS (SELECT 1 FROM board_top WHERE board_id = ranking_board.id) AND NOT EXISTS (SELECT 1 FROM board_tier WHERE board_id = ranking_board.id)`).run(b.subject, b.name, b.createdAt);
  for (const a of eco.arcScopes ?? []) db.prepare(`UPDATE arc SET scope = ? WHERE scope = 'episode' AND name = ? AND first_ep = ? AND media_id = (SELECT id FROM media WHERE uid = ?)`).run(a.scope, a.name, a.firstEp, a.uid);
  return result;
}

/** Tables a "replace" restore empties (the rest go with their titles). */
/** Tables a "replace" restore empties first, when the backup covers them. */
export const ECO_STANDALONE = ["service", "space", "rating_criterion", "character", "franchise", "plan_event", "saved_filter", "goal", "app_setting", "activity_edit", "arena_match", "rec_feedback", "taste_adjustment", "currency_rate", "notification"];
/** What backups made before `covers` existed (Sprint 02) carried. */
export const LEGACY_STANDALONE = ["service", "space", "rating_criterion", "character", "franchise", "plan_event", "saved_filter", "goal", "app_setting", "activity_edit"];
export const ecoStamp = nowIso;
