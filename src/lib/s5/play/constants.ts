/** Play-area constants that are safe to import in the browser (no database imports). */

export const ENTITIES = ["media", "character", "franchise", "faction", "custom"] as const;
export type Entity = (typeof ENTITIES)[number];

/** What a draft's pool (or a tournament entrant search) draws from. */
export const POOLS = ["character", "anime", "movie", "tv", "game", "reading", "media", "franchise", "faction", "mixed"] as const;
export type Pool = (typeof POOLS)[number];
export const POOL_LABEL: Record<Pool, string> = {
  character: "Characters", anime: "Anime", movie: "Movies", tv: "TV shows", game: "Games", reading: "Books, manga & comics",
  media: "Any title", franchise: "Franchises", faction: "Factions & teams", mixed: "Anything",
};

export const FACTOR_KEYS = ["version", "abilities", "strengths", "weaknesses", "intelligence", "speed", "durability", "experience", "equipment", "conditions", "custom"] as const;
export type FactorKey = (typeof FACTOR_KEYS)[number];
export const FACTOR_LABEL: Record<FactorKey, string> = {
  version: "Version / form", abilities: "Abilities", strengths: "Strengths", weaknesses: "Weaknesses", intelligence: "Intelligence", speed: "Speed",
  durability: "Durability", experience: "Combat experience", equipment: "Equipment", conditions: "Conditions", custom: "Custom",
};
export const BASES = ["documented", "rating", "assumption", "speculation"] as const;
export type Basis = (typeof BASES)[number];
export const BASIS_LABEL: Record<Basis, string> = { documented: "Documented", rating: "Your rating", assumption: "Assumption", speculation: "Speculation" };
