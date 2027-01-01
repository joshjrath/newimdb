import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { getDb } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { removeLeftoverEpisodes, removePlaceholderSeasons } from "@/lib/repo/episodeSync";

beforeEach(() => freshDb());
const year = String(new Date().getUTCFullYear());
const ph = (n: number, s = 2) => ({ number: n, title: `Episode #${s}.${n}`, airDate: year, overview: null, providerRef: `tt9${s}${n}` });
const real = (n: number) => ({ number: n, title: `Real ${n}`, airDate: "2015-01-29", overview: null, providerRef: `tt8${n}` });

describe("clean-up never removes an episode you've marked", () => {
  const show = () =>
    createMedia({
      type: "tv",
      metadata: { title: "Placeholder Show" },
      segments: [
        { kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 3, episodes: [real(1), real(2), { number: 3, title: null, airDate: "TBA", overview: null, providerRef: null }] },
        { kind: "season", label: "Season 2", seasonNumber: 2, courNumber: null, episodeCount: 1, episodes: [ph(1)] },
        { kind: "season", label: "Season 3", seasonNumber: 3, courNumber: null, episodeCount: 1, episodes: [ph(1, 3)] },
      ],
    });
  const epOf = (id: number, season: number, n: number) => getMediaDetail(id)!.segments.find((s) => s.seasonNumber === season)!.episodes.find((e) => e.number === n)!;

  for (const [label, patch] of [
    ["favourite", { favorite: true }],
    ["filler", { filler: true }],
    ["skipped", { state: "skipped" as const }],
  ] as const) {
    it(`keeps a placeholder season and leftover episode marked ${label}`, () => {
      const m = show();
      setAssessment(m.id, epOf(m.id, 2, 1).id, patch);
      setAssessment(m.id, epOf(m.id, 1, 3).id, patch);
      expect(removePlaceholderSeasons()).toBe(1); // only the untouched Season 3 goes
      expect(removeLeftoverEpisodes()).toBe(0);
      expect(getMediaDetail(m.id)!.segments.map((s) => s.label)).toEqual(["Season 1", "Season 2"]);
      expect(epOf(m.id, 1, 3)).toBeTruthy();
    });
  }

  it("keeps a season a folded title points at", () => {
    const m = show();
    const seg = getMediaDetail(m.id)!.segments.find((s) => s.seasonNumber === 3)!;
    getDb().prepare(`INSERT INTO media_alias (media_id, segment_id, title, created_at) VALUES (?, ?, 'Folded', '2026-01-01')`).run(m.id, seg.id);
    expect(removePlaceholderSeasons()).toBe(1);
    expect(getMediaDetail(m.id)!.segments.map((s) => s.label)).toEqual(["Season 1", "Season 3"]);
  });

  it("still tidies untouched placeholders", () => {
    const m = show();
    expect(removePlaceholderSeasons()).toBe(2);
    expect(removeLeftoverEpisodes()).toBe(1);
    expect(getMediaDetail(m.id)!.segments.map((s) => s.label)).toEqual(["Season 1"]);
  });
});
