import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { insertMedia } from "../../repo/media";
import { audit } from "../../repo/audit";
import { recordHistory } from "../../s5/history/record";
import type { MediaType } from "../../domain/types";
import { PARSERS } from "./parsers";
import { FILLABLE, type BatchSummary, type FieldKey, type ImportItem, type ImportSource, type PreviewItem, type RollbackData, type SourceStatus } from "./types";

/**
 * Import engine: preview (dry run) → you decide → apply → optional rollback.
 *
 * Rules (never relaxed):
 *  - Your ratings, reviews, statuses, dates and progress are NEVER overwritten. Where you have a value
 *    and the export differs, it is listed as a conflict and yours is kept; the incoming value is stored
 *    only in the import record's payload.
 *  - An empty field on an existing title is filled only when you approve it for that row.
 *  - Nothing is merged or deleted automatically. Title-only matches need your decision.
 *  - Applying a batch records exactly what changed, so the whole batch can be rolled back. Rollback
 *    refuses (changing nothing) if you've edited those records since.
 */
export const MAX_ITEMS = 10_000;
const KIND_COMPAT: Record<MediaType, MediaType[]> = { movie: ["movie"], tv: ["tv", "anime"], anime: ["anime", "tv"], game: ["game"], book: ["book"], manga: ["manga"], comic: ["comic", "manga"] };

export function normTitle(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/^(the|a|an) /, "")
    .trim();
}

const providerKey = (source: ImportSource, it: ImportItem) => `import:${source}`;
const extIdsFor = (source: ImportSource, it: ImportItem): [string, string][] => {
  const out: [string, string][] = [[providerKey(source, it), it.externalId]];
  if (it.ids.mal) out.push(["mal", String(it.ids.mal)]);
  if (it.ids.anilist) out.push(["anilist", String(it.ids.anilist)]);
  if (it.ids.isbn) out.push(["isbn", it.ids.isbn]);
  if (it.ids.steam) out.push(["steam", String(it.ids.steam)]);
  return out;
};

/**
 * Sprint 05: an entry's content fingerprint, independent of the source's own id (which some exports
 * derive from the title, or change between exports). Same kind, title, year, date, rating, status
 * and review → the same entry.
 */
export function entryFingerprint(source: ImportSource, it: ImportItem): string {
  const f = it.fields;
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([source, it.kind, normTitle(it.title), it.year ?? null, f.watchedOn ?? null, f.ratingRaw ?? f.rating ?? null, f.status ?? null, (f.review ?? "").trim().slice(0, 500), f.platform ?? null]))
    .digest("hex")
    .slice(0, 32);
}

interface Yours { id: number; title: string; type: MediaType; year: number | null; rating: number | null; status: string | null; watched_on: string | null; body: string | null }
const YOURS_SQL = `SELECT m.id, m.title, m.type, m.year, r.rating, r.status, r.watched_on, NULLIF(r.body, '') AS body FROM media m LEFT JOIN review r ON r.media_id = m.id`;

function fieldOf(y: Yours, f: FieldKey): unknown {
  return f === "rating" ? y.rating : f === "status" ? y.status : f === "watchedOn" ? y.watched_on : y.body;
}

