import { captureTitle } from "../../s4/track/capture";
import type { NextUpTarget } from "@/components/s5/ux/NextUp";

/** The one-tap "next episode / next chapter" for a title, or null (read-only). */
export function nextUpTarget(mediaId: number): NextUpTarget | null {
  try {
    const n = captureTitle(mediaId).next;
    if (n?.action === "capture.nextEpisode" && n.args.episodeId) return { kind: "episode", mediaId, episodeId: Number(n.args.episodeId), label: n.label };
    if (n?.action === "capture.nextUnit" && n.args.unitId) return { kind: "unit", mediaId, unitId: Number(n.args.unitId), label: n.label };
  } catch {
    /* no next step */
  }
  return null;
}
export function nextFor(ids: number[]): Record<number, NextUpTarget> {
  const out: Record<number, NextUpTarget> = {};
  for (const id of ids.slice(0, 24)) {
    const t = nextUpTarget(id);
    if (t) out[id] = t;
  }
  return out;
}
