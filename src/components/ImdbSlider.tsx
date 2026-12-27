"use client";
import { useEffect, useRef, useState } from "react";

/**
 * "IMDb at least…" as a slider, used by every IMDb filter on the site. Slide right to hide
 * anything IMDb rates below that; all the way left is "any". `live` updates as you drag;
 * otherwise the value is sent once you stop (for filters that reload the page).
 */
const MAX = 9.5;
/** The far left is "any"; the scale proper starts at 5 (nobody filters for 3+). */
const LO = 4.5;
const FLOOR = 5;
const TICKS = [5, 6, 7, 8, 9];

export function ImdbSlider({
  value,
  onChange,
  live = true,
  unrated,
  onUnrated,
  unratedLabel = "Include unrated",
}: {
  value: number;
  onChange: (v: number) => void;
  live?: boolean;
  /** When given, a switch for titles IMDb hasn't rated yet (kept or hidden). */
  unrated?: boolean;
  onUnrated?: (v: boolean) => void;
  unratedLabel?: string;
}) {
  const [v, setV] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setV(value), [value]);
  const set = (n: number) => {
    const x = n < FLOOR ? 0 : Math.round(Math.min(MAX, n) * 10) / 10;
    setV(x);
    if (timer.current) clearTimeout(timer.current);
    if (live) onChange(x);
    else timer.current = setTimeout(() => onChange(x), 300);
  };
  const pct = (n: number) => `${((Math.max(LO, n) - LO) / (MAX - LO)) * 100}%`;
  return (
    <div className={`imdb-slider${v > 0 ? " on" : ""}`} style={{ ["--fill" as string]: pct(v) }}>
      <span className="imdb-badge"><b>IMDb</b></span>
      <div className="imdb-slider-track">
        <input
          type="range"
          min={LO}
          max={MAX}
          step={0.1}
          value={v || LO}
          onChange={(e) => set(Number(e.target.value))}
          aria-label="Minimum IMDb rating"
          aria-valuetext={v > 0 ? `${v.toFixed(1)} or higher` : "Any rating"}
        />
        <span className="imdb-ticks" aria-hidden="true">
          {TICKS.map((t) => (
            <button key={t} type="button" tabIndex={-1} style={{ left: pct(t) }} className={v >= t ? "hit" : undefined} onClick={() => set(v === t ? 0 : t)}>
              {t}
            </button>
          ))}
        </span>
      </div>
      <output className="imdb-slider-val">{v > 0 ? `${v.toFixed(1)}+` : "Any"}</output>
      {/* Always in place (just faded when there's nothing to clear), so nothing shifts while you drag. */}
      <button type="button" className="imdb-slider-x" onClick={() => set(0)} aria-label="Clear the IMDb filter" disabled={v === 0} style={{ visibility: v > 0 ? "visible" : "hidden" }}>
        ×
      </button>
      {onUnrated && (
        <label className={`imdb-slider-unrated${v > 0 ? "" : " off"}`} title="Titles IMDb hasn't scored yet (new or upcoming)">
          <input type="checkbox" checked={Boolean(unrated)} disabled={v === 0} onChange={(e) => onUnrated(e.target.checked)} />
          {unratedLabel}
        </label>
      )}
    </div>
  );
}

/** Whether a title passes an IMDb minimum (unrated titles pass only when kept). */
export function passesImdb(rating: number | null | undefined, min: number, keepUnrated = false): boolean {
  if (!min) return true;
  if (rating == null) return keepUnrated;
  return rating >= min;
}