export function previewItems(source: ImportSource, items: ImportItem[], db: DB = getDb()): PreviewItem[] {
  if (items.length > MAX_ITEMS) throw new RepoError("invalid", `This file has ${items.length} entries; at most ${MAX_ITEMS} can be previewed at once. Split it and import in parts.`);
  const byExt = db.prepare(`SELECT media_id FROM media_external_id WHERE provider = ? AND external_id = ? LIMIT 1`);
  const byMalCol = db.prepare(`SELECT id FROM media WHERE mal_id = ? LIMIT 1`);
  const byAniCol = db.prepare(`SELECT id FROM media WHERE anilist_id = ? LIMIT 1`);
  const byIsbn = db.prepare(`SELECT media_id FROM edition WHERE replace(isbn, '-', '') = ? LIMIT 1`);
  const yoursById = db.prepare(`${YOURS_SQL} WHERE m.id = ?`);
  const prior = db.prepare(`SELECT content_hash, media_id FROM import_record WHERE source = ? AND external_id = ?`);
  // Fingerprints of everything already imported from this source (Sprint 05), so a re-export with new ids isn't imported again.
  const priorFp = new Map<string, { external_id: string; media_id: number | null }>();
  for (const r of db.prepare(`SELECT external_id, media_id, json_extract(payload, '$.fp') AS fp FROM import_record WHERE source = ? AND payload IS NOT NULL AND json_valid(payload)`).all(`import:${source}`) as { external_id: string; media_id: number | null; fp: string | null }[])
    if (r.fp && !priorFp.has(r.fp)) priorFp.set(r.fp, r);
  const watchOn = db.prepare(`SELECT 1 FROM watch_log WHERE media_id = ? AND watched_on = ? LIMIT 1`);
  const watchRef = db.prepare(`SELECT 1 FROM watch_log WHERE source_ref = ? LIMIT 1`);
  /** Titles this file proposes to create, by kind + normalised title + year: later rows link to the first. */
  const creating = new Map<string, number>();
  // Title index (kind-compatible), built once.
  const titles = new Map<string, Yours[]>();
  for (const y of db.prepare(YOURS_SQL).all() as Yours[]) {
    const k = normTitle(y.title);
    if (!titles.has(k)) titles.set(k, []);
    titles.get(k)!.push(y);
  }
  const seen = new Set<string>();
  const seenFp = new Set<string>();
  return items.map((it, n): PreviewItem => {
    const fingerprint = entryFingerprint(source, it);
    const base = { n, item: it, conflicts: [], fills: [], unchanged: false, duplicateInBatch: false, fingerprint, duplicateOf: null, sameAs: null, activity: null } as Omit<PreviewItem, "mediaId" | "mediaTitle" | "matchBy" | "proposed" | "reason">;
    const key = `${it.externalId}`;
    if (seen.has(key) || seenFp.has(fingerprint)) return { ...base, duplicateInBatch: true, mediaId: null, mediaTitle: null, matchBy: null, proposed: "skip", reason: "Appears earlier in this file." };
    seen.add(key);
    seenFp.add(fingerprint);
    let mediaId: number | null = null;
    let matchBy: PreviewItem["matchBy"] = null;
    const src = `import:${source}`;
    const p = prior.get(src, it.externalId) as { content_hash: string | null; media_id: number | null } | undefined;
    const ext = byExt.get(src, it.externalId) as { media_id: number } | undefined;
    if (ext) [mediaId, matchBy] = [ext.media_id, "external_id"];
    else {
      for (const [prov, val] of extIdsFor(source, it).slice(1)) {
        const hit = (byExt.get(prov, val) as { media_id: number } | undefined)?.media_id
          ?? (prov === "mal" ? (byMalCol.get(Number(val)) as { id: number } | undefined)?.id : prov === "anilist" ? (byAniCol.get(Number(val)) as { id: number } | undefined)?.id : prov === "isbn" ? (byIsbn.get(val) as { media_id: number } | undefined)?.media_id : undefined);
        if (hit) {
          [mediaId, matchBy] = [hit, "provider_id"];
          break;
        }
      }
    }
    if (mediaId == null) {
      const cands = (titles.get(normTitle(it.title)) ?? []).filter((y) => KIND_COMPAT[it.kind].includes(y.type));
      const exact = cands.filter((y) => it.year != null && y.year === it.year);
      if (exact.length === 1) [mediaId, matchBy] = [exact[0].id, "title_year"];
      else if (cands.length === 1 && (it.year == null || cands[0].year == null)) [mediaId, matchBy] = [cands[0].id, "title_only"];
      else if (cands.length > 1) {
        return { ...base, mediaId: null, mediaTitle: null, matchBy: null, proposed: "skip", reason: `${cands.length} titles in your library share this name. Choose "link" on the right one from its page, or create it as new.` };
      }
    }
    // Sprint 05: the same entry imported earlier under another id (a re-export): nothing to do.
    const again = !p ? priorFp.get(fingerprint) : undefined;
    if (again && again.external_id !== it.externalId) {
      const t = again.media_id != null ? (yoursById.get(again.media_id) as Yours | undefined) : undefined;
      return { ...base, unchanged: true, duplicateOf: again.external_id, mediaId: t ? t.id : mediaId, mediaTitle: t?.title ?? null, matchBy: t ? "external_id" : matchBy, proposed: "skip", reason: "Already imported from an earlier export (the same entry under a different id)." };
    }
    const titleKey = `${it.kind}|${normTitle(it.title)}|${it.year ?? ""}`;
    if (mediaId == null) {
      const first = creating.get(titleKey);
      if (first != null) {
        const act = it.fields.watchedOn ? { kind: "watch" as const, on: it.fields.watchedOn, rating: it.fields.rating ?? null, rewatch: true, exists: false } : null;
        return { ...base, sameAs: first, activity: act, mediaId: null, mediaTitle: null, matchBy: "title_year", proposed: "link", reason: `Same title as row ${first + 1} of this file: linked to it, never a second copy.${act ? " Its date is added to the watch history." : ""}` };
      }
      creating.set(titleKey, n);
      return { ...base, mediaId: null, mediaTitle: null, matchBy: null, proposed: "create", reason: "Not in your library." };
    }
    const y = yoursById.get(mediaId) as Yours;
    const conflicts: PreviewItem["conflicts"] = [];
    const fills: PreviewItem["fills"] = [];
    for (const f of FILLABLE) {
      const inc = it.fields[f];
      if (inc == null || inc === "") continue;
      const mine = fieldOf(y, f);
      if (mine == null || mine === "") fills.push({ field: f, incoming: inc });
      else if (mine !== inc) conflicts.push({ field: f, yours: mine, incoming: inc });
    }
    // A dated watch (Letterboxd diary) on a title whose date you already have, on another day: added to
    // the watch history (additive), unless a watch on that day, or this very entry, is already there.
    let activity: PreviewItem["activity"] = null;
    if (source === "letterboxd" && it.fields.watchedOn && y.watched_on && y.watched_on !== it.fields.watchedOn) {
      const exists = !!watchOn.get(mediaId, it.fields.watchedOn) || !!watchRef.get(`import:${source}:${it.externalId}`.slice(0, 300));
      activity = { kind: "watch", on: it.fields.watchedOn, rating: it.fields.rating ?? null, rewatch: true, exists };
    }
    base.activity = activity;
    const unchanged = !!p && p.content_hash === it.contentHash && p.media_id === mediaId;
    if (unchanged) return { ...base, conflicts, fills: [], unchanged, mediaId, mediaTitle: y.title, matchBy, proposed: "skip", reason: "Already imported; nothing changed in the export since." };
    if (matchBy === "title_only") return { ...base, conflicts, fills, mediaId, mediaTitle: y.title, matchBy, proposed: "skip", reason: "Possible match by name only (no year to confirm). Choose link or create." };
    return { ...base, conflicts, fills, mediaId, mediaTitle: y.title, matchBy, proposed: "link", reason: conflicts.length ? `Matched; ${conflicts.length} of your values differ and will be kept.` : "Matched to your title." };
  });
}

