import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";

/**
 * Entertainment Profile: one, yours. Private until you choose otherwise.
 *
 * - visibility 'private' (default): nobody but you; every link is dormant.
 * - 'unlisted': only people with a link you created (each link revocable, immediately).
 * - 'public': also at /u. Search engines are still asked not to index it unless allow_index is on.
 *
 * What a visitor sees is decided only by publicProfileProjection() (projection.ts): it copies the
 * fields you explicitly chose into a new object. Nothing else is reachable from the public pages.
 */

export const PROFILE_SECTIONS = ["titles", "franchises", "characters", "genres", "rankings", "achievements", "collections", "reviews", "awards", "stats", "dna", "recent"] as const;
export type ProfileSection = (typeof PROFILE_SECTIONS)[number];
export const SECTION_LABEL: Record<ProfileSection, string> = {
  titles: "Favourite titles",
  franchises: "Featured franchises",
  characters: "Favourite characters",
  genres: "Favourite genres",
  rankings: "Featured rankings",
  achievements: "Achievements",
  collections: "Collections",
  reviews: "Selected reviews",
  awards: "Awards",
  stats: "Stats",
  dna: "Taste DNA",
  recent: "Recently finished (shows dates)",
};
/** Which record each hand-picked section holds. Stats, Taste DNA and Recent are computed. */
export const SECTION_ENTITY: Partial<Record<ProfileSection, string>> = {
  titles: "media", franchises: "franchise", characters: "character", genres: "genre", rankings: "board",
  achievements: "goal", collections: "list", reviews: "review", awards: "award",
};
const ENTITY_TABLE: Record<string, string> = {
  media: `SELECT 1 FROM media WHERE id = ?`,
  franchise: `SELECT 1 FROM franchise WHERE id = ?`,
  character: `SELECT 1 FROM character WHERE id = ?`,
  genre: `SELECT 1 FROM genre WHERE id = ?`,
  board: `SELECT 1 FROM ranking_board WHERE id = ?`,
  goal: `SELECT 1 FROM goal WHERE id = ? AND completed_at IS NOT NULL`,
  list: `SELECT 1 FROM list WHERE id = ?`,
  review: `SELECT 1 FROM review WHERE media_id = ? AND trim(body) <> ''`,
  award: `SELECT 1 FROM award_ceremony WHERE id = ?`,
};
export const MAX_ITEMS_PER_SECTION = 24;

/** Accent colours chosen to keep text contrast ≥ 7:1 on the app's near-black background. */
export const ACCENTS: { key: string; label: string; hex: string }[] = [
  { key: "salmon", label: "Salmon", hex: "#ff8a7a" },
  { key: "gold", label: "Gold", hex: "#f5c451" },
  { key: "lilac", label: "Lilac", hex: "#b9a3ff" },
  { key: "mint", label: "Mint", hex: "#6ee7b7" },
  { key: "sky", label: "Sky", hex: "#7cc4ff" },
  { key: "rose", label: "Rose", hex: "#ff9cc2" },
  { key: "amber", label: "Amber", hex: "#ffb561" },
  { key: "ice", label: "Ice", hex: "#a5f3fc" },
];
export const accentHex = (key: string | null | undefined) => (ACCENTS.find((a) => a.key === key) ?? ACCENTS[0]).hex;

export type Visibility = "private" | "unlisted" | "public";
export interface SectionSetting { key: ProfileSection; visible: boolean }
export interface OwnerProfile {
  displayName: string;
  bio: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
  accent: string;
  sections: SectionSetting[];
  visibility: Visibility;
  allowIndex: boolean;
  updatedAt: string | null;
  items: Record<string, { entity: string; entityId: number; position: number }[]>;
}

interface Row { display_name: string; bio: string; avatar_url: string | null; banner_url: string | null; accent: string | null; sections: string; visibility: Visibility; allow_index: number; updated_at: string }

/** Default order: everything hand-picked on, Recently finished (which shows dates) off. */
export const DEFAULT_SECTIONS: SectionSetting[] = PROFILE_SECTIONS.map((key) => ({ key, visible: key !== "recent" }));

export function normalizeSections(raw: unknown): SectionSetting[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const out: SectionSetting[] = [];
  for (const s of list) {
    const key = (s as { key?: unknown })?.key;
    if (typeof key !== "string" || !(PROFILE_SECTIONS as readonly string[]).includes(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ key: key as ProfileSection, visible: Boolean((s as { visible?: unknown }).visible) });
  }
  // Sections added later appear at the end, hidden (never shared by surprise).
  for (const key of PROFILE_SECTIONS) if (!seen.has(key)) out.push({ key, visible: list.length ? false : key !== "recent" });
  return out;
}

