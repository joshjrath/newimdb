import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { mediaHref } from "../../domain/links";
import { baseTitle } from "../../domain/animeSeasons";
import type { MediaType } from "../../domain/types";
import { findDuplicates } from "../../repo/duplicates";
import { addRelation } from "../../repo/eco/franchises";

/**
 * Metadata Review centre. READ-ONLY checks that suggest fixes; nothing here changes a record unless
 * you approve a specific suggestion, and the only change it can make itself is ADDITIVE (linking two
 * titles as "related", which you can remove again). Merges, deletions and replacements are never
 * made here — those suggestions link to the existing, previewed tools (duplicates → Data health).
 * Dismissed suggestions are remembered (review_dismissal) and don't come back.
 */
export const REVIEW_CATEGORIES = ["artwork", "metadata", "duplicates", "episode-order", "relationships", "ids", "dates", "mappings", "characters"] as const;
export type ReviewCategory = (typeof REVIEW_CATEGORIES)[number];
export const CATEGORY_LABEL: Record<ReviewCategory, string> = {
  artwork: "Missing artwork", metadata: "Incomplete metadata", duplicates: "Potential duplicates", "episode-order": "Episode order", relationships: "Missing relationships",
  ids: "Inconsistent ids", dates: "Uncertain dates", mappings: "Missing adaptation mappings", characters: "Character appearances",
};

export interface ReviewItem {
  key: string;
  category: ReviewCategory;
  title: string;
  /** Which check found it and from which records. */
  source: string;
  suggestion: string;
  /** The records that would be affected (shown before anything is approved). */
  preview: { label: string; detail?: string; href?: string | null }[];
  /** Present only when the suggestion can be applied here (additive). */
  apply?: { label: string; effect: string };
  /** Where to fix it by hand otherwise. */
  href?: string | null;
  /**
   * Sprint 05: where the data behind this finding comes from, always shown — provider data, your
   * own correction (protected from refreshes), derived by a check, fixture/mock data, or unavailable.
   */
  provenance?: "provider" | "user" | "derived" | "fixture" | "mock" | "unavailable";
  /** Sprint 05: fields on this title you corrected yourself; a provider refresh never overwrites them. */
  protectedFields?: string[];
}
const CATEGORY_PROVENANCE: Record<ReviewCategory, NonNullable<ReviewItem["provenance"]>> = {
  artwork: "unavailable", metadata: "unavailable", duplicates: "derived", "episode-order": "provider", relationships: "derived", ids: "provider", dates: "provider", mappings: "derived", characters: "unavailable",
};

type M = { id: number; title: string; type: MediaType; year: number | null };
const href = (m: M) => mediaHref(m);

