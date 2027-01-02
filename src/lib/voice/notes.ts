import fs from "node:fs";
import path from "node:path";
import { dataSubdir, getDb, nowIso, type DB } from "../db";
import { RepoError } from "../errors";
import { newUid } from "../repo/eco/util";
import { audit } from "../repo/audit";
import { getMediaDetail, setAssessment, updateMedia } from "../repo/media";
import { markUnits } from "../repo/eco/units";
import { logSession } from "../repo/eco/sessions";
import { enqueue, type Lane } from "../repo/eco/queue";
import { captureRate, captureWatchlist } from "../s4/track/capture";
import { setSubjectScores } from "../s4/depth/lab";
import { createWikiNote } from "../s4/memory/wiki";
import { createMemory } from "../s4/memory/memories";
import { createJournalEntry } from "../s5/journal/entries";
import { activePointer } from "../domain/progress";
import { mediaHref } from "../domain/links";
import type { MediaType } from "../domain/types";
import { analyze, ASPECTS, type Analysis, type ReviewSections, type Suggestion } from "./analyze";

/**
 * Voice notes. Recording is always deliberate (you press the button; nothing listens otherwise).
 * A note keeps your transcript, optionally the audio (only if you chose to keep it), and which
 * suggestions you approved or dismissed. Approving goes through the same code as editing by hand,
 * so the usual checks apply; nothing is ever applied without your approval, and applying twice
 * does nothing the second time. Voice notes are private: they are never sent over the Ecosystem Bridge.
 */

export type VoiceMode = "note" | "review" | "recap";
export interface Decision { status: "applied" | "dismissed"; at: string; message: string; href?: string }
export interface VoiceNote {
  id: number;
  uid: string;
  mode: VoiceMode;
  transcript: string;
  transcriptSource: "device" | "typed" | "edited";
  summary: string;
  durationMs: number | null;
  language: string | null;
  contextPath: string | null;
  media: { id: number; title: string; type: MediaType; href: string; posterUrl: string | null } | null;
  spoiler: boolean;
  audio: { url: string; mime: string; bytes: number } | null;
  analysis: Analysis;
  decisions: Record<string, Decision>;
  recordedAt: string;
  createdAt: string;
  updatedAt: string;
}
export interface VoiceSummaryRow { id: number; uid: string; mode: VoiceMode; excerpt: string; summary: string; recordedAt: string; durationMs: number | null; hasAudio: boolean; titles: { id: number; title: string }[]; pending: number; applied: number }

interface Row { id: number; uid: string; mode: VoiceMode; transcript: string; transcript_source: VoiceNote["transcriptSource"]; summary: string; duration_ms: number | null; language: string | null; context_path: string | null; media_id: number | null; spoiler: number; audio_url: string | null; audio_mime: string | null; audio_bytes: number | null; analysis: string; decisions: string; recorded_at: string; created_at: string; updated_at: string }

const MAX_TRANSCRIPT = 50_000;
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const AUDIO_TYPES: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-m4a": "m4a", "audio/aac": "aac" };
const parse = <T>(s: string, fallback: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};
const today = (iso: string) => iso.slice(0, 10);

/** The title a page is about (/watch/<category>/<id>-<slug>), if any. */
export function mediaFromPath(db: DB, p: string | null | undefined): number | null {
  const m = p ? /^\/watch\/[a-z-]+\/(\d+)(?:-|$|\/|\?)/.exec(p) : null;
  if (!m) return null;
  const id = Number(m[1]);
  return db.prepare(`SELECT 1 FROM media WHERE id = ?`).get(id) ? id : null;
}

/** Is this title unfinished? (Used to offer a spoiler warning.) */
export function unfinished(db: DB, mediaId: number | null): boolean {
  if (!mediaId) return false;
  const st = (db.prepare(`SELECT status FROM review WHERE media_id = ?`).get(mediaId) as { status: string | null } | undefined)?.status ?? null;
  return st !== "completed";
}

