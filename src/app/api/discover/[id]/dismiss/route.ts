import { idParams, ownerApi } from "@/lib/guard";
import { getDb, nowIso } from "@/lib/db";
import { getCatalog } from "@/lib/repo/catalog";

type Ctx = { params: Promise<{ id: string }> };

/** "Not for me": never suggested again (and undo puts it back). */
export const POST = ownerApi<Ctx>(async (_req, { params }) => {
  const { id } = await idParams(params);
  getDb().prepare(`INSERT OR REPLACE INTO recommendation_dismissed (key, title, dismissed_at) VALUES (?, ?, ?)`).run(`anilist:${id}`, getCatalog(id)?.title ?? null, nowIso());
  return { ok: true };
});
export const DELETE = ownerApi<Ctx>(async (_req, { params }) => {
  const { id } = await idParams(params);
  getDb().prepare(`DELETE FROM recommendation_dismissed WHERE key = ?`).run(`anilist:${id}`);
  return { ok: true };
});
