import type { MediaDetail } from "@/lib/domain/types";

/**
 * Sections of a title hub beyond the screen-only ones: playthroughs/read-throughs, sessions,
 * timer, milestones, chapter grid, editions and access, detailed ratings, characters,
 * relations/franchises, queue and plans. Rendered for every kind; each section decides
 * whether it applies (capability registry).
 */
export function EcoSections({ m }: { m: MediaDetail }) {
  void m;
  return null;
}
