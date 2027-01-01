import { NextResponse } from "next/server";
import { isOwner } from "@/lib/guard";
import { getDb } from "@/lib/db";
import { mediaHref } from "@/lib/domain/links";
import type { MediaType } from "@/lib/domain/types";

/**
 * Deep links from other apps: /studio/connections/open?id=eos:<kind>:<uid>. Resolves only ids this
 * app issued, only for the signed-in owner, and only to internal paths (no open redirect).
 */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const to = (p: string) => NextResponse.redirect(new URL(p, u.origin));
  if (!(await isOwner())) return to(`/login?next=${encodeURIComponent(u.pathname + u.search)}`);
  const m = /^eos:(title|completion|memory|franchise|release|wiki):([A-Za-z0-9\-_]{1,80})$/.exec(u.searchParams.get("id") ?? "");
  if (!m) return to("/studio/connections");
  const db = getDb();
  const [, kind, uid] = m;
  if (kind === "title" || kind === "completion") {
    const t = db.prepare(`SELECT id, type, title FROM media WHERE uid = ?`).get(uid) as { id: number; type: MediaType; title: string } | undefined;
    return to(t ? mediaHref(t) : "/watch/all");
  }
  if (kind === "franchise") {
    const f = db.prepare(`SELECT id FROM franchise WHERE uid = ?`).get(uid) as { id: number } | undefined;
    return to(f ? `/franchises/${f.id}` : "/franchises");
  }
  if (kind === "release") return to("/calendar");
  if (kind === "memory") return to("/memories");
  return to("/wiki");
}
