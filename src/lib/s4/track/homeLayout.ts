/**
 * Customisable Home (Sprint 04, track area; Sprint 05 ux area): which sections show, and in what order.
 * Stored as app_setting `home.layout` = {"v": 5, "order": [...], "hidden": [...]}. Unknown keys are ignored.
 *
 * The saved-layout rule (Sprint 05): a saved layout is never silently rearranged.
 *  - Sections that existed when you saved (`since` ≤ the layout's version; a layout without "v" is
 *    a Sprint 04 layout) but are missing from it come back in their default place (Sprint 04 rule).
 *  - Sections ADDED after you saved are appended at the END of your order, in default order, so
 *    nothing you arranged moves. Optional ones (`optional: true`, e.g. connected-app suggestions)
 *    render nothing until there's something to show. Reading the layout never writes it.
 *  - With no saved layout (never customised), every section is in its default place and shown.
 */
import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { now, one } from "../../repo/eco/util";

export const HOME_SECTIONS = {
  capture: { label: "Quick capture", column: "main", blurb: "One-tap next episode, chapter or session" },
  continue: { label: "Continue", column: "full", blurb: "Everything in progress" },
  tonight: { label: "Tonight", column: "main", blurb: "Plans, suggestions and your queue" },
  releases: { label: "Releases", column: "main", blurb: "What's coming for what you follow" },
  foryou: { label: "For you", column: "main", blurb: "Recommendations from your ratings" },
  recent: { label: "Recently", column: "main", blurb: "Your latest activity and on this day" },
  briefing: { label: "Briefing", column: "side", blurb: "Your daily briefing" },
  pulse: { label: "Last 14 days", column: "side", blurb: "Activity pulse and Wrapped" },
  goals: { label: "Goals & challenges", column: "side", blurb: "Progress on what you set yourself" },
  together: { label: "Together", column: "side", blurb: "Your shared spaces" },
  // Sprint 05
  memories: { label: "Memories & milestones", column: "side", blurb: "Recent moments, memories, journal entries and milestones", since: 5 },
  connected: { label: "From your other apps", column: "side", blurb: "Suggestions from connected apps you approved (optional)", since: 5, optional: true },
} as const;
export type HomeSection = keyof typeof HOME_SECTIONS;
export const DEFAULT_ORDER: HomeSection[] = ["capture", "continue", "tonight", "releases", "foryou", "recent", "goals", "memories", "briefing", "pulse", "together", "connected"];
/** The layout version this code writes (the Sprint that last added sections). */
export const LAYOUT_VERSION = 5;
const sinceOf = (k: HomeSection): number => ("since" in HOME_SECTIONS[k] ? (HOME_SECTIONS[k] as { since: number }).since : 4);
/** Sprint 04's default order, for placing missing Sprint 04 sections exactly as it did. */
const S4_ORDER: HomeSection[] = ["capture", "continue", "tonight", "releases", "foryou", "recent", "briefing", "pulse", "goals", "together"];
const KEY = "home.layout";

export interface HomeLayout {
  order: HomeSection[];
  hidden: HomeSection[];
  customised: boolean;
}

const isSection = (x: unknown): x is HomeSection => typeof x === "string" && Object.prototype.hasOwnProperty.call(HOME_SECTIONS, x);

export function getHomeLayout(db: DB = getDb()): HomeLayout {
  const raw = one<{ value: string }>(db, `SELECT value FROM app_setting WHERE key = ?`, KEY)?.value;
  let parsed: { order?: unknown; hidden?: unknown; v?: unknown } = {};
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    parsed = {};
  }
  if (!raw) return { order: [...DEFAULT_ORDER], hidden: [], customised: false };
  const version = typeof parsed.v === "number" && Number.isFinite(parsed.v) ? parsed.v : 4;
  const order = (Array.isArray(parsed.order) ? parsed.order : []).filter(isSection);
  const uniq = [...new Set(order)];
  const hidden = [...new Set((Array.isArray(parsed.hidden) ? parsed.hidden : []).filter(isSection))];
  // Sections known when the layout was saved: back in their default place (as Sprint 04 did).
  const base = version >= LAYOUT_VERSION ? DEFAULT_ORDER : S4_ORDER;
  for (const s of base) {
    if (uniq.includes(s) || sinceOf(s) > version) continue;
    const i = base.indexOf(s);
    const prev = base.slice(0, i).reverse().find((p) => uniq.includes(p));
    uniq.splice(prev ? uniq.indexOf(prev) + 1 : 0, 0, s);
  }
  // Sections added after the layout was saved: appended at the end, in default order. (Optional
  // ones, like connected-app suggestions, render nothing at all until there is something to show.)
  for (const s of DEFAULT_ORDER) if (!uniq.includes(s)) uniq.push(s);
  return { order: uniq, hidden, customised: true };
}

/** Saves the complete order (anything not listed follows, in default order). */
export function setHomeLayout(layout: { order: string[]; hidden: string[] }, db: DB = getDb()): HomeLayout {
  if (layout.order.some((s) => !isSection(s)) || layout.hidden.some((s) => !isSection(s))) throw new RepoError("invalid", "Unknown Home section.");
  if (layout.hidden.length >= DEFAULT_ORDER.length) throw new RepoError("invalid", "Keep at least one section on Home.");
  db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(
    KEY, JSON.stringify({ v: LAYOUT_VERSION, order: [...new Set([...layout.order, ...DEFAULT_ORDER])], hidden: [...new Set(layout.hidden)] }), now(),
  );
  return getHomeLayout(db);
}

export function resetHomeLayout(db: DB = getDb()): HomeLayout {
  db.prepare(`DELETE FROM app_setting WHERE key = ?`).run(KEY);
  return getHomeLayout(db);
}
