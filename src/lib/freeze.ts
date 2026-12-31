// Data freeze: while the app is being rebuilt, no background automation may delete, merge
// or rewrite personal records. On by default; set DATA_FREEZE=off to restore the old
// automatic behaviour. Your own actions (rating, editing, merging by hand) still work.

/** The automations the freeze holds back, for the startup log and the inventory report. */
export const FROZEN_AUTOMATIONS = [
  "duplicate auto-merge (startup, every 15 min, after imports, after category moves)",
  "anime franchise grouping (folds films/OVAs/extra seasons into a series and deletes the folded entry)",
  "episode clean-up: placeholder seasons and leftover episodes",
  "placeholder-season removal during episode sync",
  "one-off repair of inflated episode lists",
  "background automatic status (completed/watching/on hold/dropped) and air dates set to TBA",
  "automatic category moves (TV/Movie to Anime)",
  "automatic filler marking from animefillerlist.com",
] as const;

export function dataFreezeActive(): boolean {
  return (process.env.DATA_FREEZE ?? "").trim().toLowerCase() !== "off";
}

const g = globalThis as unknown as { __freezeLogged?: boolean };

/** Log once per process that the freeze is on and what it holds back. */
export function announceFreeze() {
  if (!dataFreezeActive() || g.__freezeLogged) return;
  g.__freezeLogged = true;
  console.log(`[freeze] Data freeze is ON (DATA_FREEZE=off to lift). Paused: ${FROZEN_AUTOMATIONS.join("; ")}.`);
}
