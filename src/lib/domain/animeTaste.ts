import type { CatalogEntry } from "../providers/anilistCatalog";

/**
 * Anime taste, learned from every rating you've given (and every show you dropped).
 *
 * Each title is described by weighted features: AniList's tags (weighted by how central the tag
 * is, 0–100), genres, main studio, format, source and decade. For each feature we learn how far
 * above or below your own average you rate titles that have it, shrunk towards zero so one title
 * can't decide a tag. A new title's predicted rating is your average plus the weighted pull of its
 * features. Fans' "if you liked this" votes from titles you loved (or disliked) add a second,
 * independent signal; the wider audience's score is a small nudge.
 */

export interface Example {
  entry: CatalogEntry;
  /** 0.5–5 stars. */
  rating: number;
  /** How much this example counts (dropped early counts a bit less than a rating). */
  weight?: number;
}

export type Features = Map<string, number>;

const MIN_TAG_RANK = 30;

export function featuresOf(e: CatalogEntry): Features {
  const f: Features = new Map();
  for (const t of e.tags) if (t.rank >= MIN_TAG_RANK) f.set(`tag:${t.name}`, t.rank / 100);
  for (const g of e.genres) f.set(`genre:${g}`, 0.7);
  if (e.studios[0]) f.set(`studio:${e.studios[0]}`, 0.6);
  if (e.format) f.set(`format:${e.format}`, 0.35);
  if (e.source) f.set(`source:${e.source}`, 0.3);
  if (e.year) f.set(`decade:${Math.floor(e.year / 10) * 10}`, 0.3);
  return f;
}

export interface Affinity {
  /** Stars above (+) or below (−) your average, for titles with this feature. */
  value: number;
  /** How many of your titles have it. */
  n: number;
}
export interface TasteModel {
  mean: number;
  affinity: Map<string, Affinity>;
  examples: number;
}

const SHRINK = 2;

export function learn(examples: Example[]): TasteModel {
  const usable = examples.filter((x) => x.rating > 0);
  const mean = usable.length ? usable.reduce((a, x) => a + x.rating * (x.weight ?? 1), 0) / usable.reduce((a, x) => a + (x.weight ?? 1), 0) : 3.5;
  const acc = new Map<string, { s: number; w: number; n: number }>();
  for (const x of usable) {
    const dev = x.rating - mean;
    for (const [k, w0] of featuresOf(x.entry)) {
      const w = w0 * (x.weight ?? 1);
      const a = acc.get(k) ?? { s: 0, w: 0, n: 0 };
      a.s += w * dev;
      a.w += w;
      a.n++;
      acc.set(k, a);
    }
  }
  const affinity = new Map<string, Affinity>();
  for (const [k, a] of acc) affinity.set(k, { value: a.s / (a.w + SHRINK), n: a.n });
  return { mean, affinity, examples: usable.length };
}

export interface Contribution {
  feature: string;
  label: string;
  value: number;
}

const labelOf = (k: string) => {
  const [kind, ...rest] = k.split(":");
  const v = rest.join(":");
  if (kind === "format") return ({ TV: "TV series", TV_SHORT: "short episodes", MOVIE: "films", ONA: "web series", OVA: "OVAs" } as Record<string, string>)[v] ?? v;
  if (kind === "source") return ({ MANGA: "manga adaptations", LIGHT_NOVEL: "light novel adaptations", ORIGINAL: "originals", VISUAL_NOVEL: "visual novel adaptations", NOVEL: "novel adaptations", WEB_NOVEL: "web novel adaptations", VIDEO_GAME: "game adaptations" } as Record<string, string>)[v] ?? v.toLowerCase().replace(/_/g, " ");
  if (kind === "decade") return `the ${v}s`;
  if (kind === "studio") return `${v}`;
  return v;
};

/** How your taste reads a title: a predicted deviation from your average, and why. */
export function judge(model: TasteModel, e: CatalogEntry): { dev: number; contributions: Contribution[] } {
  let num = 0;
  let den = 1;
  const contributions: Contribution[] = [];
  for (const [k, w] of featuresOf(e)) {
    den += w;
    const a = model.affinity.get(k);
    if (!a) continue;
    num += w * a.value;
    contributions.push({ feature: k, label: labelOf(k), value: w * a.value });
  }
  contributions.sort((x, y) => Math.abs(y.value) - Math.abs(x.value));
  // Features average out; scale back up so strong matches read as strong.
  return { dev: (num / den) * 2.2, contributions };
}

