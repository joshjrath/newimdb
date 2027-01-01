/**
 * Artwork colours. A title's page takes its mood from its poster: a deep base colour for the
 * backdrop wash and an accent for highlights. The accent is always pushed to at least 4.5:1
 * contrast against the dark page, so text and controls in it stay readable whatever the poster.
 * Semantic colours (statuses, heatmap scores, warnings) never come from artwork.
 *
 * Pure functions only; the browser samples pixels and the server caches the result.
 */

export type RGB = [number, number, number];
export interface Palette {
  /** Deep colour for washes behind the hero. */
  base: string;
  /** Readable accent (≥ 4.5:1 on the page background). */
  accent: string;
  /** Text colour to use on top of the accent. */
  onAccent: string;
  v: 1;
}

export const PAGE_BG: RGB = [11, 11, 13];

const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
export const luminance = ([r, g, b]: RGB) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export function contrast(a: RGB, b: RGB): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

export function rgbToHsl([r, g, b]: RGB): [number, number, number] {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h * 60, s, l];
}

export function hslToRgb([h, s, l]: [number, number, number]): RGB {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

export const hex = ([r, g, b]: RGB) => `#${[r, g, b].map((x) => Math.max(0, Math.min(255, x)).toString(16).padStart(2, "0")).join("")}`;
export function parseHex(h: string): RGB | null {
  const m = /^#([0-9a-f]{6})$/i.exec(h.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Lighten (keeping hue) until the colour reaches `min` contrast against `bg`. */
export function ensureContrast(c: RGB, bg: RGB = PAGE_BG, min = 4.5): RGB {
  let [h, s, l] = rgbToHsl(c);
  let out = c;
  for (let i = 0; i < 40 && contrast(out, bg) < min; i++) {
    l = Math.min(1, l + 0.03);
    out = hslToRgb([h, s, l]);
  }
  return out;
}

/**
 * Pick a palette from sampled RGBA pixels: bucket colours, prefer ones that are both common and
 * colourful for the accent, and a dark, muted version of the dominant colour for the base.
 */
export function paletteFromPixels(data: ArrayLike<number>): Palette | null {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] < 200) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const e = buckets.get(key);
    if (e) {
      e.n++;
      e.r += r;
      e.g += g;
      e.b += b;
    } else buckets.set(key, { n: 1, r, g, b });
  }
  if (!buckets.size) return null;
  const colours = [...buckets.values()].map((e) => ({ n: e.n, c: [e.r / e.n, e.g / e.n, e.b / e.n].map(Math.round) as RGB }));
  colours.sort((a, b) => b.n - a.n);
  const dominant = colours[0].c;
  const score = (x: { n: number; c: RGB }) => {
    const [, s, l] = rgbToHsl(x.c);
    const mid = 1 - Math.abs(l - 0.55) * 1.6;
    return Math.sqrt(x.n) * (0.25 + s) * Math.max(0.05, mid);
  };
  const vivid = colours.slice(0, 60).sort((a, b) => score(b) - score(a))[0].c;
  const [dh, ds] = rgbToHsl(dominant);
  const base = hslToRgb([dh, Math.min(0.55, ds), 0.13]);
  const [vh, vs, vl] = rgbToHsl(vivid);
  // Greys make a dull accent: give them a little warmth instead of leaving them flat.
  const accentSeed = vs < 0.12 ? hslToRgb([vh || 20, 0.35, Math.max(vl, 0.6)]) : hslToRgb([vh, Math.min(0.85, Math.max(vs, 0.45)), Math.max(vl, 0.55)]);
  const accent = ensureContrast(accentSeed);
  const onAccent = contrast(accent, [16, 16, 18]) >= contrast(accent, [255, 255, 255]) ? "#101012" : "#ffffff";
  return { base: hex(base), accent: hex(accent), onAccent, v: 1 };
}

/** Is a palette from the cache (or a client) well-formed and still readable? */
export function validPalette(p: unknown): p is Palette {
  if (!p || typeof p !== "object") return false;
  const x = p as Record<string, unknown>;
  const a = typeof x.accent === "string" ? parseHex(x.accent) : null;
  return x.v === 1 && typeof x.base === "string" && !!parseHex(x.base) && !!a && contrast(a, PAGE_BG) >= 4.5 && (x.onAccent === "#101012" || x.onAccent === "#ffffff");
}
