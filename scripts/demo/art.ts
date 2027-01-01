/**
 * FICTIONAL generated artwork for demo databases and restore rehearsals: abstract gradient posters,
 * portraits and banners as real PNG files (no external images, no real artwork). Deterministic: the
 * same seed always gives the same bytes, so checksums are stable across runs.
 * Keep free of "@/" imports so plain Node scripts can use it.
 */
import zlib from "node:zlib";

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b: Buffer) {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** Encode RGB pixels (w*h*3) as a PNG. */
export function encodePng(w: number, h: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const hsl = (h: number, s: number, l: number): [number, number, number] => {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
};
function rand(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/**
 * An abstract, cinematic artwork: a deep two-hue gradient, a soft glowing orb, layered horizon bands
 * and fine grain. `hue` picks the palette; `seed` varies the composition.
 */
export function artwork(w: number, h: number, hue: number, seed: number): Buffer {
  const r = rand(seed * 7919 + hue);
  const h2 = (hue + 35 + r() * 50) % 360;
  const top = hsl(hue, 0.55, 0.16), mid = hsl(h2, 0.6, 0.42), glow = hsl((hue + 20) % 360, 0.9, 0.72);
  const ox = w * (0.25 + r() * 0.5), oy = h * (0.22 + r() * 0.25), orad = Math.min(w, h) * (0.16 + r() * 0.12);
  const bands = Array.from({ length: 3 }, (_, i) => ({ y: h * (0.55 + i * 0.12 + r() * 0.05), amp: h * (0.015 + r() * 0.03), f: 1.5 + r() * 3, ph: r() * 6.28, shade: 0.55 - i * 0.16 }));
  const px = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const t = y / h;
      let c = [0, 1, 2].map((k) => top[k] * (1 - t) + mid[k] * t);
      const d = Math.hypot(x - ox, y - oy);
      const g = Math.max(0, 1 - d / (orad * 2.6));
      c = c.map((v, k) => v + (glow[k] - v) * Math.pow(g, 2.2) * 0.85);
      if (d < orad) c = c.map((v, k) => v + (glow[k] - v) * 0.6);
      for (const b of bands) if (y > b.y + Math.sin((x / w) * b.f * 6.28 + b.ph) * b.amp) c = c.map((v) => v * b.shade + top[0] * 0.05);
      const grain = (r() - 0.5) * 10;
      const vig = 1 - 0.35 * Math.pow(Math.hypot(x / w - 0.5, y / h - 0.5) * 1.4, 2);
      const i = (y * w + x) * 3;
      px[i] = Math.max(0, Math.min(255, c[0] * vig + grain));
      px[i + 1] = Math.max(0, Math.min(255, c[1] * vig + grain));
      px[i + 2] = Math.max(0, Math.min(255, c[2] * vig + grain));
    }
  return encodePng(w, h, px);
}

export const poster = (hue: number, seed: number) => artwork(300, 450, hue, seed);
export const portrait = (hue: number, seed: number) => artwork(240, 240, hue, seed);
export const banner = (hue: number, seed: number) => artwork(960, 320, hue, seed);
export const photo = (hue: number, seed: number) => artwork(480, 320, hue, seed);
