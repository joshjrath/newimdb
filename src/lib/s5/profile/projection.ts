import crypto from "node:crypto";
import { getDb, type DB } from "../../db";
import { TYPE_LABEL, type MediaType } from "../../domain/types";
import { characterVisibility } from "../../s4/depth/reveal";
import { tasteProfile } from "../../intel/dna";
import { accentHex, getOwnerProfile, SECTION_LABEL, type ProfileSection } from "./profile";

/**
 * Privacy by projection. The ONLY way profile data reaches a visitor (public /u, unlisted /p/<token>,
 * and the owner's "as a visitor sees it" preview, which renders this same object).
 *
 * Every value below is copied explicitly, field by field, into new plain objects. There are no
 * database ids, uids, internal URLs, notes, dates of watching (unless you turned on "Recently
 * finished"), services, prices, people, shared spaces, journal text, memories, attachments,
 * private reviews (only reviews you picked), or hidden characters. Images are referred to by an
 * opaque key that only the profile image routes can resolve, and only while that image is still
 * part of this projection.
 */

export interface PublicImage { src: string }
export interface PublicTitle { title: string; year: number | null; kind: string; image: string | null }
export type PublicSection =
  | { key: "titles"; heading: string; items: PublicTitle[] }
  | { key: "franchises"; heading: string; items: { name: string; kind: string; image: string | null }[] }
  | { key: "characters"; heading: string; items: { name: string; from: string | null; image: string | null }[] }
  | { key: "genres"; heading: string; items: { name: string }[] }
  | { key: "rankings"; heading: string; items: { name: string; entries: { label: string; image: string | null }[] }[] }
  | { key: "achievements"; heading: string; items: { title: string; completed: string | null }[] }
  | { key: "collections"; heading: string; items: { name: string; description: string; count: number; images: string[] }[] }
  | { key: "reviews"; heading: string; items: { title: string; year: number | null; kind: string; rating: number | null; body: string | null; spoilerHidden: boolean; image: string | null }[] }
  | { key: "awards"; heading: string; items: { name: string; year: number | null; winners: { category: string; winner: string }[] }[] }
  | { key: "stats"; heading: string; items: { label: string; value: string }[] }
  | { key: "dna"; heading: string; summary: string; loves: string[] }
  | { key: "recent"; heading: string; items: (PublicTitle & { when: string })[] };

export interface PublicProfile {
  displayName: string;
  bio: string;
  accent: string;
  avatar: string | null;
  banner: string | null;
  sections: PublicSection[];
}

export interface Projection {
  profile: PublicProfile;
  /** Server-only: opaque key → stored image source. Never serialised. */
  images: Map<string, string>;
  avatarSrc: string | null;
  bannerSrc: string | null;
}

const keyOf = (src: string) => crypto.createHash("sha256").update(src).digest("hex").slice(0, 20);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthYear = (d: string | null) => (d && /^\d{4}-\d{2}/.test(d) ? `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}` : d && /^\d{4}/.test(d) ? d.slice(0, 4) : null);

/**
 * Build what a visitor may see. `base` is where this page's images are served from:
 * '/u' (public), '/p/<token>' (unlisted) or '/profile' (your own preview).
 */