function summarize(items: PreviewItem[]): BatchSummary["counts"] {
  return {
    total: items.length,
    create: items.filter((i) => i.proposed === "create").length,
    link: items.filter((i) => i.proposed === "link").length,
    skip: items.filter((i) => i.proposed === "skip").length,
    conflicts: items.reduce((a, i) => a + i.conflicts.length, 0),
    unchanged: items.filter((i) => i.unchanged).length,
    review: items.filter((i) => i.matchBy === "title_only").length,
  };
}

/** Dry run: parse and compare. Writes only the batch record (status 'preview'); your library is untouched. */
export function previewImport(source: ImportSource, text: string, opts: { fileName?: string | null; sourceStatus?: SourceStatus; label?: string } = {}, db: DB = getDb()) {
  const parse = PARSERS[source];
  if (!parse) throw new RepoError("invalid", `Unknown source ${source}.`);
  let items: ImportItem[];
  try {
    items = parse(text);
  } catch (e) {
    throw new RepoError("invalid", (e as Error).message);
  }
  const preview = previewItems(source, items, db);
  const summary: BatchSummary = { source, sourceStatus: opts.sourceStatus ?? "file", fileName: opts.fileName ?? null, counts: summarize(preview), items: preview, warnings: items.length ? [] : ["No entries were found in this file."] };
  const uid = crypto.randomUUID();
  const { id } = db.prepare(`INSERT INTO import_batch (uid, source, label, status, summary, created_at) VALUES (?,?,?, 'preview', ?, ?) RETURNING id`).get(uid, source, (opts.label ?? opts.fileName ?? "").slice(0, 200), JSON.stringify(summary), nowIso()) as { id: number };
  return { batchId: id, uid, ...summary, items: undefined, sample: preview.slice(0, 50) };
}

