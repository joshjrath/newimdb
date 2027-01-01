import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { deleteUndoable } from "../../repo/eco/exactDelete";
import { all, halfStar, mediaRef, newUid, now, one } from "../../repo/eco/util";
import type { Provenance } from "../contracts";
import { episodeRevealed, revealCtx, type RevealCtx } from "./reveal";

/**
 * Production metadata for a title: studios and staff, voice actors per character, opening /
 * ending themes (names and your opinion only — no audio), and your dub/sub and language
 * preference. Every row carries its provenance; your entries are never replaced by a provider.
 */
export type CreditRole = "studio" | "director" | "writer" | "creator" | "voice" | "composer" | "artist" | "author" | "translator" | "narrator" | "producer" | "other";
export const CREDIT_ROLES: CreditRole[] = ["studio", "director", "writer", "creator", "voice", "composer", "artist", "author", "translator", "narrator", "producer", "other"];
export const CREDIT_LABEL: Record<CreditRole, string> = { studio: "Studio", director: "Director", writer: "Writer", creator: "Original creator", voice: "Voice", composer: "Music", artist: "Artist", author: "Author", translator: "Translator", narrator: "Narrator", producer: "Producer", other: "Other" };

export interface CreditView { id: number; person: string; role: CreditRole; language: string | null; source: Provenance; favorite: boolean; character: { id: number; name: string } | null }
export interface CreditsView { credits: CreditView[]; hiddenVoices: number }

/** Is a character revealed for this title? (position of first appearance within your progress, or you've finished it). */
function characterShown(db: DB, ctx: RevealCtx, mediaId: number, characterId: number): boolean {
  if (!ctx.shield) return true;
  const r = one<{ first_episode_id: number | null; first_sort: number | null }>(db, `SELECT first_episode_id, first_sort FROM character_role WHERE character_id = ? AND media_id = ?`, characterId, mediaId);
  if (!r) return false; // a voice credit for a character not linked to this title: no position known
  if (r.first_episode_id) {
    const st = one<{ state: string }>(db, `SELECT state FROM episode_assessment WHERE episode_id = ?`, r.first_episode_id)?.state;
    return episodeRevealed(ctx, r.first_episode_id, st === "watched");
  }
  const f = ctx.progress?.frontier ?? null;
  return r.first_sort != null && f != null && r.first_sort <= f;
}

export function creditsFor(mediaId: number, db: DB = getDb(), ctx: RevealCtx = revealCtx(mediaId, db)): CreditsView {
  const rows = all<Record<string, unknown>>(db, `SELECT c.*, ch.name AS ch_name FROM credit c LEFT JOIN character ch ON ch.id = c.character_id WHERE c.media_id = ? ORDER BY CASE c.role WHEN 'studio' THEN 0 WHEN 'creator' THEN 1 WHEN 'director' THEN 2 WHEN 'writer' THEN 3 WHEN 'composer' THEN 4 WHEN 'voice' THEN 9 ELSE 5 END, c.position, c.id`, mediaId);
  let hiddenVoices = 0;
  const credits: CreditView[] = [];
  for (const r of rows) {
    if (r.character_id && !characterShown(db, ctx, mediaId, Number(r.character_id))) {
      hiddenVoices++; // omitted entirely: the actor's name could identify the character
      continue;
    }
    credits.push({ id: Number(r.id), person: String(r.person), role: r.role as CreditRole, language: (r.language as string) ?? null, source: r.source as Provenance, favorite: Boolean(r.favorite), character: r.character_id ? { id: Number(r.character_id), name: String(r.ch_name) } : null });
  }
  return { credits, hiddenVoices };
}

