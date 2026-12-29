const FORMAT: Record<string, string> = { TV: "TV", TV_SHORT: "TV short", MOVIE: "Film", ONA: "Web", OVA: "OVA", SPECIAL: "Special" };
export const formatLabel = (f: string | null) => (f ? (FORMAT[f] ?? f) : "");
export const stars = (r: number) => "★".repeat(Math.floor(r)) + (r % 1 ? "½" : "");
