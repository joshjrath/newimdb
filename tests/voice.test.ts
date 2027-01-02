import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { analyze, parseRating, sentimentOf, suggestedScore } from "@/lib/voice/analyze";
import { approveAllEligible, createVoiceNote, decide, deleteVoiceNote, getVoiceNote, listVoiceNotes, updateVoiceNote, voiceAudioFile } from "@/lib/voice/notes";

let db: DB;
let dir: string;
const prevData = process.env.DATA_DIR;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-"));
  process.env.DATA_DIR = dir;
  db = openDatabase(":memory:");
  setDbForTests(db);
});
afterEach(() => {
  if (prevData === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = prevData;
  fs.rmSync(dir, { recursive: true, force: true });
});

function show(title: string, seasons: number[], type: "tv" | "anime" = "tv") {
  const m = createMedia({
    type,
    metadata: { title },
    segments: seasons.map((n, i) => ({ kind: "season" as const, label: `Season ${i + 1}`, seasonNumber: i + 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, k) => ({ number: k + 1, title: null, airDate: null, overview: null, providerRef: null })) })),
  });
  return m.id;
}
const film = (title: string, review: Record<string, unknown> = {}) => createMedia({ type: "movie", metadata: { title }, review: review as never }).id;
const watched = (mediaId: number) => (db.prepare(`SELECT COUNT(*) n FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND a.state = 'watched'`).get(mediaId) as { n: number }).n;
const review = (mediaId: number) => db.prepare(`SELECT rating, status, body FROM review WHERE media_id = ?`).get(mediaId) as { rating: number | null; status: string | null; body: string };
const ctx = { mode: "note" as const, day: "2027-01-02" };

describe("ratings are kept exactly as said", () => {
  it("maps exact values and refuses to round inexact ones", () => {
    expect(parseRating("I'd give it a 9 out of 10")).toMatchObject({ value: 9, scale: 10, stars: 4.5 });
    expect(parseRating("four and a half stars")).toMatchObject({ stars: 4.5, scale: 5 });
    const r = parseRating("honestly an 8.5 overall")!;
    expect(r).toMatchObject({ value: 8.5, scale: 10, stars: null });
    expect(r.choices).toEqual([4, 4.5]);
    const vague = parseRating("I'd rate it a 4")!;
    expect(vague.scale).toBeNull();
    expect(vague.stars).toBeNull();
    expect(parseRating("it was pretty good")).toBeNull();
    expect(parseRating("12 out of 10")).toBeNull();
  });
  it("only suggests scores for clear wording, and negation flips praise", () => {
    expect(suggestedScore(sentimentOf("the animation was incredible"))).toBe(4.5);
    expect(suggestedScore(sentimentOf("the pacing was not great"))).toBe(2);
    expect(suggestedScore(sentimentOf("the story happened"))).toBeNull();
    expect(sentimentOf("the ending was not bad").sentiment).toBe("positive");
  });
});