export function buildProjection(base: string, db: DB = getDb()): Projection {
  const p = getOwnerProfile(db);
  const images = new Map<string, string>();
  const img = (src: string | null | undefined): string | null => {
    if (!src) return null;
    const k = keyOf(src);
    images.set(k, src);
    return `${base}/img/poster?k=${k}`;
  };
  const picked = (section: ProfileSection) => (p.items[section] ?? []).map((i) => i.entityId);
  const sections: PublicSection[] = [];

  for (const s of p.sections) {
    if (!s.visible) continue;
    const heading = SECTION_LABEL[s.key].replace(" (shows dates)", "");
    const ids = picked(s.key);
    const IN = `(SELECT value FROM json_each(?))`;
    const order = <T extends { id: number }>(rows: T[]) => ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is T => !!r);
    switch (s.key) {
      case "titles": {
        const rows = order(db.prepare(`SELECT id, title, year, type, poster_url FROM media WHERE id IN ${IN}`).all(JSON.stringify(ids)) as { id: number; title: string; year: number | null; type: MediaType; poster_url: string | null }[]);
        const items = rows.map((r) => ({ title: r.title, year: r.year, kind: TYPE_LABEL[r.type], image: img(r.poster_url) }));
        if (items.length) sections.push({ key: "titles", heading, items });
        break;
      }
      case "franchises": {
        const rows = order(db.prepare(`SELECT id, name, kind, poster_url FROM franchise WHERE id IN ${IN}`).all(JSON.stringify(ids)) as { id: number; name: string; kind: string; poster_url: string | null }[]);
        const items = rows.map((r) => ({ name: r.name, kind: r.kind, image: img(r.poster_url) }));
        if (items.length) sections.push({ key: "franchises", heading, items });
        break;
      }
      case "characters": {
        const items = visibleCharacters(db, ids).map((c) => ({ name: c.name, from: c.from, image: img(c.image) }));
        if (items.length) sections.push({ key: "characters", heading, items });
        break;
      }
      case "genres": {
        const rows = order(db.prepare(`SELECT id, name FROM genre WHERE id IN ${IN}`).all(JSON.stringify(ids)) as { id: number; name: string }[]);
        if (rows.length) sections.push({ key: "genres", heading, items: rows.map((r) => ({ name: r.name })) });
        break;
      }
      case "rankings": {
        const boards = order(db.prepare(`SELECT id, name, subject FROM ranking_board WHERE id IN ${IN}`).all(JSON.stringify(ids)) as { id: number; name: string; subject: string }[]);
        const items = boards.map((b) => ({ name: b.name, entries: boardEntries(db, b.id, b.subject).map((e) => ({ label: e.label, image: img(e.image) })) })).filter((b) => b.entries.length);
        if (items.length) sections.push({ key: "rankings", heading, items });
        break;
      }
      case "achievements": {
        const rows = order(db.prepare(`SELECT id, COALESCE(NULLIF(title, ''), metric || ' goal ' || period_key) AS title, completed_at FROM goal WHERE completed_at IS NOT NULL AND id IN ${IN}`).all(JSON.stringify(ids)) as { id: number; title: string; completed_at: string }[]);
        if (rows.length) sections.push({ key: "achievements", heading, items: rows.map((r) => ({ title: r.title, completed: monthYear(r.completed_at) })) });
        break;
      }
      case "collections": {
        const rows = order(db.prepare(`SELECT id, name, COALESCE(description, '') AS description FROM list WHERE id IN ${IN}`).all(JSON.stringify(ids)) as { id: number; name: string; description: string }[]);
        const items = rows.map((r) => {
          const posters = db.prepare(`SELECT m.poster_url FROM list_item li JOIN media m ON m.id = li.media_id WHERE li.list_id = ? AND m.poster_url IS NOT NULL ORDER BY li.position LIMIT 4`).pluck().all(r.id) as string[];
          return { name: r.name, description: r.description.slice(0, 400), count: db.prepare(`SELECT COUNT(*) FROM list_item WHERE list_id = ?`).pluck().get(r.id) as number, images: posters.map((x) => img(x)!).filter(Boolean) };
        });
        if (items.length) sections.push({ key: "collections", heading, items });
        break;
      }
      case "reviews": {
        const rows = order(db.prepare(`SELECT m.id, m.title, m.year, m.type, m.poster_url, r.rating, r.body, r.spoiler FROM review r JOIN media m ON m.id = r.media_id WHERE trim(r.body) <> '' AND r.media_id IN ${IN}`).all(JSON.stringify(ids)) as { id: number; title: string; year: number | null; type: MediaType; poster_url: string | null; rating: number | null; body: string; spoiler: number }[]);
        const items = rows.map((r) => ({ title: r.title, year: r.year, kind: TYPE_LABEL[r.type], rating: r.rating, body: r.spoiler ? null : r.body.slice(0, 4000), spoilerHidden: Boolean(r.spoiler), image: img(r.poster_url) }));
        if (items.length) sections.push({ key: "reviews", heading, items });
        break;
      }
      case "awards": {
        const rows = order(db.prepare(`SELECT id, name, year FROM award_ceremony WHERE id IN ${IN}`).all(JSON.stringify(ids)) as { id: number; name: string; year: number | null }[]);
        const items = rows.map((r) => ({ name: r.name, year: r.year, winners: awardWinners(db, r.id) })).filter((a) => a.winners.length);
        if (items.length) sections.push({ key: "awards", heading, items });
        break;
      }
      case "stats": {
        const items = statsOf(db);
        if (items.length) sections.push({ key: "stats", heading, items });
        break;
      }
      case "dna": {
        const d = dnaOf(db);
        if (d) sections.push({ key: "dna", heading, ...d });
        break;
      }
      case "recent": {
        const rows = db.prepare(`SELECT m.title, m.year, m.type, m.poster_url, substr(COALESCE(r.last_watched_at, r.watched_on), 1, 10) AS at FROM review r JOIN media m ON m.id = r.media_id WHERE r.status = 'completed' AND COALESCE(r.last_watched_at, r.watched_on) IS NOT NULL ORDER BY at DESC LIMIT 8`).all() as { title: string; year: number | null; type: MediaType; poster_url: string | null; at: string }[];
        const items = rows.map((r) => ({ title: r.title, year: r.year, kind: TYPE_LABEL[r.type], image: img(r.poster_url), when: monthYear(r.at) ?? "" }));
        if (items.length) sections.push({ key: "recent", heading, items });
        break;
      }
    }
  }

  const avatarSrc = p.avatarUrl;
  const bannerSrc = p.bannerUrl;
  return {
    profile: {
      displayName: p.displayName,
      bio: p.bio,
      accent: accentHex(p.accent),
      avatar: avatarSrc ? `${base}/img/avatar?v=${keyOf(avatarSrc)}` : null,
      banner: bannerSrc ? `${base}/img/banner?v=${keyOf(bannerSrc)}` : null,
      sections,
    },
    images,
    avatarSrc,
    bannerSrc,
  };
}