function view(db: DB, r: Row): VoiceNote {
  const m = r.media_id ? (db.prepare(`SELECT id, title, type, poster_url FROM media WHERE id = ?`).get(r.media_id) as { id: number; title: string; type: MediaType; poster_url: string | null } | undefined) : undefined;
  return {
    id: r.id, uid: r.uid, mode: r.mode, transcript: r.transcript, transcriptSource: r.transcript_source, summary: r.summary, durationMs: r.duration_ms, language: r.language, contextPath: r.context_path,
    media: m ? { id: m.id, title: m.title, type: m.type, href: mediaHref(m), posterUrl: m.poster_url } : null,
    spoiler: Boolean(r.spoiler), audio: r.audio_url ? { url: `/api/voice/${r.id}/audio`, mime: r.audio_mime ?? "audio/webm", bytes: r.audio_bytes ?? 0 } : null,
    analysis: parse<Analysis>(r.analysis, { version: 1, summary: [], media: [], suggestions: [], unresolved: [], review: null }), decisions: parse(r.decisions, {}),
    recordedAt: r.recorded_at, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function relink(db: DB, id: number, a: Analysis, contextMedia: number | null) {
  db.prepare(`DELETE FROM voice_note_link WHERE note_id = ?`).run(id);
  const ins = db.prepare(`INSERT OR IGNORE INTO voice_note_link (note_id, media_id) VALUES (?,?)`);
  for (const m of a.media) ins.run(id, m.mediaId);
  if (contextMedia) ins.run(id, contextMedia);
}

export interface CreateVoiceInput {
  transcript: string;
  transcriptSource?: "device" | "typed";
  mode?: VoiceMode;
  durationMs?: number | null;
  language?: string | null;
  contextPath?: string | null;
  spoiler?: boolean;
  recordedAt?: string | null;
  audio?: { data: Buffer; mime: string } | null;
}

export function createVoiceNote(a: CreateVoiceInput, db: DB = getDb()): VoiceNote {
  const transcript = (a.transcript ?? "").slice(0, MAX_TRANSCRIPT).trim();
  if (!transcript && !a.audio) throw new RepoError("invalid", "Nothing was recorded: there's no transcript or audio.");
  const mode: VoiceMode = a.mode && ["note", "review", "recap"].includes(a.mode) ? a.mode : "note";
  const at = nowIso();
  const recordedAt = a.recordedAt && !Number.isNaN(Date.parse(a.recordedAt)) && Date.parse(a.recordedAt) <= Date.now() + 60_000 ? new Date(a.recordedAt).toISOString() : at;
  const mediaId = mediaFromPath(db, a.contextPath);
  const uid = newUid();
  let audioUrl: string | null = null, audioMime: string | null = null, audioBytes: number | null = null;
  if (a.audio) {
    const mime = a.audio.mime.split(";")[0].trim().toLowerCase();
    const ext = AUDIO_TYPES[mime];
    if (!ext) throw new RepoError("invalid", "That audio format isn't supported.");
    if (a.audio.data.length > MAX_AUDIO_BYTES) throw new RepoError("invalid", "The recording is too long to keep (25 MB at most). The transcript is kept.");
    const name = `voice-${uid}.${ext}`;
    fs.writeFileSync(path.join(dataSubdir("uploads"), name), a.audio.data, { mode: 0o600 });
    // The upload path form means full backups, inventories and restore tests include the audio.
    audioUrl = `/api/uploads/${name}`;
    audioMime = mime;
    audioBytes = a.audio.data.length;
  }
  const analysis = analyze(db, transcript, { mode, mediaId, day: today(recordedAt) });
  const id = db.transaction(() => {
    const r = db
      .prepare(`INSERT INTO voice_note (uid, mode, transcript, transcript_source, summary, duration_ms, language, context_path, media_id, spoiler, audio_url, audio_mime, audio_bytes, analysis, decisions, recorded_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'{}',?,?,?) RETURNING id`)
      .get(uid, mode, transcript, a.transcriptSource === "typed" ? "typed" : "device", analysis.summary.join(" "), a.durationMs != null ? Math.max(0, Math.round(a.durationMs)) : null, a.language?.slice(0, 20) ?? null, a.contextPath?.slice(0, 300) ?? null, mediaId, a.spoiler ? 1 : 0, audioUrl, audioMime, audioBytes, JSON.stringify(analysis), recordedAt, at, at) as { id: number };
    relink(db, r.id, analysis, mediaId);
    audit(db, "voice_note_create", "voice_note", r.id, { mode, audio: Boolean(audioUrl), titles: analysis.media.length });
    return r.id;
  })();
  return getVoiceNote(id, db)!;
}

export function getVoiceNote(id: number, db: DB = getDb()): VoiceNote | null {
  const r = db.prepare(`SELECT * FROM voice_note WHERE id = ?`).get(id) as Row | undefined;
  return r ? view(db, r) : null;
}

/** Edit the transcript (or spoiler flag / title). The analysis is redone; decisions already made are kept. */
export function updateVoiceNote(p: { id: number; transcript?: string; spoiler?: boolean; mode?: VoiceMode; mediaId?: number | null }, db: DB = getDb()): VoiceNote {
  const r = db.prepare(`SELECT * FROM voice_note WHERE id = ?`).get(p.id) as Row | undefined;
  if (!r) throw new RepoError("not_found", "That recording no longer exists.");
  const transcript = p.transcript !== undefined ? p.transcript.slice(0, MAX_TRANSCRIPT).trim() : r.transcript;
  const mode = p.mode ?? r.mode;
  let mediaId = r.media_id;
  if (p.mediaId !== undefined) {
    if (p.mediaId != null && !db.prepare(`SELECT 1 FROM media WHERE id = ?`).get(p.mediaId)) throw new RepoError("invalid", "That title isn't in your library.");
    mediaId = p.mediaId;
  }
  const changedText = transcript !== r.transcript || mode !== r.mode || mediaId !== r.media_id;
  const analysis = changedText ? analyze(db, transcript, { mode, mediaId, day: today(r.recorded_at) }) : parse<Analysis>(r.analysis, analyze(db, transcript, { mode, mediaId, day: today(r.recorded_at) }));
  const at = nowIso();
  db.transaction(() => {
    db.prepare(`UPDATE voice_note SET transcript = ?, transcript_source = ?, mode = ?, media_id = ?, summary = ?, spoiler = ?, analysis = ?, updated_at = ? WHERE id = ?`).run(
      transcript, transcript !== r.transcript ? "edited" : r.transcript_source, mode, mediaId, analysis.summary.join(" "), p.spoiler !== undefined ? (p.spoiler ? 1 : 0) : r.spoiler, JSON.stringify(analysis), at, p.id,
    );
    relink(db, p.id, analysis, mediaId);
  })();
  return getVoiceNote(p.id, db)!;
}

/**
 * Delete a recording: the transcript, the audio file and the analysis. Updates you already approved
 * are your records now and stay (they're listed in the result so you can review them).
 */
export function deleteVoiceNote(id: number, db: DB = getDb()): { deleted: true; kept: Decision[] } {
  const r = db.prepare(`SELECT * FROM voice_note WHERE id = ?`).get(id) as Row | undefined;
  if (!r) throw new RepoError("not_found", "That recording no longer exists.");
  const kept = Object.values(parse<Record<string, Decision>>(r.decisions, {})).filter((d) => d.status === "applied");
  db.transaction(() => {
    db.prepare(`DELETE FROM voice_note WHERE id = ?`).run(id);
    audit(db, "voice_note_delete", "voice_note", id, { audio: Boolean(r.audio_url), applied: kept.length });
  })();
  if (r.audio_url) {
    const name = r.audio_url.slice("/api/uploads/".length);
    if (/^voice-[\w-]+\.\w+$/.test(name)) fs.rmSync(path.join(dataSubdir("uploads"), name), { force: true });
  }
  return { deleted: true, kept };
}

/** Remove only the kept audio (the transcript stays). */
export function deleteVoiceAudio(id: number, db: DB = getDb()): VoiceNote {
  const r = db.prepare(`SELECT audio_url FROM voice_note WHERE id = ?`).get(id) as { audio_url: string | null } | undefined;
  if (!r) throw new RepoError("not_found", "That recording no longer exists.");
  if (r.audio_url) {
    db.prepare(`UPDATE voice_note SET audio_url = NULL, audio_mime = NULL, audio_bytes = NULL, updated_at = ? WHERE id = ?`).run(nowIso(), id);
    const name = r.audio_url.slice("/api/uploads/".length);
    if (/^voice-[\w-]+\.\w+$/.test(name)) fs.rmSync(path.join(dataSubdir("uploads"), name), { force: true });
  }
  return getVoiceNote(id, db)!;
}

export function voiceAudioFile(id: number, db: DB = getDb()): { file: string; mime: string } | null {
  const r = db.prepare(`SELECT audio_url, audio_mime FROM voice_note WHERE id = ?`).get(id) as { audio_url: string | null; audio_mime: string | null } | undefined;
  if (!r?.audio_url) return null;
  const name = r.audio_url.slice("/api/uploads/".length);
  if (!/^voice-[\w-]+\.\w+$/.test(name)) return null;
  const file = path.join(dataSubdir("uploads"), name);
  return fs.existsSync(file) ? { file, mime: r.audio_mime ?? "audio/webm" } : null;
}

/** Your recordings, newest first; `q` searches transcripts and summaries; `mediaId` limits to one title. */
export function listVoiceNotes(o: { q?: string; mediaId?: number; mode?: VoiceMode; limit?: number; offset?: number } = {}, db: DB = getDb()): { items: VoiceSummaryRow[]; total: number } {
  const where: string[] = [];
  const args: unknown[] = [];
  if (o.q?.trim()) {
    for (const w of o.q.trim().split(/\s+/).slice(0, 8)) {
      where.push(`(v.transcript LIKE ? ESCAPE '\\' OR v.summary LIKE ? ESCAPE '\\')`);
      const like = `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      args.push(like, like);
    }
  }
  if (o.mediaId) (where.push(`EXISTS (SELECT 1 FROM voice_note_link l WHERE l.note_id = v.id AND l.media_id = ?)`), args.push(o.mediaId));
  if (o.mode) (where.push(`v.mode = ?`), args.push(o.mode));
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = (db.prepare(`SELECT COUNT(*) n FROM voice_note v ${w}`).get(...(args as never[])) as { n: number }).n;
  const limit = Math.min(100, Math.max(1, o.limit ?? 30));
  const rows = db.prepare(`SELECT * FROM voice_note v ${w} ORDER BY v.recorded_at DESC, v.id DESC LIMIT ${limit} OFFSET ${Math.max(0, o.offset ?? 0)}`).all(...(args as never[])) as Row[];
  return {
    total,
    items: rows.map((r) => {
      const a = parse<Analysis>(r.analysis, { version: 1, summary: [], media: [], suggestions: [], unresolved: [], review: null });
      const d = parse<Record<string, Decision>>(r.decisions, {});
      const titles = db.prepare(`SELECT m.id, m.title FROM voice_note_link l JOIN media m ON m.id = l.media_id WHERE l.note_id = ? ORDER BY m.title`).all(r.id) as { id: number; title: string }[];
      return { id: r.id, uid: r.uid, mode: r.mode, excerpt: r.transcript.slice(0, 220), summary: r.summary, recordedAt: r.recorded_at, durationMs: r.duration_ms, hasAudio: Boolean(r.audio_url), titles, pending: a.suggestions.filter((s) => !d[s.id]).length, applied: Object.values(d).filter((x) => x.status === "applied").length };
    }),
  };
}

// ---- approving -------------------------------------------------------------------------------

export interface ApplyEdits {
  /** Rating: the half-star value you chose. */
  stars?: number;
  /** Criterion scores: your adjusted values; `null` or missing = excluded. */
  scores?: Record<string, number | null>;
  /** Comments per criterion. */
  comments?: Record<string, string>;
  /** Review sections as you edited them. */
  sections?: ReviewSections;
  /** Free text (memory, lore note, journal) as you edited it. */
  text?: string;
  /** For a title that was ambiguous: the one you meant. */
  mediaId?: number;
}

const version = (db: DB, id: number) => (db.prepare(`SELECT version FROM media WHERE id = ?`).get(id) as { version: number }).version;
const mediaTitle = (db: DB, id: number) => {
  const m = db.prepare(`SELECT id, title, type FROM media WHERE id = ?`).get(id) as { id: number; title: string; type: MediaType } | undefined;
  if (!m) throw new RepoError("not_found", "That title is no longer in your library.");
  return m;
};

export function reviewMarkdown(s: ReviewSections, day: string): string {
  const lines = [`Voice review (${day})`];
  const sec = (h: string, items: string[]) => items.length && lines.push("", `${h}:`, ...items.map((q) => `- ${q}`));
  sec("Summary", s.summary);
  sec("Strengths", s.strengths);
  sec("Weaknesses", s.weaknesses);
  for (const a of ASPECTS) if (s.aspects[a.key]?.length) sec(a.label, s.aspects[a.key]);
  return lines.join("\n");
}

function applyOne(db: DB, note: VoiceNote, s: Suggestion, e: ApplyEdits): { message: string; href?: string } {
  const mediaId = e.mediaId ?? s.mediaId;
  const d = s.data as Record<string, unknown>;
  switch (s.kind) {
    case "progress.episodes": {
      const m = mediaTitle(db, mediaId!);
      const ids = (d.episodeIds as number[]).filter((eid) => db.prepare(`SELECT 1 FROM episode e JOIN segment g ON g.id = e.segment_id WHERE e.id = ? AND g.media_id = ?`).get(eid, m.id));
      for (const eid of ids) setAssessment(m.id, eid, { state: "watched" }, db);
      return { message: `Marked ${ids.length} episode${ids.length === 1 ? "" : "s"} of ${m.title} watched.`, href: mediaHref(m) };
    }
    case "progress.units": {
      const m = mediaTitle(db, mediaId!);
      markUnits(d.unitIds as number[], { state: "read" }, db);
      return { message: `Marked ${(d.unitIds as number[]).length} of ${m.title} read.`, href: mediaHref(m) };
    }
    case "session.log": {
      const m = mediaTitle(db, mediaId!);
      // The session starts when you said it, never at an invented time; the duration is the one you said.
      logSession(m.id, { durationMin: (d.durationMin as number | null) ?? null, note: String(d.note ?? ""), startedAt: note.recordedAt }, db);
      return { message: `Logged a session of ${m.title}.`, href: mediaHref(m) };
    }
    case "status.set": {
      const m = mediaTitle(db, mediaId!);
      updateMedia(m.id, { version: version(db, m.id), review: { status: d.status as "completed" } }, db);
      return { message: `${m.title}: status set.`, href: mediaHref(m) };
    }
    case "watchlist.add": {
      const r = captureWatchlist({ mediaId: mediaId! }, db);
      return { message: r.message, href: mediaHref(mediaTitle(db, mediaId!)) };
    }
    case "queue.add": {
      const m = mediaTitle(db, mediaId!);
      enqueue(m.id, (d.lane as Lane) ?? "someday", { note: "From a voice note" }, db);
      return { message: `Added ${m.title} to your queue.`, href: "/queue" };
    }
    case "rating.overall": {
      const choices = (d.choices as number[]) ?? [];
      const stars = e.stars ?? (d.stars as number | null);
      if (stars == null) throw new RepoError("invalid", "Choose the rating to save first.");
      if (!(stars >= 0.5 && stars <= 5 && stars * 2 === Math.round(stars * 2))) throw new RepoError("invalid", "Ratings are half stars from 0.5 to 5.");
      if (d.stars == null && e.stars == null && choices.length) throw new RepoError("invalid", "Choose the rating to save first.");
      const r = captureRate({ mediaId: mediaId!, rating: stars }, db);
      if (r.status === "conflict" || r.status === "rejected") throw new RepoError("conflict", r.message);
      return { message: `${r.message} (you said “${d.spoken}”)`, href: mediaHref(mediaTitle(db, mediaId!)) };
    }
    case "criteria.scores": {
      const m = mediaTitle(db, mediaId!);
      const items = d.items as { criterion: string }[];
      const chosen = items
        .map((i) => ({ criterion: i.criterion, score: e.scores?.[i.criterion] ?? null, note: (e.comments?.[i.criterion] ?? "").slice(0, 500) }))
        .filter((x) => x.score != null);
      if (!chosen.length) throw new RepoError("invalid", "Every criterion is excluded: nothing to save.");
      for (const c of chosen) if (!(c.score! >= 0.5 && c.score! <= 5 && c.score! * 2 === Math.round(c.score! * 2))) throw new RepoError("invalid", "Scores are half stars from 0.5 to 5.");
      setSubjectScores("media", m.id, chosen, "update", db);
      return { message: `Saved ${chosen.length} criterion score${chosen.length === 1 ? "" : "s"} for ${m.title}.`, href: mediaHref(m) };
    }
    case "review.text": {
      const m = mediaTitle(db, mediaId!);
      const block = reviewMarkdown(e.sections ?? (d.sections as ReviewSections), today(note.recordedAt));
      const cur = (db.prepare(`SELECT body FROM review WHERE media_id = ?`).get(m.id) as { body: string } | undefined)?.body ?? "";
      if (cur.includes(block)) return { message: `Already in your review of ${m.title}.`, href: mediaHref(m) };
      updateMedia(m.id, { version: version(db, m.id), review: { body: cur.trim() ? `${cur.trimEnd()}\n\n${block}` : block, ...(note.spoiler ? { spoiler: true } : {}) } }, db);
      return { message: `Added your thoughts to your review of ${m.title}${note.spoiler ? " (marked as containing spoilers)" : ""}.`, href: mediaHref(m) };
    }
    case "character.note": {
      const cid = d.characterId as number;
      const c = db.prepare(`SELECT id, name, note FROM character WHERE id = ?`).get(cid) as { id: number; name: string; note: string } | undefined;
      if (!c) throw new RepoError("not_found", "That character is no longer in your library.");
      const line = `${today(note.recordedAt)} (voice): ${(e.text ?? s.quote).trim()}`;
      const next = c.note.includes(line) ? c.note : c.note.trim() ? `${c.note.trimEnd()}\n${line}` : line;
      db.prepare(`UPDATE character SET note = ?, favorite = CASE WHEN ? THEN 1 ELSE favorite END, updated_at = ? WHERE id = ?`).run(next.slice(0, 20000), d.favorite ? 1 : 0, nowIso(), c.id);
      audit(db, "character_note", "character", c.id, { from: "voice", favorite: Boolean(d.favorite) });
      return { message: `Added to your notes on ${c.name}${d.favorite ? " and marked as a favourite" : ""}.`, href: `/characters/${c.id}` };
    }
    case "lore.note": {
      const body = (e.text ?? s.quote).trim();
      let revealEpisodeId: number | null = null;
      if (mediaId) {
        // Spoiler boundary: the note is revealed from where you were when you said it.
        const det = getMediaDetail(mediaId, db);
        if (det && det.segments.length) revealEpisodeId = activePointer(det.segments).lastWatched?.id ?? null;
      }
      const w = createWikiNote({ title: `${d.kind === "theory" ? "Theory" : d.kind === "interpretation" ? "Interpretation" : "Lore note"}: ${body.slice(0, 60)}${body.length > 60 ? "…" : ""}`, body, kind: d.kind as "theory", verification: d.verification as "theory", subject: mediaId ? { subject: "media", id: mediaId } : null, revealMediaId: mediaId ?? null, revealEpisodeId, tags: ["voice"] }, db);
      return { message: d.kind === "theory" ? "Saved as your theory." : "Saved to your notes.", href: `/wiki/${w.slug}` };
    }
    case "memory.add": {
      const body = (e.text ?? s.quote).trim();
      const links = [...(mediaId ? [{ subject: "media" as const, id: mediaId }] : []), ...((d.people as number[]) ?? []).map((id) => ({ subject: "person" as const, id }))];
      const mem = createMemory({ title: body.slice(0, 80), body, kind: (d.people as number[])?.length ? "shared" : "memory", datePrecision: "none", links }, db);
      void mem;
      return { message: "Saved as a memory (no date: add one if you like).", href: "/memories" };
    }
    case "journal.recap": {
      const ids = ((d.mediaIds as number[]) ?? []).filter((id) => db.prepare(`SELECT 1 FROM media WHERE id = ?`).get(id));
      const j = createJournalEntry({ title: `Daily recap, ${d.day}`, body: (e.text ?? note.transcript).trim(), datePrecision: "day", entryDate: String(d.day), links: ids.map((id) => ({ subject: "media", id })) }, db);
      return { message: "Saved as your journal entry.", href: `/journal/${j.id}` };
    }
    case "recommend.ask":
      return { message: "Opening the Assistant.", href: `/assistant?q=${encodeURIComponent(String(d.q))}` };
  }
}

/** Approve (apply) or dismiss one suggestion. Applying twice does nothing the second time. */
export function decide(noteId: number, suggestionId: string, action: "apply" | "dismiss", edits: ApplyEdits = {}, db: DB = getDb()): { note: VoiceNote; decision: Decision } {
  const note = getVoiceNote(noteId, db);
  if (!note) throw new RepoError("not_found", "That recording no longer exists.");
  const s = note.analysis.suggestions.find((x) => x.id === suggestionId);
  if (!s) throw new RepoError("not_found", "That suggestion is no longer there (the transcript may have changed).");
  const prev = note.decisions[suggestionId];
  if (prev?.status === "applied") return { note, decision: prev };
  let decision: Decision;
  if (action === "dismiss") decision = { status: "dismissed", at: nowIso(), message: "Dismissed." };
  else {
    if (edits.mediaId != null && s.mediaId != null && edits.mediaId !== s.mediaId) {
      // You picked a different title (an ambiguous name): only safe for title-level actions.
      if (!["status.set", "watchlist.add", "queue.add", "rating.overall", "review.text", "memory.add", "lore.note"].includes(s.kind)) throw new RepoError("invalid", "This update points at specific episodes or chapters: record it again for the right title.");
    }
    decision = db.transaction(() => {
      const r = applyOne(db, note, s, edits);
      return { status: "applied" as const, at: nowIso(), ...r };
    })();
  }
  const decisions = { ...note.decisions, [suggestionId]: decision };
  db.prepare(`UPDATE voice_note SET decisions = ?, updated_at = ? WHERE id = ?`).run(JSON.stringify(decisions), nowIso(), noteId);
  return { note: getVoiceNote(noteId, db)!, decision };
}

/** Approve every eligible suggestion still waiting: stated, unambiguous, and not a rating or review text. */
export function approveAllEligible(noteId: number, db: DB = getDb()): { note: VoiceNote; applied: number; failed: { id: string; message: string }[] } {
  const note = getVoiceNote(noteId, db);
  if (!note) throw new RepoError("not_found", "That recording no longer exists.");
  let applied = 0;
  const failed: { id: string; message: string }[] = [];
  for (const s of note.analysis.suggestions) {
    if (!s.eligible || note.decisions[s.id]) continue;
    try {
      decide(noteId, s.id, "apply", {}, db);
      applied++;
    } catch (e) {
      failed.push({ id: s.id, message: (e as Error).message });
    }
  }
  return { note: getVoiceNote(noteId, db)!, applied, failed };
}
