import { z } from "zod";
import { HttpError, ownerApi } from "@/lib/guard";
import { getDb } from "@/lib/db";
import { createVoiceNote, listVoiceNotes, mediaFromPath, MAX_AUDIO_BYTES, unfinished } from "@/lib/voice/notes";

export const dynamic = "force-dynamic";

/** Your recordings: ?q= searches transcripts; ?mediaId= limits to one title. */
export const GET = ownerApi(async (req) => {
  const u = new URL(req.url);
  const context = u.searchParams.get("context");
  if (context != null) {
    // What the recorder shows before you speak: the title this page is about, and whether it's unfinished (spoiler warning).
    const db = getDb();
    const id = mediaFromPath(db, context);
    const m = id ? (db.prepare(`SELECT id, title, type, poster_url AS posterUrl FROM media WHERE id = ?`).get(id) as Record<string, unknown>) : null;
    return { media: m, unfinished: unfinished(db, id) };
  }
  const mediaId = Number(u.searchParams.get("mediaId")) || undefined;
  const mode = u.searchParams.get("mode");
  return listVoiceNotes({ q: u.searchParams.get("q") ?? undefined, mediaId, mode: mode === "note" || mode === "review" || mode === "recap" ? mode : undefined, limit: Number(u.searchParams.get("limit")) || 30, offset: Number(u.searchParams.get("offset")) || 0 });
});

const meta = z.object({
  transcript: z.string().max(50_000).default(""),
  transcriptSource: z.enum(["device", "typed"]).default("device"),
  mode: z.enum(["note", "review", "recap"]).default("note"),
  durationMs: z.number().int().min(0).max(6 * 3600_000).nullable().default(null),
  language: z.string().max(20).nullable().default(null),
  contextPath: z.string().max(300).nullable().default(null),
  spoiler: z.boolean().default(false),
  recordedAt: z.string().max(40).nullable().default(null),
});

/** Save a recording: multipart with `meta` (JSON) and, only if you chose to keep it, `audio`. */
export const POST = ownerApi(async (req) => {
  const ct = req.headers.get("content-type") ?? "";
  if (!ct.includes("multipart/form-data")) throw new HttpError(415, "Expected multipart/form-data.");
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_AUDIO_BYTES + 200_000) throw new HttpError(413, "The recording is too long to keep (25 MB at most).");
  const form = await req.formData();
  const m = meta.parse(JSON.parse(String(form.get("meta") ?? "{}")));
  const file = form.get("audio");
  const audio = file && typeof file !== "string" && file.size > 0 ? { data: Buffer.from(await file.arrayBuffer()), mime: file.type || "audio/webm" } : null;
  const note = createVoiceNote({ ...m, audio });
  return { note };
});
