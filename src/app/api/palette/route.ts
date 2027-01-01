import { z } from "zod";
import { getDb, nowIso } from "@/lib/db";
import { HttpError, ownerApi, readJson } from "@/lib/guard";
import { validPalette } from "@/lib/palette";

/** Cached artwork colours for a poster (null until a browser has sampled it). */
export const GET = ownerApi(async (req) => {
  const src = new URL(req.url).searchParams.get("src") ?? "";
  if (!src || src.length > 1000) throw new HttpError(400, "Missing src.");
  const row = getDb().prepare(`SELECT palette FROM artwork_palette WHERE src = ?`).get(src) as { palette: string } | undefined;
  const p = row ? JSON.parse(row.palette) : null;
  return { palette: validPalette(p) ? p : null };
});

/** Store a sampled palette. Only well-formed, readable palettes are kept. */
export const POST = ownerApi(async (req) => {
  const { src, palette } = await readJson(req, z.object({ src: z.string().min(1).max(1000), palette: z.unknown() }).strict());
  if (!validPalette(palette)) throw new HttpError(400, "Palette not usable.");
  getDb()
    .prepare(`INSERT INTO artwork_palette (src, palette, computed_at) VALUES (?, ?, ?) ON CONFLICT(src) DO UPDATE SET palette = excluded.palette, computed_at = excluded.computed_at`)
    .run(src, JSON.stringify({ base: palette.base, accent: palette.accent, onAccent: palette.onAccent, v: 1 }), nowIso());
  return { ok: true };
});
