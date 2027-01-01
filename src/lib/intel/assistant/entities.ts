import type { DB } from "../../db";
import { charactersRevealed, revealMany } from "../../spoiler/guard";
import type { Answer, AnswerStat } from "./types";
import type { Ctx } from "./answers";

/**
 * Answers about the Sprint 04 records (moments, memories, awards, Hall of Fame, wiki notes and
 * saved comparisons). Plain counts and lists straight from the tables: nothing is inferred or
 * invented, and every list goes through the server-side Spoiler Shield first. If a table doesn't
 * exist (older schema) or is empty, the answer says so.
 */
type Part = Omit<Answer, "question" | "intent" | "understood" | "routing" | "stats" | "evidence" | "links" | "followUps" | "offers" | "cards"> &
  Partial<Pick<Answer, "stats" | "evidence" | "links" | "followUps" | "offers" | "cards" | "spoilersHidden">>;

const has = (db: DB, t: string) => Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t));
const n = (db: DB, sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;
const none = (what: string, href: string, label: string): Part => ({ state: "empty", text: `You haven't recorded any ${what} yet.`, links: [{ label, href }] });
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const titleFilter = (c: Ctx) => (c.intent.mediaIds.length ? c.intent.mediaIds : c.ask.mediaId && /\b(this|it|here)\b/i.test(c.question) ? [c.ask.mediaId] : []);

/** Names for polymorphic subjects, spoiler-checked for characters. */
function subjectNames(db: DB, rows: { subject: string; subject_id: number }[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const chars = rows.filter((r) => r.subject === "character").map((r) => r.subject_id);
  const ok = charactersRevealed(chars, {}, db);
  for (const r of rows) {
    const k = `${r.subject}:${r.subject_id}`;
    if (out.has(k)) continue;
    let name: string | null = null;
    if (r.subject === "media") name = (db.prepare(`SELECT title FROM media WHERE id = ?`).get(r.subject_id) as { title: string } | undefined)?.title ?? null;
    else if (r.subject === "character") name = ok.get(r.subject_id) ? ((db.prepare(`SELECT name FROM character WHERE id = ?`).get(r.subject_id) as { name: string } | undefined)?.name ?? null) : null;
    else if (r.subject === "franchise") name = (db.prepare(`SELECT name FROM franchise WHERE id = ?`).get(r.subject_id) as { name: string } | undefined)?.name ?? null;
    else if (r.subject === "moment" && has(db, "moment")) name = (db.prepare(`SELECT title FROM moment WHERE id = ?`).get(r.subject_id) as { title: string } | undefined)?.title ?? null;
    out.set(k, name);
  }
  return out;
}

export function moments(c: Ctx): Part {
  if (!has(c.db, "moment")) return none("moments", "/moments", "Moments");
  const ids = titleFilter(c);
  const where = ids.length ? `WHERE m.media_id IN (SELECT value FROM json_each(?))` : "";
  const args = ids.length ? [JSON.stringify(ids)] : [];
  const total = n(c.db, `SELECT COUNT(*) n FROM moment m ${where}`, ...args);
  if (!total) return none(ids.length ? "moments for that title" : "moments", "/moments", "Moments");
  const rows = c.db
    .prepare(`SELECT m.id, m.title, m.rating, m.favorite, m.spoiler, m.media_id, m.episode_id, m.unit_id, m.part_id, t.title AS work FROM moment m JOIN media t ON t.id = m.media_id ${where} ORDER BY m.favorite DESC, m.rating IS NULL, m.rating DESC, m.created_at DESC LIMIT 40`)
    .all(...args) as { id: number; title: string; rating: number | null; favorite: number; spoiler: string; media_id: number; episode_id: number | null; unit_id: number | null; part_id: number | null; work: string }[];
  // A moment you logged is yours, but one marked as a spoiler stays hidden until its point is reached.
  const ok = revealMany(rows.map((r) => (r.spoiler === "none" ? null : { mediaId: r.media_id, episodeId: r.episode_id, unitId: r.unit_id, partId: r.part_id })), { noSpoilerWithoutPosition: true }, c.db);
  const safe = rows.filter((r, i) => r.spoiler === "none" || ok[i]);
  const hidden = rows.length - safe.length;
  const top = safe.slice(0, 8);
  const stats: AnswerStat[] = [{ label: "Moments", value: String(total), basis: "count" }, { label: "Favourites", value: String(n(c.db, `SELECT COUNT(*) n FROM moment m ${where}${where ? " AND" : " WHERE"} m.favorite = 1`, ...args)), basis: "count" }];
  return {
    state: "ok",
    text: top.length ? `Your top moments: ${top.map((r) => `${r.title} (${r.work}${r.rating != null ? `, ${r.rating}★` : ""})`).join("; ")}.` : "Your moments here are all marked as spoilers beyond where you've got to, so I've kept them hidden.",
    stats,
    spoilersHidden: hidden || undefined,
    links: [{ label: "Moment Library", href: "/moments" }],
    followUps: ["What are my favourite memories?", "Who are my top characters?"],
  };
}

export function memories(c: Ctx): Part {
  if (!has(c.db, "memory")) return none("memories", "/memories", "Memory Vault");
  const ids = titleFilter(c);
  const where = ids.length ? `WHERE m.id IN (SELECT memory_id FROM memory_link WHERE subject = 'media' AND subject_id IN (SELECT value FROM json_each(?)))` : "";
  const args = ids.length ? [JSON.stringify(ids)] : [];
  const total = n(c.db, `SELECT COUNT(*) n FROM memory m ${where}`, ...args);
  if (!total) return none(ids.length ? "memories linked to that title" : "memories", "/memories", "Memory Vault");
  const rows = c.db.prepare(`SELECT title, date_precision, on_day, to_day, favorite FROM memory m ${where} ORDER BY favorite DESC, on_day IS NULL, on_day DESC, created_at DESC LIMIT 8`).all(...args) as { title: string; date_precision: string; on_day: string | null; to_day: string | null; favorite: number }[];
  // Dates are shown exactly as you recorded them (approximate / range / undated stay that way).
  const when = (r: (typeof rows)[number]) =>
    r.date_precision === "none" || !r.on_day ? "undated" : r.date_precision === "range" && r.to_day ? `${r.on_day} – ${r.to_day}` : r.date_precision === "approximate" ? `around ${r.on_day}` : r.date_precision === "year" ? r.on_day.slice(0, 4) : r.date_precision === "month" ? r.on_day.slice(0, 7) : r.on_day;
  return {
    state: "ok",
    text: `${plural(total, "memory", "memories")}${ids.length ? " linked to that title" : ""}. ${rows.map((r) => `${r.title} (${when(r)})`).join("; ")}.`,
    stats: [{ label: "Memories", value: String(total), basis: "count" }],
    links: [{ label: "Memory Vault", href: "/memories" }],
    followUps: ["What are my top moments?"],
  };
}

export function awards(c: Ctx): Part {
  if (!has(c.db, "award_ceremony")) return none("awards", "/awards", "Specular Awards");
  const yr = c.intent.range ? Number(c.intent.range.from.slice(0, 4)) : null;
  const cer = c.db.prepare(`SELECT id, name, year, status FROM award_ceremony ${yr ? "WHERE year = ?" : ""} ORDER BY year DESC, created_at DESC LIMIT 3`).all(...(yr ? [yr] : [])) as { id: number; name: string; year: number | null; status: string }[];
  if (!cer.length) return none(yr ? `awards for ${yr}` : "awards", "/awards", "Specular Awards");
  const lines: string[] = [];
  for (const a of cer) {
    const wins = c.db
      .prepare(`SELECT k.name AS cat, n.subject, n.subject_id FROM award_nominee n JOIN award_category k ON k.id = n.category_id WHERE k.ceremony_id = ? AND n.status = 'winner' ORDER BY k.position, k.id`)
      .all(a.id) as { cat: string; subject: string; subject_id: number }[];
    const names = subjectNames(c.db, wins);
    // Winners are only the ones you chose; nothing is filled in.
    const text = wins.length ? wins.map((w) => `${w.cat}: ${names.get(`${w.subject}:${w.subject_id}`) ?? "(hidden to avoid spoilers)"}`).join("; ") : "no winners chosen yet";
    lines.push(`${a.name}${a.status === "draft" ? " (draft)" : ""}: ${text}`);
  }
  return { state: "ok", text: lines.join(" · "), links: [{ label: "Specular Awards", href: "/awards" }], followUps: ["What's in my Hall of Fame?"] };
}

export function hallOfFame(c: Ctx): Part {
  if (!has(c.db, "hall_of_fame")) return none("Hall of Fame entries", "/hall", "Hall of Fame");
  const rows = c.db.prepare(`SELECT category, subject, subject_id FROM hall_of_fame ORDER BY category, position, id LIMIT 200`).all() as { category: string; subject: string; subject_id: number }[];
  if (!rows.length) return none("Hall of Fame entries", "/hall", "Hall of Fame");
  const names = subjectNames(c.db, rows);
  const byCat = new Map<string, string[]>();
  let hidden = 0;
  for (const r of rows) {
    const nm = names.get(`${r.subject}:${r.subject_id}`);
    if (!nm) {
      hidden++;
      continue;
    }
    byCat.set(r.category, [...(byCat.get(r.category) ?? []), nm]);
  }
  return {
    state: "ok",
    text: [...byCat].map(([k, v]) => `${k}: ${v.slice(0, 5).join(", ")}${v.length > 5 ? ` and ${v.length - 5} more` : ""}`).join(" · ") || "Everything in your Hall of Fame is hidden by the Spoiler Shield right now.",
    stats: [{ label: "Inductees", value: String(rows.length), basis: "count" }],
    spoilersHidden: hidden || undefined,
    links: [{ label: "Hall of Fame", href: "/hall" }],
  };
}

export function wiki(c: Ctx): Part {
  if (!has(c.db, "wiki_note")) return none("wiki notes", "/wiki", "Personal Wiki");
  const total = n(c.db, `SELECT COUNT(*) n FROM wiki_note`);
  if (!total) return none("wiki notes", "/wiki", "Personal Wiki");
  const ids = titleFilter(c);
  const rows = c.db
    .prepare(`SELECT title, kind, verification, reveal_media_id, reveal_episode_id, reveal_unit_id FROM wiki_note ${ids.length ? "WHERE (subject = 'media' AND subject_id IN (SELECT value FROM json_each(?))) OR reveal_media_id IN (SELECT value FROM json_each(?))" : ""} ORDER BY updated_at DESC LIMIT 30`)
    .all(...(ids.length ? [JSON.stringify(ids), JSON.stringify(ids)] : [])) as { title: string; kind: string; verification: string; reveal_media_id: number | null; reveal_episode_id: number | null; reveal_unit_id: number | null }[];
  const ok = revealMany(rows.map((r) => (r.reveal_media_id ? { mediaId: r.reveal_media_id, episodeId: r.reveal_episode_id, unitId: r.reveal_unit_id } : null)), { noSpoilerWithoutPosition: true }, c.db);
  const safe = rows.filter((_, i) => ok[i]);
  const label = (v: string) => (v === "theory" ? "theory" : v === "external" ? "sourced" : "note");
  return {
    state: "ok",
    text: `${plural(total, "wiki note")}. ${safe.length ? `Recent: ${safe.slice(0, 6).map((r) => `${r.title} (${label(r.verification)})`).join("; ")}.` : ""}`.trim(),
    stats: [{ label: "Wiki notes", value: String(total), basis: "count" }],
    spoilersHidden: rows.length - safe.length || undefined,
    links: [{ label: "Personal Wiki", href: "/wiki" }],
  };
}

// ---- saved comparisons (Assistant) -----------------------------------------------------------

const KEY = "assistant.comparisons";
export interface SavedComparison { mediaIds: number[]; label: string; savedAt: string }

export function listComparisons(db: DB): SavedComparison[] {
  const v = (db.prepare(`SELECT value FROM app_setting WHERE key = ?`).get(KEY) as { value: string } | undefined)?.value;
  try {
    const a = v ? (JSON.parse(v) as SavedComparison[]) : [];
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

/** Save a comparison of 2–6 of your titles (no duplicates of the same set; newest first; up to 30). */
export function saveComparison(db: DB, mediaIds: number[]): SavedComparison {
  const ids = [...new Set(mediaIds)];
  if (ids.length < 2 || ids.length > 6) throw Object.assign(new Error("A comparison needs 2 to 6 titles."), { status: 400 });
  const titles = ids.map((i) => (db.prepare(`SELECT title FROM media WHERE id = ?`).get(i) as { title: string } | undefined)?.title);
  if (titles.some((t) => !t)) throw Object.assign(new Error("One of those titles isn't in your library."), { status: 400 });
  const key = [...ids].sort((a, b) => a - b).join(",");
  const item: SavedComparison = { mediaIds: ids, label: titles.join(" vs "), savedAt: new Date().toISOString() };
  const list = [item, ...listComparisons(db).filter((c) => [...c.mediaIds].sort((a, b) => a - b).join(",") !== key)].slice(0, 30);
  db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(KEY, JSON.stringify(list), item.savedAt);
  return item;
}

export function removeComparison(db: DB, mediaIds: number[]) {
  const key = [...mediaIds].sort((a, b) => a - b).join(",");
  const before = listComparisons(db);
  const list = before.filter((c) => [...c.mediaIds].sort((a, b) => a - b).join(",") !== key);
  db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(KEY, JSON.stringify(list), new Date().toISOString());
  return { removed: before.length - list.length, before: before.find((c) => [...c.mediaIds].sort((a, b) => a - b).join(",") === key) ?? null };
}

export function savedComparisons(c: Ctx): Part {
  const list = listComparisons(c.db);
  if (!list.length) return { state: "empty", text: "You haven't saved any comparisons yet. Ask “Decide between A or B”, then save it.", followUps: ["Decide between <title> or <title>"] };
  return {
    state: "ok",
    text: `Your saved comparisons: ${list.slice(0, 8).map((x) => x.label).join("; ")}.`,
    followUps: list.slice(0, 3).map((x) => `Decide between ${x.label.replace(/ vs /g, " or ")}`),
  };
}
