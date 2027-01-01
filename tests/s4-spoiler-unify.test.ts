import { beforeEach, describe, expect, it, vi } from "vitest";

// The media routes are wrapped in ownerApi (session + same-origin policy). Here the handlers are
// called directly, so the wrapper passes through and we inspect exactly what they would serialise.
vi.mock("server-only", () => ({}));
vi.mock("@/lib/guard", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/guard")>();
  return { ...orig, ownerApi: (fn: (req: Request, ctx: unknown) => unknown) => (req: Request, ctx: unknown) => fn(req, ctx) };
});

import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia, getMediaDetail } from "@/lib/repo/media";
import { addCharacter, getCharacter, isSpoilerFor, setFirstAppearance } from "@/lib/repo/eco/ratings";
import { setSettings } from "@/lib/repo/eco/prefs";
import { progressFor } from "@/lib/spoiler/shield";
import { charactersRevealed, episodeDetailsRevealed, isRevealed, positionsRevealed, rolesRevealed, roleRowsFor } from "@/lib/spoiler/guard";
import { redactSegmentsCounted, titleCharacters } from "@/lib/spoiler/titlePanels";
import { episodeRevealed, rangeReached, revealCtx } from "@/lib/s4/anime/reveal";
import { episodePage } from "@/lib/s4/anime/episodes";
import { addCredit, creditsFor } from "@/lib/s4/anime/meta";
import { characterVisibility as depthVisibility, resolveSubjects } from "@/lib/s4/depth/reveal";
import { characterLeaderboard, characterProfile, characterRating, listCharacterItems } from "@/lib/s4/depth/characters";
import { characterVisibility as searchVisibility } from "@/lib/s4/search/index";
import { visibleMask } from "@/lib/s4/memory/visibility";
import { induct, listHall } from "@/lib/s4/depth/hall";
import { candidates } from "@/lib/intel/arena/entities";
import { PATCH as patchEpisode } from "@/app/api/media/[id]/episodes/[episodeId]/route";
import { PUT as putStructure } from "@/app/api/media/[id]/structure/route";
import { POST as postBulk } from "@/app/api/media/[id]/episodes/bulk/route";
import { GET as getMedia } from "@/app/api/media/[id]/route";

let db: DB;
const NOW = "2026-06-01T10:00:00.000Z";
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

// ---- fictional fixtures ------------------------------------------------------------------------