export function addCredit(input: { mediaId: number; person: string; role: CreditRole; characterId?: number | null; language?: string | null; source?: Provenance }, db: DB = getDb()) {
  mediaRef(db, input.mediaId);
  const person = input.person.replace(/\s+/g, " ").trim().slice(0, 160);
  if (!person) throw new RepoError("invalid", "Who? Give a name.");
  if (input.characterId && !one(db, `SELECT 1 FROM character WHERE id = ?`, input.characterId)) throw new RepoError("invalid", "That character doesn't exist.");
  if (input.characterId && input.role !== "voice") throw new RepoError("invalid", "Only voice credits link to a character.");
  const dup = one<{ id: number }>(db, `SELECT id FROM credit WHERE media_id = ? AND lower(person) = lower(?) AND role = ? AND character_id IS ? AND language IS ?`, input.mediaId, person, input.role, input.characterId ?? null, input.language ?? null);
  if (dup) return { id: dup.id, duplicate: true };
  const pos = Number(one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) + 1 n FROM credit WHERE media_id = ? AND role = ?`, input.mediaId, input.role)!.n);
  const { id } = db.prepare(`INSERT INTO credit (media_id, character_id, person, role, language, source, position) VALUES (?,?,?,?,?,?,?) RETURNING id`).get(input.mediaId, input.characterId ?? null, person, input.role, input.language ?? null, input.source ?? "user", pos) as { id: number };
  return { id, duplicate: false };
}
export const removeCredit = (id: number, db: DB = getDb()) => deleteUndoable(db, "credit", { id }, "credit");
export function favoriteCredit(id: number, favorite: boolean, db: DB = getDb()) {
  if (!db.prepare(`UPDATE credit SET favorite = ? WHERE id = ?`).run(favorite ? 1 : 0, id).changes) throw new RepoError("not_found", "That credit no longer exists.");
}

export interface ThemeView { id: number; uid: string; kind: "opening" | "ending" | "insert" | "theme"; number: number | null; title: string; artist: string | null; episodes: string | null; segment: string | null; rating: number | null; favorite: boolean; note: string; source: Provenance }
export function themesFor(mediaId: number, db: DB = getDb()): ThemeView[] {
  return all<Record<string, unknown>>(db, `SELECT t.*, s.label AS seg FROM theme_song t LEFT JOIN segment s ON s.id = t.segment_id WHERE t.media_id = ? ORDER BY CASE t.kind WHEN 'opening' THEN 0 WHEN 'ending' THEN 1 WHEN 'insert' THEN 2 ELSE 3 END, t.number, t.id`, mediaId).map((r) => ({
    id: Number(r.id), uid: String(r.uid), kind: r.kind as ThemeView["kind"], number: (r.number as number) ?? null, title: String(r.title), artist: (r.artist as string) ?? null, episodes: (r.episodes as string) ?? null,
    segment: (r.seg as string) ?? null, rating: (r.rating as number) ?? null, favorite: Boolean(r.favorite), note: String(r.note ?? ""), source: r.source as Provenance,
  }));
}
export function addTheme(input: { mediaId: number; kind: ThemeView["kind"]; number?: number | null; title: string; artist?: string | null; episodes?: string | null; segmentId?: number | null }, db: DB = getDb()) {
  mediaRef(db, input.mediaId);
  const title = input.title.trim().slice(0, 200);
  if (!title) throw new RepoError("invalid", "Give the song's name.");
  if (input.segmentId && !one(db, `SELECT 1 FROM segment WHERE id = ? AND media_id = ?`, input.segmentId, input.mediaId)) throw new RepoError("invalid", "That season isn't part of this title.");
  db.prepare(`INSERT INTO theme_song (uid, media_id, segment_id, kind, number, title, artist, episodes, source, created_at) VALUES (?,?,?,?,?,?,?,?,'user',?)`).run(newUid(), input.mediaId, input.segmentId ?? null, input.kind, input.number ?? null, title, input.artist?.trim().slice(0, 200) || null, input.episodes?.trim().slice(0, 60) || null, now());
  return themesFor(input.mediaId, db);
}
export function rateTheme(id: number, patch: { rating?: number | null; favorite?: boolean; note?: string }, db: DB = getDb()) {
  const t = one<{ media_id: number }>(db, `SELECT media_id FROM theme_song WHERE id = ?`, id);
  if (!t) throw new RepoError("not_found", "That song no longer exists.");
  if (patch.rating !== undefined) db.prepare(`UPDATE theme_song SET rating = ? WHERE id = ?`).run(halfStar(patch.rating), id);
  if (patch.favorite !== undefined) db.prepare(`UPDATE theme_song SET favorite = ? WHERE id = ?`).run(patch.favorite ? 1 : 0, id);
  if (patch.note !== undefined) db.prepare(`UPDATE theme_song SET note = ? WHERE id = ?`).run(patch.note.slice(0, 2000), id);
  return themesFor(t.media_id, db);
}
export const removeTheme = (id: number, db: DB = getDb()) => deleteUndoable(db, "theme_song", { id }, "theme song");

export interface MediaPref { audio: "sub" | "dub" | "either" | "original" | null; languages: string[]; note: string }
export function prefFor(mediaId: number, db: DB = getDb()): MediaPref {
  const r = one<{ audio: MediaPref["audio"]; languages: string; note: string }>(db, `SELECT audio, languages, note FROM media_pref WHERE media_id = ?`, mediaId);
  let languages: string[] = [];
  try {
    languages = r ? (JSON.parse(r.languages) as string[]) : [];
  } catch {
    languages = [];
  }
  return { audio: r?.audio ?? null, languages, note: r?.note ?? "" };
}
export function setPref(mediaId: number, input: Partial<MediaPref>, db: DB = getDb()) {
  mediaRef(db, mediaId);
  const cur = prefFor(mediaId, db);
  const next = { audio: input.audio !== undefined ? input.audio : cur.audio, languages: (input.languages ?? cur.languages).map((l) => l.trim().slice(0, 40)).filter(Boolean).slice(0, 12), note: (input.note ?? cur.note).slice(0, 1000) };
  db.prepare(`INSERT INTO media_pref (media_id, audio, languages, note, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(media_id) DO UPDATE SET audio = excluded.audio, languages = excluded.languages, note = excluded.note, updated_at = excluded.updated_at`).run(mediaId, next.audio, JSON.stringify(next.languages), next.note, now());
  return prefFor(mediaId, db);
}

/** Source material and adaptation status from the catalogue (AniList) when the title is matched there. */
export function sourceInfo(mediaId: number, db: DB = getDb()): { source: string | null; status: string | null; format: string | null; studios: string[]; origin: "cached" | null } {
  const r = one<{ source: string | null; status: string | null; format: string | null; studios: string | null }>(
    db,
    `SELECT c.source, c.status, c.format, c.studios FROM media m JOIN anime_catalog c ON c.anilist_id = m.anilist_id WHERE m.id = ?`,
    mediaId,
  );
  if (!r) return { source: null, status: null, format: null, studios: [], origin: null };
  let studios: string[] = [];
  try {
    studios = JSON.parse(r.studios ?? "[]") as string[];
  } catch {
    studios = [];
  }
  return { source: r.source, status: r.status, format: r.format, studios: studios.map(String).slice(0, 6), origin: "cached" };
}
