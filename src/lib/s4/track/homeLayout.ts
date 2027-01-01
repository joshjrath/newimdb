/**
 * Customisable Home (Sprint 04, track area): which sections show, and in what order.
 * Stored as app_setting `home.layout` = {"order": [...], "hidden": [...]}. Unknown keys are ignored
 * and new sections appear in their default place, so an old layout never hides something new.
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
} as const;
export type HomeSection = keyof typeof HOME_SECTIONS;
export const DEFAULT_ORDER: HomeSection[] = ["capture", "continue", "tonight", "releases", "foryou", "recent", "briefing", "pulse", "goals", "together"];
const KEY = "home.layout";

export interface HomeLayout {
  order: HomeSection[];
  hidden: HomeSection[];
  customised: boolean;
}

const isSection = (x: unknown): x is HomeSection => typeof x === "string" && Object.prototype.hasOwnProperty.call(HOME_SECTIONS, x);

export function getHomeLayout(db: DB = getDb()): HomeLayout {
  const raw = one<{ value: string }>(db, `SELECT value FROM app_setting WHERE key = ?`, KEY)?.value;
  let parsed: { order?: unknown; hidden?: unknown } = {};
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    parsed = {};
  }
  const order = (Array.isArray(parsed.order) ? parsed.order : []).filter(isSection);
  const uniq = [...new Set(order)];
  // New sections go where they'd be by default (after the section that precedes them there).
  for (const s of DEFAULT_ORDER) {
    if (uniq.includes(s)) continue;
    const i = DEFAULT_ORDER.indexOf(s);
    const prev = DEFAULT_ORDER.slice(0, i).reverse().find((p) => uniq.includes(p));
    uniq.splice(prev ? uniq.indexOf(prev) + 1 : 0, 0, s);
  }
  const hidden = [...new Set((Array.isArray(parsed.hidden) ? parsed.hidden : []).filter(isSection))];
  return { order: uniq, hidden, customised: !!raw };
}

/** Saves the complete order (anything not listed follows, in default order). */
export function setHomeLayout(layout: { order: string[]; hidden: string[] }, db: DB = getDb()): HomeLayout {
  if (layout.order.some((s) => !isSection(s)) || layout.hidden.some((s) => !isSection(s))) throw new RepoError("invalid", "Unknown Home section.");
  if (layout.hidden.length >= DEFAULT_ORDER.length) throw new RepoError("invalid", "Keep at least one section on Home.");
  db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(
    KEY, JSON.stringify({ order: [...new Set([...layout.order, ...DEFAULT_ORDER])], hidden: [...new Set(layout.hidden)] }), now(),
  );
  return getHomeLayout(db);
}

export function resetHomeLayout(db: DB = getDb()): HomeLayout {
  db.prepare(`DELETE FROM app_setting WHERE key = ?`).run(KEY);
  return getHomeLayout(db);
}