export interface BatchRow { id: number; uid: string; source: ImportSource; label: string; status: string; summary: BatchSummary; created_at: string; applied_at: string | null; rolled_back_at: string | null }
export function getBatch(id: number, db: DB = getDb()): BatchRow {
  const r = db.prepare(`SELECT * FROM import_batch WHERE id = ?`).get(id) as (Omit<BatchRow, "summary"> & { summary: string }) | undefined;
  if (!r) throw new RepoError("not_found", "That import batch doesn't exist.");
  return { ...r, summary: JSON.parse(r.summary) as BatchSummary };
}
export function listBatches(db: DB = getDb()) {
  return (db.prepare(`SELECT id, uid, source, label, status, created_at, applied_at, rolled_back_at, json_extract(summary, '$.counts') AS counts, json_extract(summary, '$.sourceStatus') AS source_status FROM import_batch ORDER BY id DESC LIMIT 100`).all() as Record<string, unknown>[]).map((r) => ({ ...r, counts: JSON.parse(String(r.counts ?? "{}")) }));
}
/** One page of a batch's rows, filterable (the browser never receives thousands at once). */
export function batchPage(id: number, opts: { page?: number; pageSize?: number; filter?: "all" | "create" | "link" | "skip" | "conflicts" | "review" } = {}, db: DB = getDb()) {
  const b = getBatch(id, db);
  const f = opts.filter ?? "all";
  const rows = b.summary.items.filter((i) => (f === "all" ? true : f === "conflicts" ? i.conflicts.length > 0 : f === "review" ? i.matchBy === "title_only" : i.proposed === f));
  const size = Math.min(200, Math.max(10, opts.pageSize ?? 50));
  const page = Math.max(1, opts.page ?? 1);
  return { batch: { ...b, summary: { ...b.summary, items: undefined, rollback: undefined } }, total: rows.length, page, pageSize: size, items: rows.slice((page - 1) * size, page * size) };
}

/** `activity: false` declines the dated watch a row would add to your history (Sprint 05). */
export interface Decision { n: number; action: "create" | "link" | "skip"; fill?: FieldKey[]; activity?: boolean }

const reviewRow = (db: DB, mediaId: number) => (db.prepare(`SELECT * FROM review WHERE media_id = ?`).get(mediaId) as Record<string, unknown> | undefined) ?? null;
const COL: Record<FieldKey, string> = { rating: "rating", status: "status", watchedOn: "watched_on", review: "body" };