function detectAll(db: DB): ReviewItem[] {
  const out: ReviewItem[] = [];

  // Artwork and basic metadata.
  for (const m of db.prepare(`SELECT id, title, type, year FROM media WHERE poster_url IS NULL OR poster_url = '' ORDER BY title LIMIT 300`).all() as M[])
    out.push({ key: `artwork:${m.id}`, category: "artwork", title: m.title, source: "Title record has no poster", suggestion: "Add artwork by uploading your own image or refreshing metadata from the title's editor.", preview: [{ label: m.title, detail: m.type, href: href(m) }], href: `/studio/${m.id}` });
  for (const m of db.prepare(`SELECT id, title, type, year, (overview IS NULL OR overview = '') AS no_over, (type = 'movie' AND runtime_min IS NULL) AS no_rt FROM media WHERE year IS NULL OR overview IS NULL OR overview = '' OR (type = 'movie' AND runtime_min IS NULL) ORDER BY title LIMIT 300`).all() as (M & { no_over: number; no_rt: number })[]) {
    const missing = [m.year == null && "year", m.no_over && "overview", m.no_rt && "runtime"].filter(Boolean) as string[];
    out.push({ key: `metadata:${m.id}:${missing.join(",")}`, category: "metadata", title: m.title, source: `Title record is missing: ${missing.join(", ")}`, suggestion: `Fill in the ${missing.join(", ")} in the editor (your own values are never replaced by a provider).`, preview: [{ label: m.title, detail: missing.join(", "), href: href(m) }], href: `/studio/${m.id}` });
  }

  // Duplicates: reuses the existing detector, read-only. Merging stays in Data health (previewed, undoable).
  for (const g of findDuplicates(db)) {
    const ids = [g.keep.id, ...g.remove.map((r) => r.id)].sort((a, b) => a - b);
    out.push({
      key: `duplicates:${ids.join("-")}`, category: "duplicates", title: g.keep.title,
      source: g.certain ? "Same IMDb/TMDB id or Letterboxd link" : "Same title and year (suggestion only)",
      suggestion: "Review in Data health, where a merge is previewed first and keeps every record. Nothing is merged here.",
      preview: [g.keep, ...g.remove].map((r) => ({ label: r.title, detail: `${r.year ?? "year unknown"} · ${r.source}${r.rating != null ? ` · ★${r.rating}` : ""}` })),
      href: "/studio/health",
    });
  }

  // Episode order: gaps or repeated numbers within a season/cour.
  const segs = db.prepare(`SELECT s.id, s.media_id, COALESCE(s.label, 'Season ' || s.season_number) AS label, COUNT(e.id) AS n, MIN(e.number) AS lo, MAX(e.number) AS hi, COUNT(DISTINCT e.number) AS d FROM segment s JOIN episode e ON e.segment_id = s.id GROUP BY s.id HAVING d <> n OR (hi - lo + 1) <> d LIMIT 200`).all() as { id: number; media_id: number; label: string; n: number; lo: number; hi: number; d: number }[];
  for (const s of segs) {
    const m = db.prepare(`SELECT id, title, type, year FROM media WHERE id = ?`).get(s.media_id) as M;
    const nums = db.prepare(`SELECT number FROM episode WHERE segment_id = ? ORDER BY number`).pluck().all(s.id) as number[];
    const have = new Set(nums);
    const gaps: number[] = [];
    for (let i = s.lo; i <= s.hi && gaps.length < 20; i++) if (!have.has(i)) gaps.push(i);
    const dups = [...new Set(nums.filter((n, i) => nums.indexOf(n) !== i))];
    out.push({
      key: `episode-order:${s.id}:${s.n}:${s.hi}`, category: "episode-order", title: `${m.title} · ${s.label}`, source: "Episode numbers in this season",
      suggestion: "Check the episode list against the source; re-sync or fix numbers by hand. Episode records (and your ratings on them) are never removed from here.",
      preview: [...(gaps.length ? [{ label: "Missing numbers", detail: gaps.join(", ") }] : []), ...(dups.length ? [{ label: "Repeated numbers", detail: dups.join(", ") }] : [])],
      href: `${href(m)}?segment=${s.id}`,
    });
  }

  // Missing relationships: same series name, no relation and no shared franchise.
  const groups = new Map<string, M[]>();
  for (const m of db.prepare(`SELECT id, title, type, year FROM media WHERE type IN ('anime','tv','manga','comic','book','game') ORDER BY year, id`).all() as M[]) {
    const b = baseTitle(m.title).trim();
    if (b.length >= 3) groups.set(b, [...(groups.get(b) ?? []), m]);
  }
  const related = db.prepare(`SELECT 1 FROM media_relation WHERE (from_media_id = ? AND to_media_id = ?) OR (from_media_id = ? AND to_media_id = ?)`);
  const sameFr = db.prepare(`SELECT 1 FROM franchise_member a JOIN franchise_member b ON a.franchise_id = b.franchise_id WHERE a.media_id = ? AND b.media_id = ?`);
  for (const [, list] of groups) {
    if (list.length < 2 || list.length > 12) continue;
    for (let i = 1; i < list.length; i++) {
      const a = list[0], b = list[i];
      if (related.get(a.id, b.id, b.id, a.id) || sameFr.get(a.id, b.id)) continue;
      out.push({
        key: `relationships:${a.id}-${b.id}`, category: "relationships", title: `${a.title} ↔ ${b.title}`, source: "Titles share a series name but aren't linked",
        suggestion: "Link them as related (you can change the relation type or remove it on the title page).",
        preview: [{ label: a.title, detail: `${a.type} · ${a.year ?? "year unknown"}`, href: href(a) }, { label: b.title, detail: `${b.type} · ${b.year ?? "year unknown"}`, href: href(b) }],
        apply: { label: "Link as related", effect: `Adds one "related" link from ${a.title} to ${b.title}. Nothing else changes.` },
      });
    }
  }

  // Inconsistent ids: the same external id on two titles, or a title's column disagreeing with its id list.
  for (const r of db.prepare(`SELECT provider, external_id, group_concat(media_id) AS ids FROM media_external_id GROUP BY provider, external_id HAVING COUNT(*) > 1 LIMIT 100`).all() as { provider: string; external_id: string; ids: string }[]) {
    const ms = r.ids.split(",").map((x) => db.prepare(`SELECT id, title, type, year FROM media WHERE id = ?`).get(Number(x)) as M).filter(Boolean);
    out.push({ key: `ids:shared:${r.provider}:${r.external_id}`, category: "ids", title: `${r.provider} ${r.external_id} on ${ms.length} titles`, source: "External id list", suggestion: "One id should identify one title. If they are the same title, review it as a duplicate; otherwise correct the id on the wrong one.", preview: ms.map((m) => ({ label: m.title, detail: m.type, href: href(m) })), href: "/studio/health" });
  }
  for (const col of ["anilist_id", "mal_id", "tmdb_id", "imdb_id"] as const) {
    const provider = col.replace("_id", "");
    const rows = db.prepare(`SELECT m.id, m.title, m.type, m.year, m.${col} AS v, x.external_id AS x FROM media m JOIN media_external_id x ON x.media_id = m.id AND x.provider = ? WHERE m.${col} IS NOT NULL AND CAST(m.${col} AS TEXT) <> x.external_id LIMIT 100`).all(provider) as (M & { v: string | number; x: string })[];
    for (const m of rows)
      out.push({ key: `ids:${col}:${m.id}`, category: "ids", title: m.title, source: `${provider} id on the title (${m.v}) vs its id list (${m.x})`, suggestion: "Check which id is right and correct it in the editor.", preview: [{ label: m.title, detail: `${m.v} ≠ ${m.x}`, href: href(m) }], href: `/studio/${m.id}` });
  }

  // Uncertain dates.
  for (const r of db.prepare(`SELECT r.id, r.title, r.date, r.precision, r.kind, m.id AS mid, m.title AS mt, m.type, m.year FROM release_event r JOIN media m ON m.id = r.media_id WHERE r.precision <> 'day' AND (r.status IS NULL OR r.status NOT IN ('released','cancelled')) ORDER BY r.date LIMIT 150`).all() as { id: number; title: string | null; date: string | null; precision: string; kind: string; mid: number; mt: string; type: MediaType; year: number | null }[])
    out.push({ key: `dates:release:${r.id}:${r.date}:${r.precision}`, category: "dates", title: r.title ?? r.mt, source: `Release date known only to the ${r.precision}`, suggestion: "Shown as an estimate everywhere. Confirm it on the calendar once an official date is announced.", preview: [{ label: r.mt, detail: `${r.kind} · ${r.date ?? "no date"} (${r.precision})`, href: href({ id: r.mid, title: r.mt, type: r.type, year: r.year }) }], href: "/calendar" });
  for (const r of db.prepare(`SELECT m.id, m.title, m.type, m.year, COUNT(*) AS n FROM reading_unit u JOIN media m ON m.id = u.media_id WHERE u.order_certain = 0 GROUP BY m.id LIMIT 100`).all() as (M & { n: number })[])
    out.push({ key: `dates:order:${r.id}:${r.n}`, category: "dates", title: r.title, source: `${r.n} chapters/issues with uncertain reading order`, suggestion: "Confirm the order on the title page; until then spoilers stay conservative for these.", preview: [{ label: r.title, detail: `${r.n} uncertain`, href: href(r) }], href: href(r) });

  // Missing adaptation mappings: an adaptation relation with no mapping recorded.
  for (const r of db.prepare(`SELECT a.id AS aid, a.title AS at, a.type AS aty, a.year AS ay, s.id AS sid, s.title AS st, s.type AS sty, s.year AS sy FROM media_relation x JOIN media a ON a.id = CASE WHEN x.relation = 'adaptation' THEN x.from_media_id ELSE x.to_media_id END JOIN media s ON s.id = CASE WHEN x.relation = 'adaptation' THEN x.to_media_id ELSE x.from_media_id END WHERE x.relation IN ('adaptation','source') AND x.hidden = 0 AND NOT EXISTS (SELECT 1 FROM adaptation_map m WHERE (m.media_id = a.id AND m.source_media_id = s.id) OR (m.media_id = s.id AND m.source_media_id = a.id)) LIMIT 100`).all() as { aid: number; at: string; aty: MediaType; ay: number | null; sid: number; st: string; sty: MediaType; sy: number | null }[]) {
    const lo = Math.min(r.aid, r.sid), hi = Math.max(r.aid, r.sid);
    out.push({ key: `mappings:${lo}-${hi}`, category: "mappings", title: `${r.at} ↔ ${r.st}`, source: "Adaptation relation without an episode ↔ chapter mapping", suggestion: "Add a mapping only from a source you trust, and mark it exact, approximate or your own. Mappings are never invented.", preview: [{ label: r.at, detail: r.aty, href: href({ id: r.aid, title: r.at, type: r.aty, year: r.ay }) }, { label: r.st, detail: r.sty, href: href({ id: r.sid, title: r.st, type: r.sty, year: r.sy }) }], href: href({ id: r.aid, title: r.at, type: r.aty, year: r.ay }) });
  }

  // Characters without a first appearance (spoilers stay hidden for them until you finish the title).
  for (const r of db.prepare(`SELECT m.id, m.title, m.type, m.year, COUNT(*) AS n, group_concat(c.name, ', ') AS names FROM character_role cr JOIN character c ON c.id = cr.character_id JOIN media m ON m.id = cr.media_id WHERE cr.first_sort IS NULL AND cr.first_episode_id IS NULL AND cr.first_unit_id IS NULL AND (cr.first_appearance IS NULL OR cr.first_appearance = '') GROUP BY m.id LIMIT 150`).all() as (M & { n: number; names: string })[])
    out.push({ key: `characters:${r.id}:${r.n}`, category: "characters", title: r.title, source: `${r.n} characters with no first appearance`, suggestion: "Add where each first appears so they can be shown once you reach that point (until then they stay hidden on unfinished titles).", preview: [{ label: r.title, detail: r.n > 6 ? `${r.n} characters` : r.names, href: href(r) }], href: href(r) });

  return out;
}