describe("analysis", () => {
  it("resolves stated progress to real episodes and never invents missing ones", () => {
    const id = show("Severance", [9, 10]);
    const a = analyze(db, "I finished season two of Severance. Also watched episodes 3 through 5 of season 1 of Severance. And finished season 4 of Severance.", ctx);
    const eps = a.suggestions.filter((s) => s.kind === "progress.episodes");
    expect(eps).toHaveLength(2);
    expect((eps[0].data.episodeIds as number[]).length).toBe(10);
    expect((eps[1].data.episodeIds as number[]).length).toBe(3);
    expect(eps.every((s) => s.certainty === "stated" && s.eligible && s.mediaId === id)).toBe(true);
    expect(a.unresolved.some((u) => /no season 4/.test(u.why))).toBe(true);
  });

  it("keeps an inexact rating for you to choose and labels criterion scores as suggestions", () => {
    const id = film("Arrival");
    const a = analyze(db, "Arrival was a masterpiece. The sound design was incredible but the pacing dragged in the middle. Honestly an 8.5 overall.", { ...ctx, mode: "review" });
    const rating = a.suggestions.find((s) => s.kind === "rating.overall")!;
    expect(rating.mediaId).toBe(id);
    expect(rating.eligible).toBe(false);
    expect(rating.data).toMatchObject({ spoken: "an 8.5 overall", stars: null, choices: [4, 4.5] });
    const crit = a.suggestions.find((s) => s.kind === "criteria.scores")!;
    expect(crit.certainty).toBe("suggested");
    expect(crit.eligible).toBe(false);
    const items = crit.data.items as { criterion: string; suggested: number; sentiment: string }[];
    expect(items.find((i) => i.criterion === "sound")).toMatchObject({ sentiment: "positive", suggested: 4.5 });
    expect(items.find((i) => i.criterion === "pacing")).toMatchObject({ sentiment: "negative" });
    // Your sentences are kept verbatim; a negative one stays a weakness.
    expect(a.review!.weaknesses.join(" ")).toContain("the pacing dragged in the middle");
    expect(a.review!.strengths.join(" ")).toContain("The sound design was incredible");
  });

  it("uses the page's title for 'this' and never adds a mentioned title to the list on its own", () => {
    const id = film("Dune");
    film("Blade Runner");
    const a = analyze(db, "Just finished this movie. Blade Runner is similar I think. Recommend me something like it but shorter.", { ...ctx, mediaId: id });
    expect(a.suggestions.find((s) => s.kind === "status.set")).toMatchObject({ mediaId: id, data: { status: "completed" } });
    expect(a.suggestions.some((s) => s.kind === "watchlist.add")).toBe(false);
    expect(a.suggestions.find((s) => s.kind === "recommend.ask")?.eligible).toBe(false);
  });

  it("flags titles with the same name as unresolved and keeps them out of approve-all", () => {
    film("Dune");
    show("Dune", [6]);
    const a = analyze(db, "I dropped Dune.", ctx);
    expect(a.unresolved.some((u) => u.choices && u.choices.length === 2)).toBe(true);
    expect(a.suggestions.filter((s) => s.kind === "status.set").every((s) => !s.eligible)).toBe(true);
  });

  it("keeps theories as theories and hours exactly as said", () => {
    const id = createMedia({ type: "game", metadata: { title: "Elden Ring" } }).id;
    const a = analyze(db, "Played Elden Ring for 2 hours. My theory is the lore connects the two endings.", ctx);
    expect(a.suggestions.find((s) => s.kind === "session.log")).toMatchObject({ mediaId: id, data: { durationMin: 120 }, eligible: true });
    expect(a.suggestions.find((s) => s.kind === "lore.note")).toMatchObject({ data: { kind: "theory", verification: "theory" } });
    const approx = analyze(db, "Played Elden Ring for about 3 hours.", ctx).suggestions.find((s) => s.kind === "session.log")!;
    expect(approx.eligible).toBe(false);
  });
});