type Ep = { number: number; title: string | null; airDate: string | null; overview: string | null; providerRef: null };
function show(n: number, opts: { air?: (i: number) => string | null; specials?: number; seasons?: number } = {}) {
  const eps = (k: number, base: number, air?: (i: number) => string | null): Ep[] =>
    Array.from({ length: k }, (_, i) => ({ number: i + 1, title: `Secret title ${base + i + 1}`, airDate: air ? air(base + i) : null, overview: `Secret plot ${base + i + 1}`, providerRef: null }));
  const seasons = opts.seasons ?? 1;
  const segments = [
    ...Array.from({ length: seasons }, (_, s) => ({ kind: "season" as const, label: `Season ${s + 1}`, seasonNumber: s + 1, courNumber: null, episodeCount: n, episodes: eps(n, s * n, opts.air) })),
    ...(opts.specials ? [{ kind: "ova" as const, label: "OVA", seasonNumber: null, courNumber: null, episodeCount: opts.specials, episodes: eps(opts.specials, 900) }] : []),
  ];
  const m = createMedia({ type: "anime", metadata: { title: "Fictional Orbit" }, segments } as Parameters<typeof createMedia>[0]);
  const rows = db.prepare(`SELECT e.id, s.kind, s.id AS sid FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY s.position, e.number`).all(m.id) as { id: number; kind: string; sid: number }[];
  return { id: m.id, eps: rows.filter((r) => r.kind === "season").map((r) => r.id), specials: rows.filter((r) => r.kind !== "season").map((r) => r.id), segs: [...new Set(rows.filter((r) => r.kind === "season").map((r) => r.sid))] };
}
const mark = (id: number, state: "watched" | "skipped" = "watched") =>
  db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(episode_id) DO UPDATE SET state = excluded.state`).run(id, state, NOW, NOW);
const complete = (id: number) => db.prepare(`INSERT INTO review (media_id, status, created_at, updated_at) VALUES (?, 'completed', ?, ?) ON CONFLICT(media_id) DO UPDATE SET status = 'completed'`).run(id, NOW, NOW);
function manga(n: number, continuity: string | null = null, mediaId?: number) {
  const id = mediaId ?? createMedia({ type: "manga", metadata: { title: "Fictional Scroll" } }).id;
  const ins = db.prepare(`INSERT INTO reading_unit (media_id, kind, number, sort_key, continuity, order_certain, created_at) VALUES (?, 'chapter', ?, ?, ?, 1, ?) RETURNING id`);
  return { id, ids: Array.from({ length: n }, (_, i) => (ins.get(id, String(i + 1), i + 1, continuity, NOW) as { id: number }).id) };
}
const read = (u: number) => db.prepare(`INSERT INTO reading_mark (unit_id, state, read_at, updated_at) VALUES (?, 'read', ?, ?)`).run(u, NOW, NOW);
const stateOf = (id: number) => (db.prepare(`SELECT state FROM episode_assessment WHERE episode_id = ?`).get(id) as { state: string } | undefined)?.state ?? "unwatched";

/**
 * Every spoiler surface over one title must agree with the guard:
 *  - position: guard isRevealed ⇔ anime episodeRevealed(…, watched=false) ⇔ anime rangeReached
 *  - own details: guard episodeDetailsRevealed ⇔ anime episodeRevealed ⇔ redactSegmentsCounted ⇔ episodePage
 * Returns the position mask and the details mask.
 */
function agree(s: { id: number; eps: number[] }) {
  const ctx = revealCtx(s.id);
  const position = s.eps.map((e) => isRevealed({ mediaId: s.id, episodeId: e }, { shield: true }));
  s.eps.forEach((e, i) => {
    expect(episodeRevealed(ctx, e, false), `anime position, episode ${i + 1}`).toBe(position[i]);
    expect(rangeReached(ctx, i + 1), `anime range, episode ${i + 1}`).toBe(position[i]);
  });
  const details = episodeDetailsRevealed(s.id, s.eps.map((e) => ({ id: e, state: stateOf(e) })), { shield: true });
  s.eps.forEach((e, i) => expect(episodeRevealed(ctx, e, stateOf(e) === "watched"), `anime details, episode ${i + 1}`).toBe(details[i]));
  const red = redactSegmentsCounted(s.id, getMediaDetail(s.id, db, { overview: true })!.segments).segments.flatMap((g) => g.episodes);
  s.eps.forEach((e, i) => expect(red.find((x) => x.id === e)!.title != null, `title page, episode ${i + 1}`).toBe(details[i]));
  const page = episodePage({ mediaId: s.id, pageSize: 200 } as Parameters<typeof episodePage>[0]).items;
  s.eps.forEach((e, i) => expect(page.find((x) => x.id === e)!.title != null, `episode page, episode ${i + 1}`).toBe(details[i]));
  return { position, details };
}

/** A character first seen at `episodeId` (structured) agrees across guard, ratings, depth, search and anime credits. */
function characterAgrees(mediaId: number, characterId: number) {
  const row = roleRowsFor([{ characterId, mediaId }]).get(`${characterId}:${mediaId}`)!;
  const guard = rolesRevealed([row], { shield: true })[0];
  expect(!isSpoilerFor(getCharacter(characterId), mediaId, progressFor([mediaId]).get(mediaId))).toBe(guard);
  expect(charactersRevealed([characterId], { shield: true }).get(characterId)).toBe(guard);
  expect(depthVisibility([characterId], db, true).get(characterId)!.visible).toBe(guard);
  expect(searchVisibility(db, [characterId], true).get(characterId)).toBe(guard);
  expect(titleCharacters(mediaId).shown.some((c) => c.id === characterId)).toBe(guard);
  return guard;
}

// ---- 1. the rule matrix ------------------------------------------------------------------------

describe("anime helpers and guard agree (one rule)", () => {
  it("unwatched: nothing is revealed", () => {
    const s = show(6);
    const { position, details } = agree(s);
    expect(position.every((x) => !x)).toBe(true);
    expect(details.every((x) => !x)).toBe(true);
  });

  it("partial progress: exactly the contiguous frontier", () => {
    const s = show(6);
    s.eps.slice(0, 3).forEach((e) => mark(e));
    const { position, details } = agree(s);
    expect(position).toEqual([true, true, true, false, false, false]);
    expect(details).toEqual(position);
  });

  it("out-of-order watching reveals only that episode's own details, never its position", () => {
    const s = show(6);
    [0, 1, 4].forEach((i) => mark(s.eps[i]));
    const { position, details } = agree(s);
    expect(position).toEqual([true, true, false, false, false, false]);
    expect(details).toEqual([true, true, false, false, true, false]);
    // A protagonist first seen at that out-of-order episode stays hidden.
    const hero = addCharacter({ name: "Fictional Lead Aster", mediaId: s.id, role: "protagonist" });
    setFirstAppearance(hero.id, s.id, { episodeId: s.eps[4] });
    expect(characterAgrees(s.id, hero.id)).toBe(false);
    // Skipping an episode out of order is not having seen it.
    mark(s.eps[5], "skipped");
    expect(agree(s).details[5]).toBe(false);
  });

  it("completed but still airing: future episodes stay hidden; not fully revealed", () => {
    const s = show(6, { air: (i) => (i < 4 ? `2020-01-0${i + 1}` : "2999-01-01") });
    s.eps.slice(0, 4).forEach((e) => mark(e));
    complete(s.id);
    expect(progressFor([s.id]).get(s.id)!.revealAll).toBe(false);
    const { position } = agree(s);
    expect(position).toEqual([true, true, true, true, false, false]);
    const unplaced = addCharacter({ name: "Fictional Drifter Quill", mediaId: s.id, role: "supporting" });
    expect(characterAgrees(s.id, unplaced.id)).toBe(false);
  });

  it("completed with gaps in your own ticks is not trusted; completed with no ticks trusts the status", () => {
    const s = show(6);
    mark(s.eps[0]);
    complete(s.id);
    const p = progressFor([s.id]).get(s.id)!;
    expect(p.completionUnverified).toBe(true);
    expect(agree(s).position).toEqual([true, false, false, false, false, false]);
    const t = show(4);
    complete(t.id);
    expect(progressFor([t.id]).get(t.id)!.revealAll).toBe(true);
    expect(agree(t).position.every(Boolean)).toBe(true);
  });

  it("alternate continuity: separate frontier; NULL, '' and 'main' are all the main one", () => {
    const m = manga(5);
    const alt = manga(3, "Mirror Route", m.id);
    m.ids.forEach(read);
    for (const c of [null, "", "main"]) expect(isRevealed({ mediaId: m.id, unitId: m.ids[4], continuity: c } as never, { shield: true })).toBe(true);
    expect(isRevealed({ mediaId: m.id, unitId: alt.ids[0] }, { shield: true })).toBe(false);
    const twin = addCharacter({ name: "Fictional Mirror Wren", mediaId: m.id, role: "protagonist" });
    setFirstAppearance(twin.id, m.id, { unitId: alt.ids[0], continuity: "Mirror Route" });
    expect(characterAgrees(m.id, twin.id)).toBe(false);
    // A legacy number in a non-main continuity can't be placed: hidden.
    expect(positionsRevealed([{ mediaId: m.id, sort: 1, continuity: "Mirror Route" }], { shield: true })[0]).toBe(false);
    read(alt.ids[0]);
    expect(characterAgrees(m.id, twin.id)).toBe(true);
    // The anime adaptation never inherits the manga's progress.
    const anime = show(3);
    expect(agree(anime).position.some(Boolean)).toBe(false);
  });

  it("missing positions: unplaceable references and missing records stay hidden", () => {
    const s = show(4, { specials: 1 });
    s.eps.forEach((e) => mark(e));
    complete(s.id);
    expect(progressFor([s.id]).get(s.id)!.revealAll).toBe(true);
    // A reference to an episode that no longer exists: hidden even on a fully revealed title.
    expect(isRevealed({ mediaId: s.id, episodeId: 999999 }, { shield: true })).toBe(false);
    // An unwatched special on a completed show: still hidden (anime and guard agree).
    const ctx = revealCtx(s.id);
    expect(isRevealed({ mediaId: s.id, episodeId: s.specials[0] }, { shield: true })).toBe(false);
    expect(episodeRevealed(ctx, s.specials[0], false)).toBe(false);
    // A legacy number past the known episodes on an unfinished title.
    const t = show(3);
    t.eps.forEach((e) => mark(e));
    expect(rolesRevealed([{ media_id: t.id, first_sort: 9 }], { shield: true })[0]).toBe(false);
    // No position at all on an unfinished title.
    expect(positionsRevealed([{ mediaId: t.id }], { shield: true })[0]).toBe(false);
  });

  it("uncertain first appearances wait longer (approximate +1, unknown until fully revealed, season-only = whole season)", () => {
    const s = show(4, { seasons: 2 });
    s.eps.slice(0, 3).forEach((e) => mark(e));
    const c = addCharacter({ name: "Fictional Vague Thorn", mediaId: s.id, role: "supporting" });
    setFirstAppearance(c.id, s.id, { episodeId: s.eps[2], certainty: "approximate" });
    expect(characterAgrees(s.id, c.id)).toBe(false);
    mark(s.eps[3]);
    expect(characterAgrees(s.id, c.id)).toBe(true);
    setFirstAppearance(c.id, s.id, { episodeId: s.eps[0], certainty: "unknown" });
    expect(characterAgrees(s.id, c.id)).toBe(false);
    // "Somewhere in season 2": only once all of season 2 is watched.
    setFirstAppearance(c.id, s.id, { segmentId: s.segs[1] });
    s.eps.slice(4, 7).forEach((e) => mark(e));
    expect(characterAgrees(s.id, c.id)).toBe(false);
    mark(s.eps[7]);
    expect(characterAgrees(s.id, c.id)).toBe(true);
  });

  it("protagonists are not automatically safe: a later first appearance hides them everywhere", () => {
    const s = show(6);
    s.eps.slice(0, 3).forEach((e) => mark(e));
    const hero = addCharacter({ name: "Fictional Late Hero Corvin", mediaId: s.id, role: "protagonist" });
    setFirstAppearance(hero.id, s.id, { episodeId: s.eps[4] });
    addCredit({ mediaId: s.id, person: "Fictional Voice Actor", role: "voice", characterId: hero.id });
    expect(characterAgrees(s.id, hero.id)).toBe(false);
    expect(JSON.stringify(creditsFor(s.id))).not.toContain("Corvin");
    expect(creditsFor(s.id).hiddenVoices).toBe(1);
    const moment = visibleMask([{ mediaId: s.id, episodeId: s.eps[4], spoiler: "auto" }], db, { shield: true })[0];
    expect(moment).toBe(false);
    s.eps.slice(3, 5).forEach((e) => mark(e));
    expect(characterAgrees(s.id, hero.id)).toBe(true);
    expect(JSON.stringify(creditsFor(s.id))).toContain("Corvin");
  });
});

// ---- 2. /characters and friends: hidden cards are opaque -----------------------------------------

describe("hidden characters carry no identifying data", () => {
  function setup() {
    const s = show(6);
    mark(s.eps[0]);
    const seen = addCharacter({ name: "Fictional Seen Pell", mediaId: s.id, role: "supporting" });
    setFirstAppearance(seen.id, s.id, { episodeId: s.eps[0] });
    const secret = addCharacter({ name: "Fictional Secret Vesper", mediaId: s.id, role: "antagonist", imageUrl: "https://example.test/vesper.png", description: "Is secretly the narrator" });
    setFirstAppearance(secret.id, s.id, { episodeId: s.eps[5] });
    db.prepare(`UPDATE character SET rating = 4.5 WHERE id = ?`).run(seen.id);
    const uid = (db.prepare(`SELECT uid FROM character WHERE id = ?`).get(secret.id) as { uid: string | null } | undefined)?.uid ?? null;
    return { s, seen, secret, uid };
  }
  const leaks = (json: string, uid: string | null) => {
    expect(json).not.toContain("Vesper");
    expect(json).not.toContain("vesper.png");
    expect(json).not.toContain("narrator");
    if (uid) expect(json).not.toContain(uid);
  };

  it("/characters list: hidden ones are only a count", () => {
    const { secret, uid } = setup();
    const list = listCharacterItems({});
    expect(list.hidden).toBe(1);
    expect(list.items.map((i) => i.name)).toEqual(["Fictional Seen Pell"]);
    leaks(JSON.stringify(list), uid);
    expect(list.items.some((i) => i.id === secret.id)).toBe(false);
    // A role filter can't probe for a hidden antagonist.
    expect(listCharacterItems({ role: "antagonist" }).items).toEqual([]);
  });

  it("/characters/[id]: a hidden profile has no name, id, rating, role, image or link", () => {
    const { secret, uid } = setup();
    db.prepare(`UPDATE character SET note = '' WHERE id = ?`).run(secret.id);
    const p = characterProfile(secret.id);
    expect(p.hidden).toBe(true);
    expect(Object.keys(p).sort()).toEqual(["hidden", "titles"]);
    leaks(JSON.stringify(p), uid);
    expect(JSON.stringify(p)).not.toMatch(/antagonist|rating|"id"/); // hidden profile: titles only
  });

  it("a visible character's role and voice on a title you haven't reached are withheld", () => {
    const s = show(4);
    const sequel = show(4);
    s.eps.forEach((e) => mark(e));
    const c = addCharacter({ name: "Fictional Two Faced Ilse", mediaId: s.id, role: "supporting" });
    setFirstAppearance(c.id, s.id, { episodeId: s.eps[0] });
    db.prepare(`INSERT INTO character_role (character_id, media_id, role, first_sort) VALUES (?, ?, 'antagonist', 3)`).run(c.id, sequel.id);
    addCredit({ mediaId: sequel.id, person: "Fictional Sequel Voice", role: "voice", characterId: c.id });
    const p = characterProfile(c.id);
    if (p.hidden) throw new Error("should be visible");
    expect(p.appearances.find((a) => a.mediaId === sequel.id)!.role).toBeNull();
    expect(JSON.stringify(p)).not.toContain(`"role":"antagonist"`);
    expect(JSON.stringify(p)).not.toContain("Fictional Sequel Voice");
    expect(listCharacterItems({ role: "antagonist" }).items).toEqual([]);
    characterRating(c.id, 4);
    expect(characterLeaderboard("antagonists")).toEqual([]);
    expect(characterLeaderboard("all").map((r) => r.name)).toEqual(["Fictional Two Faced Ilse"]);
  });

  it("subject cards (Compare, Hall of Fame, Awards, Arena): withheld cards are opaque placeholders", () => {
    const { secret, uid } = setup();
    const [card] = resolveSubjects([{ subject: "character", id: secret.id }]);
    expect(card).toEqual({ subject: "character", id: 0, title: "Hidden character", subtitle: null, imageUrl: null, href: null, mediaType: null, withheld: true });
    induct({ category: "Characters", subject: "character", subjectId: secret.id, note: "Vesper betrays everyone" });
    const hall = listHall();
    const e = hall.categories[0].entries[0];
    expect(e.card.withheld).toBe(true);
    expect(e.note).toBe("");
    leaks(JSON.stringify(hall), uid);
    expect(e.card.id).toBe(0);
    const arena = candidates(db, "character", "all");
    leaks(JSON.stringify(arena), uid);
    for (const k of ["lore", "moment", "story_part"] as const) expect(JSON.stringify(candidates(db, k, "all"))).not.toContain("Vesper");
  });

  it("the explicit reveal (?spoilers=1 on the page) is the only way in", () => {
    const { secret } = setup();
    expect(listCharacterItems({ reveal: true }).items.map((i) => i.id)).toContain(secret.id);
    const p = characterProfile(secret.id, { reveal: true });
    expect(p.hidden).toBe(false);
  });
});

// ---- 3. structure save and single-episode PATCH responses ----------------------------------------

describe("episode/structure write responses are redacted", () => {
  const json = (url: string, method: string, body?: unknown) =>
    new Request(url, { method, headers: { "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const ctx = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });

  it("single-episode PATCH omits the title/overview it withholds (e.g. marking an episode unwatched)", async () => {
    const s = show(4);
    mark(s.eps[0]);
    mark(s.eps[3]); // watched out of order: its own title is shown
    const url = `http://local.test/api/media/${s.id}/episodes/${s.eps[3]}`;
    const r = (await patchEpisode(json(url, "PATCH", { state: "unwatched" }), ctx({ id: String(s.id), episodeId: String(s.eps[3]) }))) as unknown as { episode: { title: string | null; overview: string | null }; withheld: boolean };
    expect(r.withheld).toBe(true);
    expect(r.episode.title).toBeNull();
    expect(JSON.stringify(r)).not.toMatch(/Secret (title|plot) 4/);
    // Rating a watched one keeps it.
    const ok = (await patchEpisode(json(`http://local.test/api/media/${s.id}/episodes/${s.eps[0]}`, "PATCH", { rating: 4 }), ctx({ id: String(s.id), episodeId: String(s.eps[0]) }))) as unknown as { episode: { title: string | null } };
    expect(ok.episode.title).toBe("Secret title 1");
    // Explicit reveal parameter: the editor sees what it edits.
    const rev = (await patchEpisode(json(`${url}?spoilers=1`, "PATCH", { title: "Secret title 4 (edited)" }), ctx({ id: String(s.id), episodeId: String(s.eps[3]) }))) as unknown as { episode: { title: string | null } };
    expect(rev.episode.title).toBe("Secret title 4 (edited)");
  });

  it("structure save returns redacted segments with a count; ?spoilers=1 returns them whole", async () => {
    const s = show(5);
    mark(s.eps[0]);
    const d = getMediaDetail(s.id)!;
    const body = { version: d.version, segments: d.segments.map((g) => ({ id: g.id, kind: g.kind, label: g.label, seasonNumber: g.seasonNumber, courNumber: g.courNumber, episodeCount: g.episodes.length, provider: null, providerRef: null })) };
    const r = (await putStructure(json(`http://local.test/api/media/${s.id}/structure`, "PUT", body), ctx({ id: String(s.id) }))) as unknown as { segments: { episodes: { title: string | null }[] }[]; version: number; hiddenEpisodes: number };
    expect(r.hiddenEpisodes).toBe(4);
    expect(r.segments[0].episodes.map((e) => e.title)).toEqual(["Secret title 1", null, null, null, null]);
    expect(JSON.stringify(r)).not.toMatch(/Secret (title|plot) [2-5]/);
    const r2 = (await putStructure(json(`http://local.test/api/media/${s.id}/structure?spoilers=1`, "PUT", { ...body, version: r.version }), ctx({ id: String(s.id) }))) as unknown as { segments: { episodes: { title: string | null }[] }[] };
    expect(r2.segments[0].episodes[4].title).toBe("Secret title 5");
  });

  it("bulk and GET use the same redaction", async () => {
    const s = show(4);
    const b = (await postBulk(json(`http://local.test/api/media/${s.id}/episodes/bulk`, "POST", { episodeIds: [s.eps[0]], action: "watched" }), ctx({ id: String(s.id) }))) as unknown as { segments: { episodes: { title: string | null }[] }[]; hiddenEpisodes: number };
    expect(b.segments[0].episodes.map((e) => e.title)).toEqual(["Secret title 1", null, null, null]);
    expect(b.hiddenEpisodes).toBe(3);
    const g = (await getMedia(json(`http://local.test/api/media/${s.id}`, "GET"), ctx({ id: String(s.id) }))) as unknown as { media: unknown };
    expect(JSON.stringify(g)).not.toMatch(/Secret (title|plot) [2-4]/);
    // Shield off in settings: everything, as before.
    setSettings({ spoilerShield: false });
    const all = (await getMedia(json(`http://local.test/api/media/${s.id}`, "GET"), ctx({ id: String(s.id) }))) as unknown as { media: unknown };
    expect(JSON.stringify(all)).toContain("Secret title 4");
  });
});