/**
 * Apply a previewed batch. `decisions` override the proposal per row (by row number); rows without a
 * decision use the proposal, except title-only matches which are skipped unless you decide.
 * Fills happen only for fields you list in `fill` and only when your value is still empty.
 */
export function applyImport(batchId: number, decisions: Decision[] = [], db: DB = getDb()) {
  return db.transaction(() => {
    const b = getBatch(batchId, db);
    if (b.status !== "preview") throw new RepoError("conflict", `This batch is already ${b.status.replace("_", " ")}.`);
    const dec = new Map(decisions.map((d) => [d.n, d]));
    const rb: RollbackData = { created: [], reviews: [], externalIds: [], importRecords: [], createdStamps: [] };
    const res = { created: 0, linked: 0, filled: 0, skipped: 0 };
    const src = `import:${b.source}`;
    const now = nowIso();
    const recBefore = db.prepare(`SELECT * FROM import_record WHERE source = ? AND external_id = ?`);
    const upsertRec = db.prepare(
      `INSERT INTO import_record (source, external_id, media_id, content_hash, decision, payload, imported_at, batch_id, fields) VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(source, external_id) DO UPDATE SET media_id = excluded.media_id, content_hash = excluded.content_hash, decision = excluded.decision, payload = excluded.payload, imported_at = excluded.imported_at, batch_id = excluded.batch_id, fields = excluded.fields`,
    );
    const addExt = db.prepare(`INSERT OR IGNORE INTO media_external_id (media_id, provider, external_id, created_at) VALUES (?,?,?,?)`);
    const rowMedia = new Map<number, number>(); // row number → the title it created or linked (for "same as row N")
    rb.watchLogs = [];
    for (const p of b.summary.items) {
      const d = dec.get(p.n);
      let action = d?.action ?? p.proposed;
      if (p.duplicateInBatch) action = "skip";
      // Same title as an earlier row of this file: link to what that row created (or create it here if that row was skipped).
      const sameAsId = p.sameAs != null ? rowMedia.get(p.sameAs) ?? null : null;
      if (p.sameAs != null && action === "link" && sameAsId == null) action = "create";
      if (action === "link" && p.mediaId == null && sameAsId == null) throw new RepoError("invalid", `Row ${p.n + 1} (${p.item.title}) has no match to link; choose create or skip.`);
      if (action === "skip") {
        res.skipped++;
        continue;
      }
      // Fresh check of the current record (it may have changed since the preview).
      let mediaId: number;
      let filled: FieldKey[] = [];
      if (action === "create") {
        const f = p.item.fields;
        mediaId = insertMedia(
          {
            type: p.item.kind,
            metadata: { title: p.item.title, year: p.item.year, ...(p.item.ids.mal ? { malId: p.item.ids.mal } : {}), ...(p.item.ids.anilist ? { anilistId: p.item.ids.anilist } : {}) },
            review: { ...(f.rating != null ? { rating: f.rating } : {}), ...(f.status ? { status: f.status } : {}), ...(f.watchedOn ? { watchedOn: f.watchedOn } : {}), ...(f.review ? { body: f.review } : {}) },
          },
          { sourceRef: `${src}:${p.item.externalId}`.slice(0, 300) },
          db,
        );
        if (p.item.fields.creator && p.item.kind === "book") db.prepare(`INSERT INTO media_creator (media_id, name, role, position) VALUES (?, ?, 'author', 0)`).run(mediaId, p.item.fields.creator.slice(0, 200));
        rb.created.push(mediaId);
        const st = db.prepare(`SELECT m.updated_at, m.version, r.updated_at AS r_at FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.id = ?`).get(mediaId) as { updated_at: string; version: number; r_at: string | null };
        rb.createdStamps.push({ mediaId, updatedAt: st.updated_at, version: st.version, reviewAt: st.r_at });
        filled = FILLABLE.filter((k) => f[k] != null && f[k] !== "");
        res.created++;
      } else {
        mediaId = sameAsId ?? p.mediaId!;
        if (!db.prepare(`SELECT 1 FROM media WHERE id = ?`).get(mediaId)) throw new RepoError("conflict", `"${p.mediaTitle}" was removed since the preview; preview again.`);
        const want = (d?.fill ?? []).filter((k) => FILLABLE.includes(k));
        if (want.length) {
          const before = reviewRow(db, mediaId);
          if (!before) db.prepare(`INSERT INTO review (media_id, created_at, updated_at) VALUES (?,?,?)`).run(mediaId, now, now);
          for (const k of want) {
            const v = p.item.fields[k];
            if (v == null || v === "") continue;
            // Only if still empty right now: never overwrite.
            const ch = db.prepare(`UPDATE review SET ${COL[k]} = ?, updated_at = ? WHERE media_id = ? AND (${COL[k]} IS NULL OR ${COL[k]} = '')`).run(v, now, mediaId).changes;
            if (ch) filled.push(k);
          }
          if (filled.length || !before) rb.reviews.push({ mediaId, before, after: reviewRow(db, mediaId) });
          res.filled += filled.length;
        }
        res.linked++;
      }
      for (const [prov, val] of extIdsFor(b.source, p.item)) {
        if (addExt.run(mediaId, prov, val, now).changes) rb.externalIds.push({ mediaId, provider: prov, externalId: val });
      }
      rowMedia.set(p.n, mediaId);
      // Sprint 05: a dated watch from this entry, added once (the entry's source ref is unique; a watch on that day is never duplicated).
      let watchLogId: number | null = null;
      const act = p.activity;
      if (act && !act.exists && (d as { activity?: boolean } | undefined)?.activity !== false) {
        const ref = `${src}:${p.item.externalId}`.slice(0, 300);
        const hasDay = db.prepare(`SELECT watched_on FROM review WHERE media_id = ?`).get(mediaId) as { watched_on: string | null } | undefined;
        if (hasDay?.watched_on !== act.on && !db.prepare(`SELECT 1 FROM watch_log WHERE (media_id = ? AND watched_on = ?) OR source_ref = ?`).get(mediaId, act.on, ref)) {
          watchLogId = Number(db.prepare(`INSERT INTO watch_log (media_id, watched_on, rating, note, source_ref, created_at) VALUES (?,?,?,?,?,?)`).run(mediaId, act.on, act.rating, "", ref, now).lastInsertRowid);
          rb.watchLogs!.push({ id: watchLogId, row: db.prepare(`SELECT * FROM watch_log WHERE id = ?`).get(watchLogId) as Record<string, unknown> });
          recordHistory({ kind: "rewatch_logged", subject: "media", subjectId: mediaId, mediaId, after: { watchedOn: act.on, rating: act.rating }, occurredAt: act.on, source: "import", note: `Imported from ${b.source}` }, db);
        }
      }
      rb.importRecords.push({ source: src, externalId: p.item.externalId, before: (recBefore.get(src, p.item.externalId) as Record<string, unknown> | undefined) ?? null });
      const payload = { incoming: p.item.fields, title: p.item.title, year: p.item.year, conflictsKeptYours: p.conflicts, matchBy: p.matchBy, fp: p.fingerprint ?? entryFingerprint(b.source, p.item), watchLogId };
      upsertRec.run(src, p.item.externalId, mediaId, p.item.contentHash, action, JSON.stringify(payload), now, batchId, JSON.stringify(filled));
    }
    const summary = { ...b.summary, rollback: rb, result: res };
    db.prepare(`UPDATE import_batch SET status = 'applied', applied_at = ?, summary = ?, undo_token = ? WHERE id = ?`).run(now, JSON.stringify(summary), crypto.randomBytes(12).toString("base64url"), batchId);
    audit(db, "import_apply", "import_batch", batchId, { source: b.source, ...res });
    return res;
  })();
}