describe("voice notes", () => {
  it("applies approved updates once, through the normal write paths", () => {
    const id = show("Andor", [12]);
    const n = createVoiceNote({ transcript: "Watched episodes 1 through 4 of Andor. Rated it 9 out of 10.", contextPath: null });
    expect(n.media).toBeNull();
    const ep = n.analysis.suggestions.find((s) => s.kind === "progress.episodes")!;
    const rate = n.analysis.suggestions.find((s) => s.kind === "rating.overall")!;
    const r = approveAllEligible(n.id);
    expect(r.applied).toBe(1); // ratings are never in approve-all
    expect(watched(id)).toBe(4);
    expect(review(id).rating).toBeNull();
    decide(n.id, rate.id, "apply");
    expect(review(id).rating).toBe(4.5);
    // Approving again changes nothing.
    decide(n.id, ep.id, "apply");
    expect(watched(id)).toBe(4);
    expect(getVoiceNote(n.id)!.decisions[ep.id].status).toBe("applied");
  });

  it("requires choosing an inexact rating and appends review text without replacing yours", () => {
    const id = film("Heat", { body: "My original notes." });
    const n = createVoiceNote({ transcript: "Heat had great characters but the ending felt rushed. An 8.5 overall.", mode: "review", contextPath: `/watch/movies/${id}-heat` });
    expect(n.media?.id).toBe(id);
    const rate = n.analysis.suggestions.find((s) => s.kind === "rating.overall")!;
    expect(() => decide(n.id, rate.id, "apply")).toThrow(/Choose/);
    decide(n.id, rate.id, "apply", { stars: 4 });
    expect(review(id).rating).toBe(4);
    const text = n.analysis.suggestions.find((s) => s.kind === "review.text")!;
    decide(n.id, text.id, "apply");
    decide(n.id, text.id, "apply");
    const body = review(id).body;
    expect(body.startsWith("My original notes.")).toBe(true);
    expect(body).toContain("the ending felt rushed");
    expect(body.match(/Voice review/g)).toHaveLength(1);
  });

  it("saves only the criterion scores you keep", () => {
    const id = film("Whiplash");
    const n = createVoiceNote({ transcript: "Whiplash: the sound was phenomenal and the story was gripping.", contextPath: null });
    const c = n.analysis.suggestions.find((s) => s.kind === "criteria.scores")!;
    decide(n.id, c.id, "apply", { scores: { sound: 5, story: null } });
    const rows = db.prepare(`SELECT criterion, score FROM criterion_score WHERE media_id = ?`).all(id);
    expect(rows).toEqual([{ criterion: "sound", score: 5 }]);
  });

  it("searches, edits and deletes including kept audio", () => {
    film("Past Lives");
    const n = createVoiceNote({ transcript: "Past Lives made me think about my grandparents.", audio: { data: Buffer.from("fake-webm"), mime: "audio/webm;codecs=opus" } });
    expect(n.audio).not.toBeNull();
    const f = voiceAudioFile(n.id)!;
    expect(fs.existsSync(f.file)).toBe(true);
    expect(db.prepare(`SELECT audio_url FROM voice_note WHERE id = ?`).get(n.id)).toMatchObject({ audio_url: expect.stringMatching(/^\/api\/uploads\/voice-/) });
    expect(listVoiceNotes({ q: "grandparents" }).total).toBe(1);
    expect(listVoiceNotes({ q: "nothing-like-this" }).total).toBe(0);
    const e = updateVoiceNote({ id: n.id, transcript: "Past Lives made me think about my grandmother." });
    expect(e.transcriptSource).toBe("edited");
    deleteVoiceNote(n.id);
    expect(getVoiceNote(n.id)).toBeNull();
    expect(fs.existsSync(f.file)).toBe(false);
  });

  it("refuses an empty recording and unsupported audio", () => {
    expect(() => createVoiceNote({ transcript: "   " })).toThrow();
    expect(() => createVoiceNote({ transcript: "hi", audio: { data: Buffer.from("x"), mime: "video/mp4" } })).toThrow(/format/);
  });
});

describe("privacy", () => {
  it("the Ecosystem Bridge never reads voice notes", () => {
    const dirs = ["src/lib/s5/bridge", "src/lib/s4/bridge"].filter((d) => fs.existsSync(d));
    for (const d of dirs) for (const f of fs.readdirSync(d)) {
      const src = fs.readFileSync(path.join(d, f), "utf8");
      expect(src.includes("voice_note"), `${d}/${f}`).toBe(false);
    }
  });
});

describe("compound statements", () => {
  it("keeps each statement with its own season, and comparisons aren't reviews", () => {
    const id = show("Starfall Tides", [8, 8]);
    film("Glass Harbor");
    const a = analyze(db, "Finished season one of Starfall Tides and watched episodes 1 through 3 of season 2. Recommend me something like Glass Harbor but shorter. My theory is the keeper is the narrator.", ctx);
    const eps = a.suggestions.filter((s) => s.kind === "progress.episodes" && s.mediaId === id);
    expect(eps.map((s) => (s.data.episodeIds as number[]).length)).toEqual([8, 3]);
    expect(eps[1].label).toContain("Season 2");
    expect(a.suggestions.some((s) => s.kind === "review.text")).toBe(false);
    expect(a.suggestions.find((s) => s.kind === "lore.note")?.data).toMatchObject({ kind: "theory" });
  });
});
