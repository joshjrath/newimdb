import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { DEFAULT_ORDER, getHomeLayout, setHomeLayout } from "@/lib/s4/track/homeLayout";
import { homeMemories, connectedSuggestions, registerConnectedSuggestions } from "@/lib/s5/ux/home";
import { recordHistory } from "@/lib/s5/history/record";
import { DEPARTMENTS, SUBPAGES, allPlaces, deptForPath, subPageActive, MORE_GROUPS } from "@/lib/nav";
import { S5_ROUTES } from "@/lib/s5/contracts";
import fs from "node:fs";
import path from "node:path";

// ALL DATA IS FICTIONAL.
let db: DB;
const NOW = "2026-06-01T10:00:00.000Z";
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});
const saveRaw = (v: unknown) =>
  db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES ('home.layout', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(v), NOW);

describe("Home layout: saved preferences are never silently rearranged", () => {
  it("never customised: every section in its default place", () => {
    expect(getHomeLayout()).toEqual({ order: DEFAULT_ORDER, hidden: [], customised: false });
    expect(DEFAULT_ORDER).toEqual(expect.arrayContaining(["memories", "connected"]));
  });

  it("a Sprint 04 layout keeps its exact order; the new sections are appended at the end", () => {
    const s4 = ["together", "pulse", "continue", "capture", "tonight", "releases", "foryou", "recent", "briefing", "goals"];
    saveRaw({ order: s4, hidden: ["briefing"] });
    const l = getHomeLayout();
    expect(l.order.slice(0, s4.length)).toEqual(s4);
    expect(l.order.slice(s4.length)).toEqual(["memories", "connected"]);
    expect(l.hidden).toEqual(["briefing"]);
    // reading never writes the layout
    expect(JSON.parse((db.prepare(`SELECT value FROM app_setting WHERE key = 'home.layout'`).get() as { value: string }).value)).toEqual({ order: s4, hidden: ["briefing"] });
  });

  it("a Sprint 04 layout missing an old section gets it back in its Sprint 04 place (unchanged rule)", () => {
    saveRaw({ order: ["recent", "capture"], hidden: [] });
    const l = getHomeLayout();
    expect(l.order.indexOf("continue")).toBe(l.order.indexOf("capture") + 1);
    expect(l.order.slice(-2)).toEqual(["memories", "connected"]);
  });

  it("saving writes a versioned layout that then keeps new sections where you put them", () => {
    setHomeLayout({ order: ["memories", "continue"], hidden: ["connected"] });
    const raw = JSON.parse((db.prepare(`SELECT value FROM app_setting WHERE key = 'home.layout'`).get() as { value: string }).value);
    expect(raw.v).toBe(5);
    expect(getHomeLayout().order[0]).toBe("memories");
    expect(getHomeLayout().hidden).toEqual(["connected"]);
  });
});