export function profileRow(db: DB = getDb()): Row | null {
  return (db.prepare(`SELECT * FROM profile WHERE id = 1`).get() as Row | undefined) ?? null;
}

export function getOwnerProfile(db: DB = getDb()): OwnerProfile {
  const r = profileRow(db);
  const items: OwnerProfile["items"] = {};
  for (const i of db.prepare(`SELECT section, entity, entity_id, position FROM profile_item ORDER BY section, position, id`).all() as { section: string; entity: string; entity_id: number; position: number }[])
    (items[i.section] ??= []).push({ entity: i.entity, entityId: i.entity_id, position: i.position });
  return {
    displayName: r?.display_name ?? "",
    bio: r?.bio ?? "",
    avatarUrl: r?.avatar_url ?? null,
    bannerUrl: r?.banner_url ?? null,
    accent: r?.accent && ACCENTS.some((a) => a.key === r.accent) ? r.accent : ACCENTS[0].key,
    sections: r ? normalizeSections(safeJson(r.sections)) : DEFAULT_SECTIONS,
    visibility: r?.visibility ?? "private",
    allowIndex: Boolean(r?.allow_index),
    updatedAt: r?.updated_at ?? null,
    items,
  };
}
const safeJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return [];
  }
};

const UPLOAD_URL = /^\/api\/uploads\/[0-9a-f-]{36}\.(jpg|png|webp|gif|avif)$/;

export interface ProfilePatch {
  displayName?: string;
  bio?: string;
  avatarUrl?: string | null;
  bannerUrl?: string | null;
  accent?: string;
  sections?: SectionSetting[];
  visibility?: Visibility;
  allowIndex?: boolean;
  /** Confirms making the profile reachable (unlisted or public). */
  confirm?: boolean;
}

/** Create the profile row on first save (never before: an untouched profile simply doesn't exist). */
export function updateProfile(p: ProfilePatch, db: DB = getDb()): OwnerProfile {
  const cur = getOwnerProfile(db);
  for (const [k, v] of [["avatar", p.avatarUrl], ["banner", p.bannerUrl]] as const)
    if (v != null && !UPLOAD_URL.test(v)) throw new RepoError("invalid", `Upload the ${k} image here (JPEG, PNG, WebP, GIF or AVIF, under 10 MB).`);
  if (p.accent !== undefined && !ACCENTS.some((a) => a.key === p.accent)) throw new RepoError("invalid", "Pick one of the accent colours.");
  if (p.visibility && p.visibility !== "private" && p.visibility !== cur.visibility && !p.confirm)
    throw new RepoError("needs_confirmation", p.visibility === "public" ? "Anyone with the address will be able to see the sections you switched on. Confirm to make it public." : "People you give a link to will be able to see the sections you switched on. Confirm to continue.");
  const next = {
    display_name: p.displayName !== undefined ? p.displayName.trim().slice(0, 80) : cur.displayName,
    bio: p.bio !== undefined ? p.bio.trim().slice(0, 1000) : cur.bio,
    avatar_url: p.avatarUrl !== undefined ? p.avatarUrl : cur.avatarUrl,
    banner_url: p.bannerUrl !== undefined ? p.bannerUrl : cur.bannerUrl,
    accent: p.accent ?? cur.accent,
    sections: JSON.stringify(p.sections ? normalizeSections(p.sections) : cur.sections),
    visibility: p.visibility ?? cur.visibility,
    allow_index: (p.allowIndex ?? cur.allowIndex) ? 1 : 0,
  };
  db.prepare(
    `INSERT INTO profile (id, display_name, bio, avatar_url, banner_url, accent, sections, visibility, allow_index, updated_at) VALUES (1,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, bio = excluded.bio, avatar_url = excluded.avatar_url, banner_url = excluded.banner_url,
       accent = excluded.accent, sections = excluded.sections, visibility = excluded.visibility, allow_index = excluded.allow_index, updated_at = excluded.updated_at`,
  ).run(next.display_name, next.bio, next.avatar_url, next.banner_url, next.accent, next.sections, next.visibility, next.allow_index, nowIso());
  return getOwnerProfile(db);
}

