import { getDb, type DB } from "../db";
import { progressFor } from "./shield";
import { episodeDetailsRevealed } from "./guard";
import { isSpoilerFor, listCharacters, type Character, type CharacterRole } from "../repo/eco/ratings";
import { milestonesFor, type Milestone } from "../repo/eco/milestones";
import { getSettings } from "../repo/eco/prefs";
import type { SegmentView } from "../domain/types";
import { getMediaDetail } from "../repo/media";

/**
 * Server-side assembly of the spoiler-sensitive parts of a title page. Withheld records are NOT
 * included: the client gets a count, and fetches them only when you explicitly ask
 * (`spoiler.reveal`).
 */
export type HubCharacter = Character & { spoiler: boolean; role: CharacterRole | null; firstAppearance: string | null };
/** A milestone whose title is withheld: only what's needed to tick it or delete it. */
export type HubMilestone = Milestone & { masked?: boolean };

export function titleCharacters(mediaId: number, db: DB = getDb(), opts: { onlyHidden?: boolean } = {}): { shown: HubCharacter[]; hidden: number } {
  const shield = getSettings(db).spoilerShield;
  const progress = progressFor([mediaId], db).get(mediaId);
  const all = listCharacters({ mediaId }, db).map((c) => {
    const a = c.appearances.find((x) => x.mediaId === mediaId);
    return { ...c, spoiler: isSpoilerFor(c, mediaId, progress, shield, db), role: a?.role ?? null, firstAppearance: a?.firstAppearance ?? null };
  });
  if (opts.onlyHidden) return { shown: all.filter((c) => c.spoiler), hidden: 0 };
  return { shown: all.filter((c) => !c.spoiler), hidden: all.filter((c) => c.spoiler).length };
}

const isHiddenMilestone = (m: Milestone, shield: boolean) => shield && m.spoiler && !m.doneAt;

export function titleMilestones(mediaId: number, db: DB = getDb(), opts: { reveal?: boolean } = {}): { items: HubMilestone[]; hidden: number } {
  const shield = getSettings(db).spoilerShield;
  const list = milestonesFor(mediaId, db);
  const hidden = list.filter((m) => isHiddenMilestone(m, shield)).length;
  if (opts.reveal) return { items: list.filter((m) => isHiddenMilestone(m, shield)), hidden: 0 };
  return {
    items: list.map((m) => (isHiddenMilestone(m, shield) ? { ...m, title: "", note: "", masked: true } : m)),
    hidden,
  };
}

/**
 * Episode lists for the browser: plot (overviews) of episodes after your next one are removed on
 * the server while the shield is on. With "blur synopses" on, their titles are removed as well.
 * Specials/OVAs/films outside the main run keep theirs only once watched. Nothing is changed in
 * the database; this only shapes what is sent.
 */
/**
 * Episode titles and overviews beyond your contiguous frontier are removed before they reach the
 * browser (shield on). Watched episodes always keep theirs; off-main episodes (specials, OVAs)
 * keep theirs only once watched. The grid shows "Episode N" instead, and `spoiler.revealEpisodes`
 * returns them on request (nothing is written). Nothing in the database changes.
 */
export function redactSegmentsCounted(mediaId: number, segments: SegmentView[], db: DB = getDb(), opts: { shield?: boolean } = {}): { segments: SegmentView[]; hidden: number } {
  const shield = opts.shield ?? getSettings(db).spoilerShield;
  if (!shield) return { segments, hidden: 0 };
  // The single rule (guard.ts): position within the frontier, or that exact episode watched.
  const flat = segments.flatMap((g) => g.episodes);
  const ok = episodeDetailsRevealed(mediaId, flat.map((e) => ({ id: e.id, state: e.state })), { shield: true }, db);
  const shown = new Map(flat.map((e, i) => [e.id, ok[i]]));
  let hidden = 0;
  const out = segments.map((g) => ({
    ...g,
    episodes: g.episodes.map((e) => {
      if (shown.get(e.id)) return e;
      if (e.title || e.overview) hidden++;
      return { ...e, overview: null, title: null };
    }),
  }));
  return { segments: out, hidden };
}

/** One episode for the browser (single-episode PATCH): same rule, title and overview omitted when withheld. */
export function redactEpisode<E extends { id: number; state: string; title: string | null; overview?: string | null }>(mediaId: number, e: E, db: DB = getDb(), opts: { shield?: boolean } = {}): { episode: E; withheld: boolean } {
  const ok = episodeDetailsRevealed(mediaId, [{ id: e.id, state: e.state }], opts, db)[0];
  if (ok) return { episode: e, withheld: false };
  return { episode: { ...e, title: null, overview: null }, withheld: Boolean(e.title || e.overview) };
}

/**
 * The explicit reveal parameter, `?spoilers=1` (the same one /characters and /lore use): the owner
 * asked to see withheld data. Nothing else (a header, a body flag) reveals.
 */
export function revealRequested(req: Request): boolean {
  try {
    return new URL(req.url).searchParams.get("spoilers") === "1";
  } catch {
    return false;
  }
}

/** Segments for an API response: redacted (with a count) unless the request explicitly asked to reveal. */
export function segmentsForResponse(mediaId: number, segments: SegmentView[], req: Request, db: DB = getDb()): { segments: SegmentView[]; hidden: number } {
  return revealRequested(req) ? { segments, hidden: 0 } : redactSegmentsCounted(mediaId, segments, db);
}

export function redactSegments(mediaId: number, segments: SegmentView[], db: DB = getDb()): SegmentView[] {
  return redactSegmentsCounted(mediaId, segments, db).segments;
}

/** The titles/overviews redactSegments removed, for an explicit reveal. */
export function revealEpisodes(mediaId: number, db: DB = getDb()): { id: number; title: string | null; overview: string | null }[] {
  const d = getMediaDetail(mediaId, db, { overview: true });
  if (!d) return [];
  const red = redactSegments(mediaId, d.segments, db);
  const redById = new Map(red.flatMap((g) => g.episodes.map((e) => [e.id, e] as const)));
  return d.segments.flatMap((g) => g.episodes.filter((e) => (e.title || e.overview) && !redById.get(e.id)?.title && !redById.get(e.id)?.overview).map((e) => ({ id: e.id, title: e.title, overview: e.overview ?? null })));
}
