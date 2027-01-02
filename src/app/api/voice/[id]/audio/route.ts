import fs from "node:fs";
import { HttpError, intParam, ownerApi } from "@/lib/guard";
import { voiceAudioFile } from "@/lib/voice/notes";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** The kept audio of a recording (owner only, never cached). */
export const GET = ownerApi<Ctx>(async (_req, { params }) => {
  const f = voiceAudioFile(intParam((await params).id));
  if (!f) throw new HttpError(404, "No audio was kept for this recording.");
  const data = fs.readFileSync(f.file);
  return new Response(new Uint8Array(data), { headers: { "Content-Type": f.mime, "Content-Length": String(data.length), "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
});