const sameRow = (a: Record<string, unknown> | null | undefined, b: Record<string, unknown> | null | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Roll an applied batch back to exactly how things were. Refuses (changing nothing) if you've edited those records since. */
export function rollbackImport(batchId: number, db: DB = getDb()) {
  return db.transaction(() => {
    const b = getBatch(batchId, db);
    if (b.status === "rolled_back") return { alreadyRolledBack: true, removed: 0, restored: 0 };
    if (b.status !== "applied" || !b.summary.rollback) throw new RepoError("conflict", "Only an applied batch can be rolled back.");
    const rb = b.summary.rollback;
    const edited: string[] = [];
    for (const s of rb.createdStamps) {
      const cur = db.prepare(`SELECT m.title, m.updated_at, m.version, r.updated_at AS r_at FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.id = ?`).get(s.mediaId) as { title: string; updated_at: string; version: number; r_at: string | null } | undefined;
      // Compare with the exact stamps taken at import time (not "later than": both can share a millisecond or differ by one).
      const reviewEdited = s.reviewAt !== undefined ? cur?.r_at !== s.reviewAt : Boolean(cur?.r_at && cur.r_at > s.updatedAt);
      if (cur && (cur.version !== s.version || cur.updated_at !== s.updatedAt || reviewEdited)) edited.push(cur.title);
    }
    for (const w of rb.watchLogs ?? []) {
      const cur = db.prepare(`SELECT * FROM watch_log WHERE id = ?`).get(w.id) as Record<string, unknown> | undefined;
      if (cur && !sameRow(cur, w.row)) edited.push(`a watch on ${String(w.row.watched_on)}`);
    }
    for (const r of rb.reviews) if (!sameRow(reviewRow(db, r.mediaId), r.after)) edited.push((db.prepare(`SELECT title FROM media WHERE id = ?`).get(r.mediaId) as { title: string } | undefined)?.title ?? `#${r.mediaId}`);
    if (edited.length) throw new RepoError("conflict", `You've changed ${edited.length} of these titles since importing (${edited.slice(0, 3).join(", ")}${edited.length > 3 ? "…" : ""}), so nothing was rolled back. Undo those edits or remove the titles yourself.`);
    let restored = 0;
    for (const r of [...rb.importRecords].reverse()) {
      db.prepare(`DELETE FROM import_record WHERE source = ? AND external_id = ?`).run(r.source, r.externalId);
      if (r.before) {
        const cols = Object.keys(r.before);
        db.prepare(`INSERT INTO import_record (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => r.before![c] as never));
        restored++;
      }
    }
    for (const e of rb.externalIds) db.prepare(`DELETE FROM media_external_id WHERE media_id = ? AND provider = ? AND external_id = ?`).run(e.mediaId, e.provider, e.externalId);
    for (const r of rb.reviews) {
      db.prepare(`DELETE FROM review WHERE media_id = ?`).run(r.mediaId);
      if (r.before) {
        const cols = Object.keys(r.before);
        db.prepare(`INSERT INTO review (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => r.before![c] as never));
      }
      restored++;
    }
    for (const w of rb.watchLogs ?? []) db.prepare(`DELETE FROM watch_log WHERE id = ?`).run(w.id);
    let removed = 0;
    for (const id of rb.created) removed += db.prepare(`DELETE FROM media WHERE id = ?`).run(id).changes;
    const now = nowIso();
    db.prepare(`UPDATE import_batch SET status = 'rolled_back', rolled_back_at = ? WHERE id = ?`).run(now, batchId);
    audit(db, "import_rollback", "import_batch", batchId, { removed, restored });
    return { alreadyRolledBack: false, removed, restored };
  })();
}

/** Discard a preview you don't want (only previews; applied batches are history). */
export function discardPreview(batchId: number, db: DB = getDb()) {
  const ch = db.prepare(`DELETE FROM import_batch WHERE id = ? AND status = 'preview'`).run(batchId).changes;
  if (!ch) throw new RepoError("conflict", "Only an unapplied preview can be discarded.");
  return { discarded: true };
}
