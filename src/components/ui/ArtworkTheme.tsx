"use client";

import { useEffect } from "react";
import { posterSrc } from "@/lib/client/api";
import { paletteFromPixels, validPalette, type Palette } from "@/lib/palette";

const memo = new Map<string, Palette | null>();

async function sample(url: string): Promise<Palette | null> {
  const img = new Image();
  img.decoding = "async";
  img.src = posterSrc(url)!;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = 48;
  c.height = 72;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return paletteFromPixels(ctx.getImageData(0, 0, c.width, c.height).data);
}

/** Look up (or sample and cache) a poster's palette. */
export async function artworkPalette(url: string): Promise<Palette | null> {
  if (memo.has(url)) return memo.get(url)!;
  let p: Palette | null = null;
  try {
    const r = await fetch(`/api/palette?src=${encodeURIComponent(url)}`).then((x) => (x.ok ? x.json() : null));
    p = validPalette(r?.palette) ? r.palette : null;
    if (!p) {
      p = await sample(url);
      if (p) void fetch("/api/palette", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ src: url, palette: p }) }).catch(() => {});
    }
  } catch {
    p = null; // fallback theme (the category colour) stays
  }
  memo.set(url, p);
  return p;
}

/**
 * Tints the nearest `[data-art]` container (or `target`) with a poster's colours by setting
 * --art-base, --art-accent and --art-on. Without a poster, or if sampling fails, nothing is set
 * and the category's fallback theme shows.
 */
export function ArtworkTheme({ url, target = "[data-art]" }: { url: string | null; target?: string }) {
  useEffect(() => {
    if (!url) return;
    let live = true;
    void artworkPalette(url).then((p) => {
      const el = document.querySelector<HTMLElement>(target);
      if (!live || !p || !el) return;
      el.style.setProperty("--art-base", p.base);
      el.style.setProperty("--art-accent", p.accent);
      el.style.setProperty("--art-on", p.onAccent);
      el.dataset.artReady = "1";
    });
    return () => {
      live = false;
    };
  }, [url, target]);
  return null;
}
