import { describe, expect, it } from "vitest";
import { contrast, ensureContrast, paletteFromPixels, parseHex, PAGE_BG, validPalette } from "@/lib/palette";

const fill = (rgb: number[], n = 400) => Array.from({ length: n }, () => [...rgb, 255]).flat();

describe("artwork palette", () => {
  it("keeps accents readable on the dark page, even from a near-black poster", () => {
    for (const rgb of [[10, 10, 40], [5, 5, 5], [120, 0, 0], [250, 250, 250], [30, 90, 30]]) {
      const p = paletteFromPixels(fill(rgb))!;
      expect(contrast(parseHex(p.accent)!, PAGE_BG)).toBeGreaterThanOrEqual(4.5);
      expect(validPalette(p)).toBe(true);
    }
  });
  it("prefers a colourful accent over a large grey area", () => {
    const p = paletteFromPixels([...fill([60, 60, 60], 900), ...fill([230, 60, 40], 200)])!;
    const [r, g, b] = parseHex(p.accent)!;
    expect(r).toBeGreaterThan(g + 40);
    expect(r).toBeGreaterThan(b + 40);
  });
  it("rejects malformed or unreadable cached palettes", () => {
    expect(validPalette({ base: "#000000", accent: "#111111", onAccent: "#ffffff", v: 1 })).toBe(false);
    expect(validPalette({ base: "x", accent: "#ffffff", onAccent: "#101012", v: 1 })).toBe(false);
    expect(validPalette(null)).toBe(false);
  });
  it("ensureContrast only lightens as much as needed", () => {
    expect(ensureContrast([255, 200, 0])).toEqual([255, 200, 0]);
  });
});
