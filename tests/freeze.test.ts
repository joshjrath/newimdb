import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { dataFreezeActive } from "@/lib/freeze";
import { createMedia, getMediaDetail } from "@/lib/repo/media";
import { syncShowEpisodes } from "@/lib/repo/episodeSync";

const saved = process.env.DATA_FREEZE;
beforeEach(() => {
  freshDb();
  delete process.env.DATA_FREEZE;
});
afterEach(() => {
  if (saved === undefined) delete process.env.DATA_FREEZE;
  else process.env.DATA_FREEZE = saved;
});

describe("data freeze", () => {
  it("is on unless DATA_FREEZE=off", () => {
    expect(dataFreezeActive()).toBe(true);
    process.env.DATA_FREEZE = "on";
    expect(dataFreezeActive()).toBe(true);
    process.env.DATA_FREEZE = " OFF ";
    expect(dataFreezeActive()).toBe(false);
  });

  const e = (number: number, airDate: string | null, title: string | null = null) => ({ number, title, airDate, overview: null, providerRef: null });
  const show = () =>
    createMedia({
      type: "tv",
      metadata: { title: "Frozen Show" },
      segments: [
        { kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 3, episodes: [e(1, "2020-01-01"), e(2, "2020-01-08"), e(3, "2020-01-15")] },
        { kind: "season", label: "Season 2", seasonNumber: 2, courNumber: null, episodeCount: 1, episodes: [e(1, null, "Episode #2.1")] },
      ],
    });
  const provider = new Map([[1, [e(1, "2020-01-01"), e(2, "2020-01-08"), e(3, "2020-01-15")]]]);

  it("episode sync keeps an extra season while frozen", () => {
    const m = show();
    syncShowEpisodes(m.id, provider, { provider: "tvmaze", showRef: "9" });
    expect(getMediaDetail(m.id)!.segments.filter((s) => s.kind === "season")).toHaveLength(2);
  });

  it("episode sync removes it again once the freeze is lifted", () => {
    process.env.DATA_FREEZE = "off";
    const m = show();
    syncShowEpisodes(m.id, provider, { provider: "tvmaze", showRef: "9" });
    expect(getMediaDetail(m.id)!.segments.filter((s) => s.kind === "season")).toHaveLength(1);
  });
});

describe("job switches", () => {
  it("destructive jobs never run while frozen, whatever their switch; others follow their switch", async () => {
    const { jobAllowed, setJobSwitch } = await import("@/lib/jobs");
    setJobSwitch("duplicates", true);
    expect(jobAllowed("duplicates")).toBe(false);
    process.env.DATA_FREEZE = "off";
    expect(jobAllowed("duplicates")).toBe(true);
    setJobSwitch("duplicates", false);
    expect(jobAllowed("duplicates")).toBe(false);
    delete process.env.DATA_FREEZE;
    expect(jobAllowed("posters")).toBe(true);
    setJobSwitch("posters", false);
    expect(jobAllowed("posters")).toBe(false);
  });
});