/** Fans' picks: for each title you rated, its "if you liked this" list votes for (or against) others. */
export function fanVotes(examples: Example[], mean: number): Map<number, { score: number; from: { title: string; dev: number }[] }> {
  const out = new Map<number, { score: number; from: { title: string; dev: number }[] }>();
  for (const x of examples) {
    const dev = x.rating - mean;
    if (Math.abs(dev) < 0.25) continue;
    const max = Math.max(1, ...x.entry.recs.map((r) => r.votes));
    for (const r of x.entry.recs) {
      const strength = Math.log1p(r.votes) / Math.log1p(max);
      const o = out.get(r.id) ?? { score: 0, from: [] };
      o.score += dev * strength * (x.weight ?? 1);
      if (dev > 0) o.from.push({ title: x.entry.title, dev });
      out.set(r.id, o);
    }
  }
  for (const o of out.values()) o.from.sort((a, b) => b.dev - a.dev);
  return out;
}

export interface Scored {
  entry: CatalogEntry;
  /** Predicted rating, 0.5–5. */
  predicted: number;
  /** Ranking score (higher is better). */
  score: number;
  /** 0–99 for display. */
  match: number;
  why: string[];
  against: string | null;
  fans: string[];
}

export function scoreAll(model: TasteModel, candidates: CatalogEntry[], fans: ReturnType<typeof fanVotes>): Scored[] {
  const out = candidates.map((entry) => {
    const { dev, contributions } = judge(model, entry);
    const fan = fans.get(entry.anilistId);
    const fanDev = fan ? Math.tanh(fan.score / 3) * 0.9 : 0;
    const quality = entry.score != null ? (entry.score - 72) / 40 : -0.1;
    const predicted = Math.min(5, Math.max(0.5, model.mean + dev * 0.75 + fanDev * 0.5 + quality * 0.5));
    // a little confidence for titles enough people have seen
    const known = Math.min(1, Math.log10(1 + entry.popularity) / 5.5);
    const score = dev + fanDev + quality * 0.6 + known * 0.25;
    return {
      entry,
      predicted,
      score,
      match: 0,
      why: contributions.filter((c) => c.value > 0.02).slice(0, 4).map((c) => c.label),
      against: contributions.find((c) => c.value < -0.05)?.label ?? null,
      fans: fan?.from.slice(0, 2).map((f) => f.title) ?? [],
    };
  });
  // match %: where the title sits between the worst and best candidates, curved upward
  const sorted = [...out].sort((a, b) => b.score - a.score);
  const n = sorted.length;
  sorted.forEach((s, i) => (s.match = Math.round(99 - Math.pow(i / Math.max(1, n - 1), 0.6) * 60)));
  return sorted;
}

/** How alike two titles are: shared, weighted tags and genres (cosine), plus fans linking them. */
export function similarity(a: CatalogEntry, b: CatalogEntry): number {
  const fa = featuresOf(a);
  const fb = featuresOf(b);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, w] of fa) {
    if (!k.startsWith("tag:") && !k.startsWith("genre:")) continue;
    na += w * w;
    const v = fb.get(k);
    if (v) dot += w * v;
  }
  for (const [k, w] of fb) if (k.startsWith("tag:") || k.startsWith("genre:")) nb += w * w;
  const cos = na && nb ? dot / Math.sqrt(na * nb) : 0;
  const link = Math.max(a.recs.find((r) => r.id === b.anilistId)?.votes ?? 0, b.recs.find((r) => r.id === a.anilistId)?.votes ?? 0);
  return cos + (link ? 0.25 * Math.min(1, Math.log1p(link) / Math.log1p(200)) : 0);
}

/** Tags the two titles share most strongly (for "why it's similar"). */
export function sharedTags(a: CatalogEntry, b: CatalogEntry, n = 3): string[] {
  const rb = new Map(b.tags.filter((t) => !t.spoiler).map((t) => [t.name, t.rank]));
  return a.tags
    .filter((t) => !t.spoiler && rb.has(t.name))
    .map((t) => ({ name: t.name, w: Math.min(t.rank, rb.get(t.name)!) }))
    .sort((x, y) => y.w - x.w)
    .slice(0, n)
    .map((t) => t.name);
}

/** A continuation (has an earlier part), so it's only for people who've seen that part. */
export const isContinuation = (e: CatalogEntry) => e.relations.some((r) => r.type === "PREQUEL");
export const RECOMMENDABLE = new Set(["TV", "TV_SHORT", "ONA", "MOVIE"]);
