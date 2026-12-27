"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { AiringItem, ReturningItem, UpcomingItem, WatchingItem } from "@/lib/repo/media";
import { mediaHref } from "@/lib/domain/links";
import { segmentCode } from "@/lib/domain/progress";
import { NowStrip } from "./NowStrip";
import { ReturningStrip } from "./ReturningStrip";
import { AiringStrip, airLabel } from "./AiringStrips";
import { Poster } from "./Poster";

/**
 * Everything "what's next" above the library in one compact panel with tabs, instead of four
 * stacked strips: Watching, On air, New seasons (out now) and Coming soon (announced seasons and
 * premieres, a short dated list). Your tab, and whether it's folded away, are remembered.
 */
type Tab = "watching" | "airing" | "returning" | "soon";
const KEY = "upnext";

type SoonRow = { id: number; href: string; title: string; posterUrl: string | null; what: string; date: string | null; year: number | null };

export function UpNext({ watching, airing, returning, upcoming }: { watching: WatchingItem[]; airing: AiringItem[]; returning: ReturningItem[]; upcoming: UpcomingItem[] }) {
  const out = returning.filter((m) => m.returning.state === "out");
  // Announced seasons have no episodes to open yet: they go in Coming soon and link to the show.
  const soon: SoonRow[] = [
    ...returning
      .filter((m) => m.returning.state !== "out")
      .map((m) => ({ id: m.id, href: mediaHref(m), title: m.title, posterUrl: m.posterUrl, what: `${segmentCode(m.returning.segment)} returns`, date: m.returning.nextAirDate ?? null, year: null })),
    ...upcoming.map((m) => ({ id: m.id, href: mediaHref(m), title: m.title, posterUrl: m.posterUrl, what: "Premieres", date: m.upcoming.premiere ?? null, year: m.upcoming.year ?? null })),
  ].sort((a, b) => (a.date ?? `${a.year ?? 9999}-12-31`).localeCompare(b.date ?? `${b.year ?? 9999}-12-31`));

  const tabs: { id: Tab; label: string; n: number }[] = [
    { id: "watching" as Tab, label: "Watching", n: watching.length },
    { id: "airing" as Tab, label: "On air", n: airing.length },
    { id: "returning" as Tab, label: "New seasons", n: out.length },
    { id: "soon" as Tab, label: "Coming soon", n: soon.length },
  ].filter((t) => t.n > 0);

  const [tab, setTab] = useState<Tab | null>(null);
  const [folded, setFolded] = useState(false);
  useEffect(() => {
    try {
      const p = JSON.parse(window.localStorage.getItem(KEY) ?? "{}");
      if (p.tab) setTab(p.tab);
      setFolded(Boolean(p.folded));
    } catch {}
  }, []);
  const save = (t: Tab | null, f: boolean) => {
    try {
      window.localStorage.setItem(KEY, JSON.stringify({ tab: t, folded: f }));
    } catch {}
  };
  if (!tabs.length) return null;
  const active = tabs.find((t) => t.id === tab)?.id ?? tabs[0].id;

  return (
    <section className={`upnext${folded ? " folded" : ""}`} aria-label="Up next">
      <div className="upnext-tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={!folded && active === t.id}
            className={t.id === "returning" ? "hot" : undefined}
            onClick={() => {
              setTab(t.id);
              setFolded(false);
              save(t.id, false);
            }}
          >
            {t.label} <span>{t.n}</span>
          </button>
        ))}
        <button
          type="button"
          className="upnext-fold"
          aria-expanded={!folded}
          onClick={() => {
            setFolded(!folded);
            save(active, !folded);
          }}
        >
          {folded ? "Show" : "Hide"}
        </button>
      </div>
      {!folded && (
        <div className="upnext-body" role="tabpanel">
          {active === "watching" && <NowStrip items={watching} bare />}
          {active === "airing" && <AiringStrip items={airing} bare />}
          {active === "returning" && <ReturningStrip items={out} bare />}
          {active === "soon" && (
            <ul className="upnext-soon">
              {soon.map((s) => (
                <li key={`${s.id}-${s.what}`}>
                  <Link href={s.href}>
                    <Poster url={s.posterUrl} title={s.title} />
                    <span className="upnext-soon-text">
                      <strong>{s.title}</strong>
                      <small>{s.what}</small>
                    </span>
                    <b>{s.date ? airLabel(s.date) : s.year ? String(s.year) : "TBA"}</b>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
