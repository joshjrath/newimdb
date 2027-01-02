import { z } from "zod";
import { HttpError, intParam, ownerApi, readJson } from "@/lib/guard";
import { deleteVoiceAudio, deleteVoiceNote, getVoiceNote, updateVoiceNote } from "@/lib/voice/notes";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export const GET = ownerApi<Ctx>(async (_req, { params }) => {
  const note = getVoiceNote(intParam((await params).id));
  if (!note) throw new HttpError(404, "That recording no longer exists.");
  return { note };
});

const patch = z.object({ transcript: z.string().max(50_000).optional(), spoiler: z.boolean().optional(), mode: z.enum(["note", "review", "recap"]).optional(), mediaId: z.number().int().positive().nullable().optional() });
/** Edit the transcript, spoiler flag, mode or title; the suggestions are worked out again. */
export const PATCH = ownerApi<Ctx>(async (req, { params }) => ({ note: updateVoiceNote({ id: intParam((await params).id), ...(await readJson(req, patch)) }) }));

/** Delete the recording (transcript, audio and suggestions), or `?only=audio` to drop just the audio. */
export const DELETE = ownerApi<Ctx>(async (req, { params }) => {
  const id = intParam((await params).id);
  if (new URL(req.url).searchParams.get("only") === "audio") return { note: deleteVoiceAudio(id) };
  return deleteVoiceNote(id);
});
