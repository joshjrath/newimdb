import fs from "node:fs";
import { Readable } from "node:stream";
import { ownerApi } from "@/lib/guard";
import { dataDir, getDb } from "@/lib/db";
import { createFullBackup } from "@/lib/backup/archive";

export const dynamic = "force-dynamic";

/**
 * Full backup download: consistent SQLite snapshot + uploads + poster cache + inventory +
 * integrity results + SHA-256 manifest, as one .tar. Built in the OS temp folder (not the
 * data volume) and deleted once sent. Read-only for the live database.
 * ?posterCache=0 leaves out the re-downloadable poster cache.
 */
export const GET = ownerApi(async (req) => {
  const includePosterCache = new URL(req.url).searchParams.get("posterCache") !== "0";
  const r = await createFullBackup(getDb(), dataDir(), { includePosterCache });
  const stream = fs.createReadStream(r.file);
  const cleanup = () => fs.rm(r.file, { force: true }, () => {});
  stream.on("close", cleanup);
  stream.on("error", cleanup);
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      "Content-Type": "application/x-tar",
      "Content-Length": String(r.bytes),
      "Content-Disposition": `attachment; filename="${r.file.split("/").pop()}"`,
      "Cache-Control": "no-store",
      "X-Backup-SHA256": r.sha256,
      "X-Backup-Integrity": r.checks.ok ? "ok" : "FAILED",
    },
  });
});