/** The public profile object — what the pages render. */
export function publicProfileProjection(base: string, db: DB = getDb()): PublicProfile {
  return buildProjection(base, db).profile;
}

/** Resolve an image request to its stored source, only if it is part of the projection right now. */
export function projectedImage(base: string, slot: string, key: string | null, db: DB = getDb()): string | null {
  const pr = buildProjection(base, db);
  if (slot === "avatar") return pr.avatarSrc;
  if (slot === "banner") return pr.bannerSrc;
  if (slot === "poster" && key) return pr.images.get(key) ?? null;
  return null;
}

// ---- helpers ------------------------------------------------------------------------------------

/**
 * Characters a visitor may see: the Spoiler Shield's rule applied strictly (as if the shield were
 * on, whatever your own setting) and without the "you already know them" exemption — a character
 * is shown only if they belong to no title or at least one appearance is revealed by your progress.
 */
function visibleCharacters(db: DB, ids: number[]): { id: number; name: string; from: string | null; image: string | null }[] {
  if (!ids.length) return [];
  const vis = characterVisibility(ids, db, true);
  const rows = db.prepare(`SELECT c.id, c.name, c.image_url FROM character c WHERE c.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids)) as { id: number; name: string; image_url: string | null }[];
  const out: { id: number; name: string; from: string | null; image: string | null }[] = [];
  for (const id of ids) {
    const r = rows.find((x) => x.id === id);
    const v = vis.get(id);
    if (!r || !v) continue;
    const revealed = v.appearances.filter((a) => a.revealed);
    if (v.appearances.length && !revealed.length) continue;
    const from = revealed.length ? ((db.prepare(`SELECT title FROM media WHERE id = ?`).pluck().get(revealed[0].mediaId) as string | undefined) ?? null) : null;
    out.push({ id, name: r.name, from, image: r.image_url });
  }
  return out;
}

/** Top of a ranking: title boards, or character / franchise boards (other kinds can reveal plot). */
function boardEntries(db: DB, boardId: number, subject: string): { label: string; image: string | null }[] {
  if (subject === "media") {
    return (db.prepare(`SELECT m.title, m.poster_url FROM board_top b JOIN media m ON m.id = b.media_id WHERE b.board_id = ? ORDER BY b.position LIMIT 10`).all(boardId) as { title: string; poster_url: string | null }[]).map((r) => ({ label: r.title, image: r.poster_url }));
  }
  if (subject === "franchise") {
    return (db.prepare(`SELECT f.name, f.poster_url FROM board_entry e JOIN franchise f ON f.id = e.entity_id WHERE e.board_id = ? AND e.entity = 'franchise' ORDER BY e.position LIMIT 10`).all(boardId) as { name: string; poster_url: string | null }[]).map((r) => ({ label: r.name, image: r.poster_url }));
  }
  if (subject === "character") {
    const ids = db.prepare(`SELECT entity_id FROM board_entry WHERE board_id = ? AND entity = 'character' ORDER BY position LIMIT 30`).pluck().all(boardId) as number[];
    return visibleCharacters(db, ids).slice(0, 10).map((c) => ({ label: c.name, image: c.image }));
  }
  return [];
}

/** Winners of a ceremony. Only titles, franchises and visible characters are named. */
function awardWinners(db: DB, ceremonyId: number): { category: string; winner: string }[] {
  const rows = db.prepare(`SELECT c.name AS category, n.subject, n.subject_id FROM award_category c JOIN award_nominee n ON n.category_id = c.id WHERE c.ceremony_id = ? AND n.status = 'winner' ORDER BY c.position, c.id, n.position`).all(ceremonyId) as { category: string; subject: string; subject_id: number }[];
  const out: { category: string; winner: string }[] = [];
  for (const r of rows) {
    let name: string | null = null;
    if (r.subject === "media") name = (db.prepare(`SELECT title FROM media WHERE id = ?`).pluck().get(r.subject_id) as string | undefined) ?? null;
    else if (r.subject === "franchise") name = (db.prepare(`SELECT name FROM franchise WHERE id = ?`).pluck().get(r.subject_id) as string | undefined) ?? null;
    else if (r.subject === "character") name = visibleCharacters(db, [r.subject_id])[0]?.name ?? null;
    if (name) out.push({ category: r.category, winner: name });
  }
  return out;
}

function statsOf(db: DB): { label: string; value: string }[] {
  const byType = db.prepare(`SELECT m.type, COUNT(*) n FROM review r JOIN media m ON m.id = r.media_id WHERE r.status = 'completed' GROUP BY m.type ORDER BY n DESC`).all() as { type: MediaType; n: number }[];
  const total = byType.reduce((a, b) => a + b.n, 0);
  const rated = db.prepare(`SELECT COUNT(*) FROM review WHERE rating IS NOT NULL`).pluck().get() as number;
  if (!total && !rated) return [];
  const out = [{ label: "Completed", value: total.toLocaleString("en-GB") }, { label: "Rated", value: rated.toLocaleString("en-GB") }];
  for (const t of byType.slice(0, 5)) out.push({ label: `${TYPE_LABEL[t.type]}${t.n === 1 || t.type === "anime" ? "" : "s"}`, value: t.n.toLocaleString("en-GB") });
  return out;
}

/** A short Taste DNA summary: what you enjoy most, by genre, theme, kind and period. No evidence or ratings. */
function dnaOf(db: DB): { summary: string; loves: string[] } | null {
  try {
    const d = tasteProfile(db);
    if (d.state !== "ok") return null;
    const loves = d.facets
      .filter((f) => ["genre", "theme", "kind", "period"].includes(f.dimension) && (f.enjoyment ?? 0) > 0 && f.n >= 2 && f.adjusted !== "not_me" && f.adjusted !== "less")
      .sort((a, b) => (b.enjoyment ?? 0) - (a.enjoyment ?? 0))
      .slice(0, 8)
      .map((f) => f.value);
    if (!loves.length) return null;
    return { summary: `Most drawn to ${loves.slice(0, 3).join(", ")}.`, loves };
  } catch {
    return null;
  }
}
