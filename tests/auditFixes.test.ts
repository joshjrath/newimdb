import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { createMedia, getMediaDetail, listWatching, setAssessment } from "@/lib/repo/media";
import { setSettings } from "@/lib/repo/eco/prefs";

beforeEach(() => freshDb());

describe("4.0 audit fixes", () => {
  it("the site may use its own microphone (voice notes); embedded content may not", () => {
    const cfg = fs.readFileSync("next.config.ts", "utf8");
    expect(cfg).toMatch(/"Permissions-Policy", value: "camera=\(\), microphone=\(self\), geolocation=\(\)"/);
  });

  it("Up next / Continue never shows the title of an episode the spoiler shield hides", () => {
    const ep = (n: number) => ({ number: n, title: `Secret title ${n}`, airDate: "2024-01-0" + n, overview: null, providerRef: null });
    const m = createMedia({
      type: "tv",
      metadata: { title: "Fog Harbor (fictional)", year: 2024 },
      review: { status: "watching", rating: null, body: "" },
      segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 4, episodes: [ep(1), ep(2), ep(3), ep(4)] }],
    });
    const eps = getMediaDetail(m.id)!.segments[0].episodes;
    setAssessment(m.id, eps[0].id, { state: "watched" });
    const item = listWatching("tv").find((x) => x.id === m.id)!;
    expect(item.pointer.nextEpisode?.number).toBe(2);
    expect(item.pointer.nextEpisode?.title).toBeNull(); // beyond what you've watched
    // With the shield off, titles are shown as before.
    setSettings({ spoilerShield: false });
    expect(listWatching("tv").find((x) => x.id === m.id)!.pointer.nextEpisode?.title).toBe("Secret title 2");
  });

  it("the home-screen Quick capture shortcut opens Quick Capture", () => {
    const manifest = fs.readFileSync("src/app/manifest.ts", "utf8");
    const qc = fs.readFileSync("src/components/s4/capture/QuickCapture.tsx", "utf8");
    expect(manifest).toMatch(/url: "\/\?capture=1/);
    expect(qc).toMatch(/searchParams\.get\("capture"\) === "1"/);
  });
});
