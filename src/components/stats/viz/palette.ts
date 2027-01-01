import type { MediaType } from "@/lib/domain/types";

/**
 * Chart colours, validated (dataviz validator, dark mode on #141417): categorical by kind in a fixed
 * order, so a kind keeps its colour whatever else is on screen. Adjacent pairs clear CVD ΔE ≥ 8 and
 * the normal-vision floor; the first three (movie, tv, anime) also pass all-pairs.
 * Text never wears these colours: labels use the text inks, a swatch carries identity.
 */
export const KIND_VIZ: Record<MediaType, string> = {
  movie: "#e76624",
  tv: "#338ced",
  anime: "#00a888",
  game: "#9887ef",
  book: "#d28e05",
  manga: "#e24d8b",
  comic: "#0aac23",
};

/** Sequential (magnitude) ramp, one hue (blue), dark surface: low recedes, high is bright. */
export const SEQ = ["#0f4a96", "#1b64be", "#338ced", "#6aabf1", "#b6d5f8"];
/** Single-series bars. */
export const ONE = "#338ced";