describe("Home: memories & milestones", () => {
  it("shows journal entries (never deleted ones), memories and recorded milestones, newest first", () => {
    db.prepare(`INSERT INTO journal_entry (uid, title, body, entry_date, created_at, updated_at) VALUES ('j1', 'Night of the finale', '', '2026-05-30', ?, ?)`).run(NOW, NOW);
    db.prepare(`INSERT INTO journal_entry (uid, title, body, entry_date, created_at, updated_at, deleted_at) VALUES ('j2', 'Deleted thought', '', '2026-05-31', ?, ?, ?)`).run(NOW, NOW, NOW);
    db.prepare(`INSERT INTO memory (uid, title, created_at, updated_at) VALUES ('m1', 'First cinema trip', '2026-05-01T00:00:00Z', '2026-05-01T00:00:00Z')`).run();
    const f = createMedia({ type: "movie", metadata: { title: "Fictional Paper Moons" } });
    recordHistory({ kind: "completed", subject: "media", subjectId: f.id, mediaId: f.id, occurredAt: "2026-05-31T12:00:00Z" }, db);
    const r = homeMemories(db);
    expect(r.items.map((i) => i.title)).toEqual(["Fictional Paper Moons", "Night of the finale", "First cinema trip"]);
    expect(JSON.stringify(r)).not.toContain("Deleted thought");
  });

  it("a moment beyond your progress is counted, never named", () => {
    const eps = Array.from({ length: 3 }, (_, i) => ({ number: i + 1, title: `E${i}`, airDate: null, overview: null, providerRef: null }));
    const m = createMedia({ type: "anime", metadata: { title: "Fictional Spire" }, segments: [{ kind: "season", label: "S1", seasonNumber: 1, courNumber: null, episodeCount: 3, episodes: eps }] } as Parameters<typeof createMedia>[0]);
    const ep3 = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND e.number = 3`).get(m.id) as { id: number }).id;
    db.prepare(`INSERT INTO moment (uid, media_id, episode_id, title, created_at, updated_at) VALUES ('mo1', ?, ?, 'The secret betrayal', ?, ?)`).run(m.id, ep3, NOW, NOW);
    const r = homeMemories(db);
    expect(r.hiddenMoments).toBe(1);
    expect(JSON.stringify(r)).not.toContain("betrayal");
  });

  it("connected-app suggestions: nothing until the Bridge area provides them; failures are silent", () => {
    expect(connectedSuggestions(db)).toEqual([]);
    registerConnectedSuggestions(() => [{ key: "a", title: "Research the new film", line: "Release next month", href: null, origin: "a connected app" }]);
    expect(connectedSuggestions(db)).toHaveLength(1);
    registerConnectedSuggestions(() => {
      throw new Error("x");
    });
    expect(connectedSuggestions(db)).toEqual([]);
    registerConnectedSuggestions(null);
  });
});

describe("navigation: ten departments, every page reachable", () => {
  const pages = (dir = path.resolve("src/app"), prefix = ""): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (e.name === "api" ? [] : pages(path.join(dir, e.name), `${prefix}/${e.name}`)) : e.name === "page.tsx" ? [prefix || "/"] : [],
    );
  it("has the consolidated top level (no per-feature departments)", () => {
    expect(DEPARTMENTS.map((d) => d.label)).toEqual(["Home", "Library", "Discover", "Calendar", "Collections", "Rankings", "Insights", "History", "Assistant", "Studio"]);
    expect(MORE_GROUPS).not.toContain("home");
  });
  it("every static page route belongs to a department and is in the palette (or is a detail/auth page)", () => {
    const places = new Set(allPlaces().map((p) => p.href));
    const exempt = new Set(["/login", "/offline", "/watch", "/wiki/new", "/anime/season", "/u" /* public profile: never in owner nav */]);
    for (const p of pages().filter((x) => !x.includes("["))) {
      if (exempt.has(p)) continue;
      expect(places.has(p) || [...places].some((h) => p.startsWith(h + "/")), `${p} is reachable from the palette`).toBe(true);
    }
  });
  it("wires every Sprint 05 route", () => {
    const places = new Set(allPlaces().map((p) => p.href));
    for (const [k, r] of Object.entries(S5_ROUTES)) if (!["publicProfile", "unlistedProfile"].includes(k)) expect(places.has(r), `${k} ${r}`).toBe(true);
  });
  it("paths map to the right department (longest prefix wins)", () => {
    expect(deptForPath("/")).toBe("home");
    expect(deptForPath("/watch/anime/1-x")).toBe("library");
    expect(deptForPath("/arena/tournaments/3")).toBe("rankings");
    expect(deptForPath("/insights/ratings")).toBe("insights");
    expect(deptForPath("/history/compare")).toBe("history");
    expect(deptForPath("/journal")).toBe("history");
    expect(deptForPath("/studio/devices")).toBe("studio");
    expect(deptForPath("/profile")).toBe("studio");
    expect(deptForPath("/queue")).toBe("calendar");
    expect(deptForPath("/together/2")).toBe("collections");
    expect(deptForPath("/nowhere")).toBe("home");
  });
  it("the current sub-page is the most specific one", () => {
    const hrefs = SUBPAGES.rankings.map((p) => p.href);
    expect(subPageActive("/arena/drafts/4", "/arena", hrefs)).toBe(false);
    expect(subPageActive("/arena/drafts/4", "/arena/drafts", hrefs)).toBe(true);
    expect(subPageActive("/arena", "/arena", hrefs)).toBe(true);
  });
});
