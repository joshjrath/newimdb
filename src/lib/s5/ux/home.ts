import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { visibleMask, type SpoilerLevel } from "../../s4/memory/visibility";
import { leisureHint } from "../bridge/leisure";

/**
 * Home: "Memories & milestones" (Sprint 05). Your own recent moments, memories, journal entries and
 * milestones, newest first. Moments follow the Spoiler Shield (a hidden one is counted, never
 * named). Journal entries are private and only ever shown to you; deleted ones never appear.
 */
export interface HomeMemoryItem {
  kind: "moment" | "memory" | "journal" | "milestone";
  title: string;
  line: string;
  href: string;
  at: string;
  posterUrl: string | null;
}
const has = (db: DB, t: string) => Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t));
const MILESTONE_KIND: Record<string, string> = { completed: "Finished", franchise_milestone: "Franchise milestone", award_finalized: "Awards decided", challenge_completed: "Challenge completed", favourite_added: "New favourite" };

export function homeMemories(db: DB = getDb(), limit = 6): { items: HomeMemoryItem[]; hiddenMoments: number; onThisDay: { title: string; href: string; yearsAgo: number }[] } {
  const out: HomeMemoryItem[] = [];
  let hiddenMoments = 0;
  try {
    const moments = db
      .prepare(`SELECT mo.id, mo.title, mo.kind, mo.media_id, mo.episode_id, mo.unit_id, mo.spoiler, mo.created_at, m.title AS mtitle, m.poster_url FROM moment mo JOIN media m ON m.id = mo.media_id ORDER BY mo.created_at DESC LIMIT 12`)
      .all() as { id: number; title: string; kind: string; media_id: number; episode_id: number | null; unit_id: number | null; spoiler: SpoilerLevel; created_at: string; mtitle: string; poster_url: string | null }[];
    const ok = visibleMask(moments.map((m) => ({ mediaId: m.media_id, episodeId: m.episode_id, unitId: m.unit_id, spoiler: m.spoiler })), db);
    moments.forEach((m, i) => {
      if (!ok[i]) return void hiddenMoments++;
      out.push({ kind: "moment", title: m.title, line: `Moment · ${m.mtitle}`, href: `/moments?m=${m.id}`, at: m.created_at, posterUrl: m.poster_url });
    });
  } catch {
    /* moments not available */
  }
  try {
    for (const r of db.prepare(`SELECT id, title, kind, on_day, created_at FROM memory ORDER BY created_at DESC LIMIT 6`).all() as { id: number; title: string; kind: string; on_day: string | null; created_at: string }[])
      out.push({ kind: "memory", title: r.title, line: `Memory${r.on_day ? ` · ${r.on_day.slice(0, 10)}` : ""}`, href: `/memories?m=${r.id}`, at: r.created_at, posterUrl: null });
  } catch {
    /* memories not available */
  }
  if (has(db, "journal_entry"))
    for (const r of db.prepare(`SELECT id, title, body, entry_date, created_at FROM journal_entry WHERE deleted_at IS NULL ORDER BY COALESCE(entry_date, substr(created_at, 1, 10)) DESC, id DESC LIMIT 4`).all() as { id: number; title: string; body: string; entry_date: string | null; created_at: string }[])
      out.push({ kind: "journal", title: r.title.trim() || (r.body.trim().slice(0, 60) + (r.body.trim().length > 60 ? "…" : "")) || "Untitled entry", line: `Journal${r.entry_date ? ` · ${r.entry_date}` : ""}`, href: `/journal/${r.id}`, at: r.entry_date ?? r.created_at, posterUrl: null });
  if (has(db, "history_event"))
    for (const r of db
      .prepare(`SELECT h.id, h.kind, h.occurred_at, h.media_id, m.title, m.type, m.poster_url FROM history_event h LEFT JOIN media m ON m.id = h.media_id WHERE h.kind IN ('completed','franchise_milestone','award_finalized','challenge_completed') AND h.source IN ('recorded','import','sync') ORDER BY h.occurred_at DESC LIMIT 4`)
      .all() as { id: number; kind: string; occurred_at: string; media_id: number | null; title: string | null; type: MediaType | null; poster_url: string | null }[])
      out.push({ kind: "milestone", title: r.title ?? MILESTONE_KIND[r.kind] ?? "Milestone", line: `${MILESTONE_KIND[r.kind] ?? "Milestone"} · ${r.occurred_at.slice(0, 10)}`, href: r.media_id && r.title && r.type ? mediaHref({ id: r.media_id, type: r.type, title: r.title }) : `/history`, at: r.occurred_at, posterUrl: r.poster_url });
  out.sort((a, b) => b.at.localeCompare(a.at));
  // On this day: memories dated to today's month-day in an earlier year (day precision only).
  const md = new Date().toISOString().slice(5, 10);
  const year = Number(new Date().toISOString().slice(0, 4));
  let onThisDay: { title: string; href: string; yearsAgo: number }[] = [];
  try {
    onThisDay = (db.prepare(`SELECT id, title, on_day FROM memory WHERE date_precision = 'day' AND substr(on_day, 6, 5) = ? AND CAST(substr(on_day, 1, 4) AS INTEGER) < ? ORDER BY on_day DESC LIMIT 3`).all(md, year) as { id: number; title: string; on_day: string }[]).map((r) => ({ title: r.title, href: `/memories?m=${r.id}`, yearsAgo: year - Number(r.on_day.slice(0, 4)) }));
  } catch {
    onThisDay = [];
  }
  return { items: out.slice(0, limit), hiddenMoments, onThisDay };
}

/**
 * INTEGRATION POINT (Bridge area): suggestions from connected apps for Home's optional
 * "From your other apps" section. Returns nothing until the Bridge area registers a provider
 * (it decides what is authorised). Never writes anything.
 */
export interface ConnectedSuggestion { key: string; title: string; line: string; href: string | null; origin: string }
/**
 * Default provider: an authorised, non-stale Ash HQ leisure window becomes one optional idea.
 * Specular HQ work items never appear on Home (work and leisure stay apart). Mock data is labelled.
 */
function leisureSuggestions(db: DB): ConnectedSuggestion[] {
  const h = leisureHint(new Date(), db);
  if (!h) return [];
  const label = h.window.provenance === "mock" ? "Ash HQ (mock data)" : "Ash HQ";
  const when = `${h.window.start}–${h.window.end} ${h.window.tz}`;
  return [{ key: `leisure:${h.window.id}`, title: h.suggestion ? `${h.suggestion.what}: ${h.suggestion.title}` : "Free time shared from Ash HQ", line: `${when} · ${h.note} · just an idea, nothing is scheduled`, href: h.suggestion?.href ?? "/queue", origin: label }];
}
let connectedProvider: ((db: DB) => ConnectedSuggestion[]) | null = leisureSuggestions;
export function registerConnectedSuggestions(fn: ((db: DB) => ConnectedSuggestion[]) | null) {
  connectedProvider = fn;
}
export function connectedSuggestions(db: DB = getDb()): ConnectedSuggestion[] {
  if (!connectedProvider) return [];
  try {
    return connectedProvider(db).slice(0, 5);
  } catch {
    return [];
  }
}
