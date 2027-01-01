"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Poster } from "@/components/Poster";
import { TYPE_LABEL } from "@/lib/domain/types";
import type { HomeCard, HomeData } from "@/lib/repo/home";

/** A game or reading title in progress, described in its own units. */
export function ProgressTile({ c }: { c: HomeCard }) {
  const pct = c.progress && c.progress.total > 0 ? Math.min(100, Math.round((c.progress.watched / c.progress.total) * 100)) : null;
  return (
    <Link className="tile progress-tile" href={c.href}>
      <Poster url={c.posterUrl} title={c.title} />
      <span className="tile-text">
        <b>{c.title}</b>
        <small>{TYPE_LABEL[c.type]}</small>
        <small className="tile-line">{c.line}</small>
        {pct != null && (
          <span className="tile-progress" role="progressbar" aria-label={`${c.title} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <span style={{ width: `${pct}%` }} />
          </span>
        )}
      </span>
    </Link>
  );
}

const elapsed = (from: string, now: number) => {
  const min = Math.max(0, Math.floor((now - Date.parse(from)) / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};

/** Timers running right now (a session you started and haven't stopped). */
export function TimerStrip({ timers }: { timers: HomeData["timers"] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return (
    <section className="timer-strip" aria-label="Running timers">
      {timers.map((t) => (
        <Link key={t.id} href={t.href} className="timer-chip">
          <span className="timer-dot" aria-hidden="true" />
          <span>
            {t.kind === "play" ? "Playing" : t.kind === "listen" ? "Listening to" : t.kind === "read" ? "Reading" : "Timing"} <b>{t.title}</b>
          </span>
          <span className="timer-time">{t.startedAt ? elapsed(t.startedAt, now) : ""}</span>
          <span className="timer-go">Stop or log →</span>
        </Link>
      ))}
    </section>
  );
}
