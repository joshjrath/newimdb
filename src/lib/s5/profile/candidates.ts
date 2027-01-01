import { getDb, type DB } from "../../db";
import { TYPE_LABEL, type MediaType } from "../../domain/types";
import { characterVisibility } from "../../s4/depth/reveal";
import { getOwnerProfile, type ProfileSection } from "./profile";

/**
 * Owner-only: what you could feature in each hand-picked section, with what's already picked
 * first. Characters a visitor couldn't see (spoiler rule) are marked and can't be picked.
 */
export interface Candidate { id: number; label: string; sub: string | null; disabled?: string }

export function profileCandidates(db: DB = getDb()): Partial<Record<ProfileSection, Candidate[]>> {
  const p = getOwnerProfile(db);
  const pickedFirst = (section: ProfileSection, list: Candidate[]) => {
    const ids = (p.items[section] ?? []).map((i) => i.entityId);
    const chosen = ids.map((id) => list.find((c) => c.id === id)).filter((c): c is Candidate => !!c);
    return [...chosen, ...list.filter((c) => !ids.includes(c.id))];
  };
  const q = <T,>(sql: string, ...a: unknown[]) => db.prepare(sql).all(...a) as T[];

  const titles = q<{ id: number; title: string; type: MediaType; year: number | null }>(
    `SELECT m.id, m.title, m.type, m.year FROM media m JOIN review r ON r.media_id = m.id
      WHERE r.featured = 1 OR r.rating >= 4 OR m.id IN (SELECT entity_id FROM profile_item WHERE section = 'titles')
      ORDER BY r.featured DESC, r.rating DESC, m.title COLLATE NOCASE LIMIT 120`,
  ).map((r) => ({ id: r.id, label: r.title, sub: `${TYPE_LABEL[r.type]}${r.year ? ` · ${r.year}` : ""}` }));

  const franchises = q<{ id: number; name: string; kind: string }>(
    `SELECT f.id, f.name, f.kind FROM franchise f LEFT JOIN subject_rating s ON s.subject = 'franchise' AND s.subject_id = f.id ORDER BY COALESCE(s.favorite, 0) DESC, COALESCE(s.rating, f.rating) DESC, f.name COLLATE NOCASE LIMIT 120`,
  ).map((r) => ({ id: r.id, label: r.name, sub: r.kind }));

  const chars = q<{ id: number; name: string; favorite: number; rating: number | null }>(
    `SELECT id, name, favorite, rating FROM character WHERE favorite = 1 OR rating IS NOT NULL OR id IN (SELECT entity_id FROM profile_item WHERE section = 'characters') ORDER BY favorite DESC, rating DESC, name COLLATE NOCASE LIMIT 120`,
  );
  const vis = characterVisibility(chars.map((c) => c.id), db, true);
  const characters = chars.map((c) => {
    const v = vis.get(c.id);
    const hidden = v && v.appearances.length > 0 && !v.appearances.some((a) => a.revealed);
    return { id: c.id, label: c.name, sub: c.favorite ? "Favourite" : c.rating != null ? `${c.rating}★` : null, ...(hidden ? { disabled: "Beyond your progress — visitors would be spoiled" } : {}) };
  });

  const genres = q<{ id: number; name: string }>(`SELECT id, name FROM genre ORDER BY name COLLATE NOCASE`).map((r) => ({ id: r.id, label: r.name, sub: null }));
  const rankings = q<{ id: number; name: string; subject: string }>(`SELECT id, name, subject FROM ranking_board ORDER BY updated_at DESC`).map((r) => ({
    id: r.id, label: r.name, sub: r.subject === "media" ? "Titles" : r.subject,
    ...(["media", "character", "franchise"].includes(r.subject) ? {} : { disabled: "Only title, character and franchise rankings can be shown (others can reveal plot)" }),
  }));
  const achievements = q<{ id: number; title: string; completed_at: string }>(`SELECT id, COALESCE(NULLIF(title, ''), metric || ' goal ' || period_key) AS title, completed_at FROM goal WHERE completed_at IS NOT NULL ORDER BY completed_at DESC`).map((r) => ({ id: r.id, label: r.title, sub: `Completed ${r.completed_at.slice(0, 10)}` }));
  const collections = q<{ id: number; name: string; n: number }>(`SELECT l.id, l.name, (SELECT COUNT(*) FROM list_item WHERE list_id = l.id) n FROM list l ORDER BY l.favorite DESC, l.updated_at DESC`).map((r) => ({ id: r.id, label: r.name, sub: `${r.n} title${r.n === 1 ? "" : "s"}` }));
  const reviews = q<{ id: number; title: string; rating: number | null; spoiler: number }>(`SELECT m.id, m.title, r.rating, r.spoiler FROM review r JOIN media m ON m.id = r.media_id WHERE trim(r.body) <> '' ORDER BY r.updated_at DESC LIMIT 200`).map((r) => ({ id: r.id, label: r.title, sub: [r.rating != null ? `${r.rating}★` : null, r.spoiler ? "has spoilers — text won't be shown" : null].filter(Boolean).join(" · ") || null }));
  const awards = q<{ id: number; name: string; year: number | null }>(`SELECT id, name, year FROM award_ceremony ORDER BY year DESC, id DESC`).map((r) => ({ id: r.id, label: r.name, sub: r.year ? String(r.year) : null }));

  return {
    titles: pickedFirst("titles", titles),
    franchises: pickedFirst("franchises", franchises),
    characters: pickedFirst("characters", characters),
    genres: pickedFirst("genres", genres),
    rankings: pickedFirst("rankings", rankings),
    achievements: pickedFirst("achievements", achievements),
    collections: pickedFirst("collections", collections),
    reviews: pickedFirst("reviews", reviews),
    awards: pickedFirst("awards", awards),
  };
}