/** Replace the hand-picked records of one section (order as given). */
export function setProfileItems(section: ProfileSection, ids: number[], db: DB = getDb()): OwnerProfile {
  const entity = SECTION_ENTITY[section];
  if (!entity) throw new RepoError("invalid", "That section is computed from your library; there's nothing to pick.");
  const uniq = [...new Set(ids)];
  if (uniq.length > MAX_ITEMS_PER_SECTION) throw new RepoError("invalid", `Pick at most ${MAX_ITEMS_PER_SECTION}.`);
  for (const id of uniq) if (!db.prepare(ENTITY_TABLE[entity]).get(id)) throw new RepoError("invalid", "One of those records doesn't exist (or can't be featured).");
  db.transaction(() => {
    db.prepare(`DELETE FROM profile_item WHERE section = ?`).run(section);
    const ins = db.prepare(`INSERT INTO profile_item (section, entity, entity_id, position) VALUES (?,?,?,?)`);
    uniq.forEach((id, k) => ins.run(section, entity, id, k));
  })();
  if (!profileRow(db)) updateProfile({}, db);
  return getOwnerProfile(db);
}

// ---- unlisted links ---------------------------------------------------------------------------

export const hashToken = (token: string) => crypto.createHash("sha256").update(token, "utf8").digest("hex");
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const isTokenShape = (t: string) => TOKEN_RE.test(t);

export interface ProfileLinkView { id: number; label: string; createdAt: string; revokedAt: string | null; lastViewedAt: string | null }

/**
 * A new unlisted link. The token (32 random bytes) is returned ONCE, for you to copy; only its
 * SHA-256 hash is stored, so the database alone can't be used to open a link.
 */
export function createProfileLink(label: string, db: DB = getDb()): { link: ProfileLinkView; token: string; path: string } {
  const token = crypto.randomBytes(32).toString("base64url");
  const r = db.prepare(`INSERT INTO profile_link (token_hash, label, created_at) VALUES (?,?,?)`).run(hashToken(token), label.trim().slice(0, 80), nowIso());
  if (!profileRow(db)) updateProfile({}, db);
  return { link: listProfileLinks(db).find((l) => l.id === Number(r.lastInsertRowid))!, token, path: `/p/${token}` };
}
export function listProfileLinks(db: DB = getDb()): ProfileLinkView[] {
  return db.prepare(`SELECT id, label, created_at AS createdAt, revoked_at AS revokedAt, last_viewed_at AS lastViewedAt FROM profile_link ORDER BY revoked_at IS NOT NULL, created_at DESC, id DESC`).all() as ProfileLinkView[];
}
/** Revoke at once. The page and its images stop working on the next request (nothing is cached). */
export function revokeProfileLink(id: number, db: DB = getDb()): ProfileLinkView[] {
  const r = db.prepare(`UPDATE profile_link SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(nowIso(), id);
  if (!r.changes && !db.prepare(`SELECT 1 FROM profile_link WHERE id = ?`).get(id)) throw new RepoError("not_found", "That link doesn't exist.");
  return listProfileLinks(db);
}

export type Access = { ok: true; mode: "public" | "unlisted" } | { ok: false; status: 404 | 410 };

/** Public /u: only when the profile is public. */
export function publicAccess(db: DB = getDb()): Access {
  return profileRow(db)?.visibility === "public" ? { ok: true, mode: "public" } : { ok: false, status: 404 };
}

/**
 * /p/<token>: a live (not revoked) link, and the profile is unlisted or public. A revoked link
 * answers 410 Gone; an unknown token or a private profile answers 404 (nothing to distinguish).
 */
export function tokenAccess(token: string, db: DB = getDb(), opts: { touch?: boolean } = {}): Access {
  if (!isTokenShape(token)) return { ok: false, status: 404 };
  const link = db.prepare(`SELECT id, revoked_at FROM profile_link WHERE token_hash = ?`).get(hashToken(token)) as { id: number; revoked_at: string | null } | undefined;
  if (!link) return { ok: false, status: 404 };
  if (link.revoked_at) return { ok: false, status: 410 };
  const v = profileRow(db)?.visibility;
  if (v !== "unlisted" && v !== "public") return { ok: false, status: 404 };
  if (opts.touch) db.prepare(`UPDATE profile_link SET last_viewed_at = ? WHERE id = ?`).run(nowIso(), link.id);
  return { ok: true, mode: "unlisted" };
}
