"use client";

import { useEffect, useRef, useState } from "react";
import { SEASONS, SEASON_ICON, seasonLabel, seasonParam, type SeasonKey } from "@/lib/domain/animeSeasons";

/**
 * Season calendar: every year as a row of Winter · Spring · Summer · Fall, scrollable back to
 * 1990. Tap seasons to pick one or several (a year's label picks all four), then show them
 * together. Several seasons load one after another, so the cap keeps it quick.
 */
export const MAX_SEASONS = 8;
const FIRST_YEAR = 1990;
const idx = (k: SeasonKey) => k.year * 4 + SEASONS.indexOf(k.season);

export function SeasonGrid({
  current,
  active,
  onApply,
  onClose,
}: {
  current: SeasonKey;
  active: SeasonKey[];
  onApply: (keys: SeasonKey[]) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(active.map(seasonParam)));
  const scroller = useRef<HTMLDivElement>(null);
  const lastYear = current.year + 1;
  const years = Array.from({ length: lastYear - FIRST_YEAR + 1 }, (_, i) => lastYear - i);
  const full = picked.size >= MAX_SEASONS;

  // open at the seasons you're looking at
  useEffect(() => {
    const y = Math.max(...active.map((k) => k.year), FIRST_YEAR);
    const row = scroller.current?.querySelector<HTMLElement>(`[data-year="${y}"]`);
    if (row && scroller.current) scroller.current.scrollTop = row.offsetTop - scroller.current.clientHeight / 2 + row.clientHeight / 2;
    const k = (ev: KeyboardEvent) => ev.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggle = (k: SeasonKey) =>
    setPicked((p) => {
      const n = new Set(p);
      const id = seasonParam(k);
      if (n.has(id)) n.delete(id);
      else if (n.size < MAX_SEASONS) n.add(id);
      return n;
    });
  const toggleYear = (y: number) =>
    setPicked((p) => {
      const ids = SEASONS.map((s) => seasonParam({ season: s, year: y }));
      const n = new Set(p);
      if (ids.every((id) => n.has(id))) ids.forEach((id) => n.delete(id));
      else for (const id of ids) if (n.size < MAX_SEASONS) n.add(id);
      return n;
    });
  const keys = [...picked]
    .map((id) => {
      const [s, y] = id.split("-");
      return { season: s.toUpperCase() as SeasonKey["season"], year: Number(y) };
    })
    .sort((a, b) => idx(a) - idx(b));
  const jump = (y: number) => {
    const row = scroller.current?.querySelector<HTMLElement>(`[data-year="${y}"]`);
    if (row && scroller.current) scroller.current.scrollTo({ top: row.offsetTop - 8, behavior: "smooth" });
  };

  return (
    <>
    <div className="sg-back" onClick={onClose} aria-hidden="true" />
    <div className="sg" role="dialog" aria-modal="true" aria-label="Season calendar">
      <div className="sg-top">
        <b>Season calendar</b>
        <span className="hint">Pick one season or several (up to {MAX_SEASONS}). Tap a year to pick all four.</span>
        <button type="button" className="as-close" onClick={onClose} aria-label="Close">×</button>
      </div>
      <div className="sg-body">
        <nav className="sg-decades" aria-label="Jump to">
          {[lastYear, ...Array.from({ length: Math.floor((lastYear - FIRST_YEAR) / 10) + 1 }, (_, i) => Math.floor(lastYear / 10) * 10 - i * 10)]
            .filter((y, i, a) => y >= FIRST_YEAR && a.indexOf(y) === i)
            .map((y, i) => (
              <button key={y} type="button" onClick={() => jump(i === 0 ? y : y + 9 > lastYear ? lastYear : y + 9)}>
                {i === 0 ? "Now" : `${y}s`}
              </button>
            ))}
        </nav>
        <div className="sg-scroll" ref={scroller}>
          {years.map((y) => (
            <div key={y} className={`sg-row${y === current.year ? " now" : ""}`} data-year={y}>
              <button type="button" className="sg-year" onClick={() => toggleYear(y)} title={`Pick all of ${y}`}>{y}</button>
              {SEASONS.map((s) => {
                const k = { season: s, year: y };
                const on = picked.has(seasonParam(k));
                const d = idx(k) - idx(current);
                return (
                  <button
                    key={s}
                    type="button"
                    className={`sg-cell s-${s.toLowerCase()}${d === 0 ? " is-now" : ""}${d > 1 ? " later" : ""}`}
                    aria-pressed={on}
                    disabled={!on && full}
                    onClick={() => toggle(k)}
                    onDoubleClick={() => onApply([k])}
                    title={d > 1 ? `${seasonLabel(k)}: only shows already announced` : seasonLabel(k)}
                  >
                    <span aria-hidden="true">{SEASON_ICON[s]}</span> {s[0] + s.slice(1).toLowerCase()}
                    {d === 0 && <small>now</small>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="sg-foot">
        <span className="sg-picked">
          {keys.length === 0 ? "Nothing picked" : keys.length <= 3 ? keys.map(seasonLabel).join(" + ") : `${keys.length} seasons: ${seasonLabel(keys[0])} – ${seasonLabel(keys[keys.length - 1])}`}
          {full && <em> · that&apos;s the most at once</em>}
        </span>
        {picked.size > 0 && <button type="button" className="btn small ghost" onClick={() => setPicked(new Set())}>Clear</button>}
        <button type="button" className="btn small" disabled={!keys.length} onClick={() => onApply(keys)}>
          {keys.length > 1 ? `Show ${keys.length} seasons` : "Show this season"}
        </button>
      </div>
    </div>
    </>
  );
}
