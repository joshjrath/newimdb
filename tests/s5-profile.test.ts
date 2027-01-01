import { beforeEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { addCharacter } from "@/lib/repo/eco/ratings";
import { runAction } from "@/lib/eco/actions";
import { createMemory } from "@/lib/s4/memory/memories";
import { createJournalEntry, addJournalAttachment } from "@/lib/s5/journal/entries";
import {
  ACCENTS, createProfileLink, getOwnerProfile, hashToken, listProfileLinks, normalizeSections, publicAccess, revokeProfileLink, setProfileItems, tokenAccess, updateProfile,
} from "@/lib/s5/profile/profile";
import { buildProjection, projectedImage, publicProfileProjection } from "@/lib/s5/profile/projection";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

const SECRET = {
  privateReview: "SECRET-PRIVATE-REVIEW-TEXT",
  journal: "SECRET-JOURNAL-TEXT",
  note: "SECRET-CHARACTER-NOTE",
  service: "SECRET-SERVICE-NAME",
  price: "987.65",
  person: "SECRET-PERSON-NAME",
  memory: "SECRET-MEMORY-TEXT",
  listNote: "SECRET-LIST-NOTE",
  hiddenChar: "SECRET-HIDDEN-CHARACTER",
  watchDate: "2011-11-11",
  upload: "/api/uploads/123e4567-e89b-12d3-a456-426614174000.jpg",
  avatar: "/api/uploads/aaaaaaaa-e89b-12d3-a456-426614174000.png",
};

function seed() {
  const shown = createMedia({ type: "movie", metadata: { title: "Public Favourite Film", posterUrl: "https://image.tmdb.org/t/p/w500/fav.jpg" } });
  const reviewed = createMedia({ type: "movie", metadata: { title: "Reviewed Film" } });
  const privateOne = createMedia({ type: "movie", metadata: { title: "Private Film" } });
  const series = createMedia({
    type: "anime", metadata: { title: "Long Anime" },
    segments: [{ kind: "season" as const, label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 12, episodes: Array.from({ length: 12 }, (_, i) => ({ number: i + 1, title: null, airDate: null, overview: null, providerRef: null })) }],
  });
  const stamp = "2026-01-01T00:00:00.000Z";
  const rev = db.prepare(`INSERT INTO review (media_id, rating, body, status, watched_on, created_at, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(media_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, status = excluded.status, watched_on = excluded.watched_on`);
  rev.run(shown.id, 5, "", "completed", SECRET.watchDate, stamp, stamp);
  rev.run(reviewed.id, 4.5, "A review I chose to share.", "completed", SECRET.watchDate, stamp, stamp);
  rev.run(privateOne.id, 2, SECRET.privateReview, "completed", SECRET.watchDate, stamp, stamp);
  // Characters: one you've met (no titles → nothing to spoil), one beyond your progress.
  const visible = addCharacter({ name: "Visible Hero" });
  db.prepare(`UPDATE character SET note = ?, favorite = 1 WHERE id = ?`).run(SECRET.note, visible.id);
  const hidden = addCharacter({ name: SECRET.hiddenChar, mediaId: series.id, firstSort: 10 });
  db.prepare(`UPDATE character SET favorite = 1 WHERE id = ?`).run(hidden.id);
  // Other private records that must never leak.
  createJournalEntry({ title: "Private entry", body: SECRET.journal });
  const j = createJournalEntry({ title: "With photo", body: "x" });
  addJournalAttachment(j.id, SECRET.upload);
  createMemory({ title: SECRET.memory });
  db.prepare(`INSERT INTO person (name, created_at) VALUES (?, ?)`).run(SECRET.person, stamp);
  try {
    db.prepare(`INSERT INTO service (name, monthly_cost, created_at, updated_at) VALUES (?, ?, ?, ?)`).run(SECRET.service, Number(SECRET.price), stamp, stamp);
  } catch {
    /* service table shape differs: the scan below still checks the name never appears */
  }
  db.prepare(`INSERT INTO list (name, description, note, sort, created_at, updated_at) VALUES ('Comfort films', 'Films for rainy days', ?, 'manual', ?, ?)`).run(SECRET.listNote, stamp, stamp);
  const listId = db.prepare(`SELECT id FROM list WHERE name = 'Comfort films'`).pluck().get() as number;
  db.prepare(`INSERT INTO list_item (list_id, media_id, position, added_at) VALUES (?, ?, 0, ?)`).run(listId, shown.id, stamp);
  return { shown, reviewed, privateOne, series, visible, hidden, listId };
}

function scan(text: string) {
  for (const [k, v] of Object.entries(SECRET)) expect(text, `leaked ${k}`).not.toContain(v);
  expect(text).not.toMatch(/\/api\/(uploads|eco|poster)/);
  expect(text).not.toMatch(/"(id|uid|mediaId|entityId|media_id)"\s*:/);
}

describe("Entertainment Profile — privacy by projection", () => {
  it("is private by default; nothing reachable", () => {
    seed();
    expect(getOwnerProfile().visibility).toBe("private");
    expect(publicAccess()).toEqual({ ok: false, status: 404 });
    const { token } = createProfileLink("friends");
    expect(tokenAccess(token)).toEqual({ ok: false, status: 404 }); // links are dormant while private
  });

  it("projects only explicitly chosen fields; deep scan finds no private markers", () => {
    const s = seed();
    updateProfile({ displayName: "Cinephile", bio: "I like films.", accent: "mint", avatarUrl: SECRET.avatar, visibility: "public", confirm: true });
    setProfileItems("titles", [s.shown.id]);
    setProfileItems("characters", [s.visible.id, s.hidden.id]);
    setProfileItems("reviews", [s.reviewed.id]);
    setProfileItems("collections", [s.listId]);
    const p = publicProfileProjection("/u");
    const json = JSON.stringify(p);
    scan(json);
    expect(p.displayName).toBe("Cinephile");
    expect(p.accent).toBe(ACCENTS.find((a) => a.key === "mint")!.hex);
    expect(p.avatar).toMatch(/^\/u\/img\/avatar\?v=[0-9a-f]+$/);
    const titles = p.sections.find((x) => x.key === "titles")!;
    expect(titles).toMatchObject({ items: [{ title: "Public Favourite Film", kind: "Movie" }] });
    const chars = p.sections.find((x) => x.key === "characters") as { items: { name: string }[] };
    expect(chars.items.map((c) => c.name)).toEqual(["Visible Hero"]); // hidden character never shown
    const reviews = p.sections.find((x) => x.key === "reviews") as { items: { title: string; body: string | null }[] };
    expect(reviews.items).toEqual([expect.objectContaining({ title: "Reviewed Film", body: "A review I chose to share." })]);
    expect(json).not.toContain("Private Film");
    const coll = p.sections.find((x) => x.key === "collections") as { items: { name: string; description: string; count: number }[] };
    expect(coll.items[0]).toMatchObject({ name: "Comfort films", description: "Films for rainy days", count: 1 });
    // "Recently finished" (dates) is off by default.
    expect(p.sections.some((x) => x.key === "recent")).toBe(false);
    // The rendered page HTML is scanned the same way by the unauthenticated e2e (e2e/s5-profile.test.mjs).
  });

  it("only allowed keys exist on every object (structural allow-list)", () => {
    const s = seed();
    updateProfile({ displayName: "X", visibility: "public", confirm: true, sections: normalizeSections([...["titles", "franchises", "characters", "genres", "rankings", "achievements", "collections", "reviews", "awards", "stats", "dna", "recent"].map((key) => ({ key, visible: true }))]) });
    setProfileItems("titles", [s.shown.id]);
    setProfileItems("reviews", [s.reviewed.id]);
    const p = publicProfileProjection("/u");
    const ALLOWED = new Set(["displayName", "bio", "accent", "avatar", "banner", "sections", "key", "heading", "items", "title", "year", "kind", "image", "name", "from", "entries", "label", "completed", "description", "count", "images", "rating", "body", "spoilerHidden", "winners", "category", "winner", "value", "summary", "loves", "when"]);
    const walk = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (expect(ALLOWED.has(k), `unexpected key ${k}`).toBe(true), walk(x));
    };
    walk(p);
    // With "Recently finished" on, its dates are month precision.
    const recent = p.sections.find((x) => x.key === "recent") as { items: { when: string }[] };
    expect(recent.items[0].when).toMatch(/^[A-Z][a-z]+ \d{4}$/);
  });

  it("images: only the current avatar/banner and artwork of shown titles resolve", () => {
    const s = seed();
    updateProfile({ avatarUrl: SECRET.avatar, visibility: "public", confirm: true });
    setProfileItems("titles", [s.shown.id]);
    const pr = buildProjection("/u");
    expect(projectedImage("/u", "avatar", null)).toBe(SECRET.avatar);
    expect(projectedImage("/u", "banner", null)).toBeNull();
    const key = [...pr.images.keys()][0];
    expect(projectedImage("/u", "poster", key)).toBe("https://image.tmdb.org/t/p/w500/fav.jpg");
    const guess = crypto.createHash("sha256").update(SECRET.upload).digest("hex").slice(0, 20);
    expect(projectedImage("/u", "poster", guess)).toBeNull(); // a journal attachment is not in the projection
    expect(projectedImage("/u", "poster", "0".repeat(20))).toBeNull();
    setProfileItems("titles", []);
    expect(projectedImage("/u", "poster", key)).toBeNull(); // removed from the profile → gone
  });

  it("rejects non-upload avatar URLs and off-palette accents; making it reachable needs confirmation", () => {
    expect(() => updateProfile({ avatarUrl: "https://evil.example/a.png" })).toThrow(/Upload/);
    expect(() => updateProfile({ avatarUrl: "javascript:alert(1)" })).toThrow(/Upload/);
    expect(() => updateProfile({ accent: "#000000" })).toThrow(/accent/);
    expect(() => updateProfile({ visibility: "public" })).toThrow(/Confirm/);
    expect(updateProfile({ visibility: "public", confirm: true }).visibility).toBe("public");
    expect(updateProfile({ visibility: "private" }).visibility).toBe("private"); // going private never needs confirming
  });

  it("accent palette keeps contrast ≥ 7:1 on the dark background", () => {
    const lum = (hex: string) => {
      const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    for (const a of ACCENTS) expect((lum(a.hex) + 0.05) / (lum("#09090b") + 0.05)).toBeGreaterThanOrEqual(7);
  });

  it("section order and visibility: unknown keys dropped, new sections hidden", () => {
    const n = normalizeSections([{ key: "reviews", visible: true }, { key: "bogus", visible: true }, { key: "reviews", visible: false }]);
    expect(n[0]).toEqual({ key: "reviews", visible: true });
    expect(n.filter((x) => x.key === "reviews")).toHaveLength(1);
    expect(n.slice(1).every((x) => !x.visible)).toBe(true);
  });
});

describe("Unlisted links", () => {
  it("stores only the SHA-256 of a 32-byte token; revocation is immediate (410)", () => {
    seed();
    updateProfile({ visibility: "unlisted", confirm: true });
    const { token, path, link } = createProfileLink("For Sam");
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(path).toBe(`/p/${token}`);
    const row = db.prepare(`SELECT * FROM profile_link WHERE id = ?`).get(link.id) as Record<string, unknown>;
    expect(row.token_hash).toBe(hashToken(token));
    expect(JSON.stringify(db.prepare(`SELECT * FROM profile_link`).all())).not.toContain(token);
    expect(JSON.stringify(listProfileLinks())).not.toContain(token);
    expect(tokenAccess(token, db, { touch: true })).toEqual({ ok: true, mode: "unlisted" });
    expect(listProfileLinks()[0].lastViewedAt).toBeTruthy();
    expect(tokenAccess(token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"))).toEqual({ ok: false, status: 404 });
    expect(tokenAccess("short")).toEqual({ ok: false, status: 404 });
    expect(publicAccess()).toEqual({ ok: false, status: 404 }); // unlisted is not public
    revokeProfileLink(link.id);
    expect(tokenAccess(token)).toEqual({ ok: false, status: 410 });
    // Several labelled links; revoking one leaves the other working.
    const a = createProfileLink("A");
    const b = createProfileLink("B");
    revokeProfileLink(a.link.id);
    expect(tokenAccess(a.token).ok).toBe(false);
    expect(tokenAccess(b.token).ok).toBe(true);
    // Switching to private turns every link off.
    updateProfile({ visibility: "private" });
    expect(tokenAccess(b.token)).toEqual({ ok: false, status: 404 });
  });

  it("owner actions expose the token once, and profile.get never returns tokens", () => {
    const r = runAction("profile.link.create", { label: "x" }) as { token: string };
    const g = JSON.stringify(runAction("profile.get", {}));
    expect(g).not.toContain(r.token);
  });
});