export function reviewQueue(opts: { category?: ReviewCategory; limit?: number; offset?: number } = {}, db: DB = getDb()) {
  const dismissed = new Set(db.prepare(`SELECT key FROM review_dismissal`).pluck().all() as string[]);
  const locked = new Map<number, string[]>();
  for (const r of db.prepare(`SELECT id, locked_fields FROM media WHERE locked_fields NOT IN ('', '[]')`).all() as { id: number; locked_fields: string }[])
    try { locked.set(r.id, JSON.parse(r.locked_fields)); } catch { /* */ }
  const all = detectAll(db).filter((i) => !dismissed.has(i.key)).map((i) => {
    const m = /^\/studio\/(\d+)$/.exec(i.href ?? "");
    const prot = m ? locked.get(Number(m[1])) : undefined;
    const fixture = i.category === "duplicates" && /Same IMDb\/TMDB id/.test(i.source) ? "provider" : undefined;
    return { ...i, provenance: i.provenance ?? fixture ?? CATEGORY_PROVENANCE[i.category], ...(prot?.length ? { protectedFields: prot } : {}) };
  });
  const counts = Object.fromEntries(REVIEW_CATEGORIES.map((c) => [c, all.filter((i) => i.category === c).length])) as Record<ReviewCategory, number>;
  const items = opts.category ? all.filter((i) => i.category === opts.category) : all;
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  return { items: items.slice(offset, offset + limit), total: items.length, counts, dismissed: dismissed.size };
}

export function dismissReview(key: string, db: DB = getDb()) {
  db.prepare(`INSERT OR IGNORE INTO review_dismissal (key, dismissed_at) VALUES (?, ?)`).run(key, nowIso());
  return { dismissed: true };
}
export function undismissReview(key: string, db: DB = getDb()) {
  db.prepare(`DELETE FROM review_dismissal WHERE key = ?`).run(key);
  return { restored: true };
}
export function clearDismissals(db: DB = getDb()) {
  return { cleared: db.prepare(`DELETE FROM review_dismissal`).run().changes };
}

/**
 * Apply ONE approved suggestion. Requires `approve: true`; re-detects the item first (it must still
 * apply), and only additive suggestions can be applied here. Returns what changed and how to undo it.
 */
export function applyReview(key: string, approve: boolean, db: DB = getDb()) {
  if (!approve) throw new RepoError("needs_confirmation", "Approve the suggestion to apply it.");
  const item = detectAll(db).find((i) => i.key === key);
  if (!item) throw new RepoError("conflict", "That suggestion no longer applies (something changed since it was shown).");
  if (!item.apply) throw new RepoError("invalid", "This suggestion can't be applied here; use the linked screen.");
  if (item.category === "relationships") {
    const [a, b] = key.split(":")[1].split("-").map(Number);
    const rel = addRelation(a, b, "related", { note: "Linked from Metadata Review" }, db).find((r) => r.other.id === b && r.relation === "related");
    return { applied: key, change: item.apply.effect, undo: rel ? { action: "relation.remove", args: { id: rel.id } } : null };
  }
  throw new RepoError("invalid", "This suggestion can't be applied here.");
}
