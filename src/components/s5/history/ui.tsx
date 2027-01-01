import Link from "next/link";
import { posterSrc } from "@/lib/posterSrc";
import type { TimelineBasis, TimelineEntry } from "@/lib/s5/history/timeline";

/** Shared, server-renderable pieces of the Time Machine and Rating Intelligence pages. */

export const BASIS_TEXT: Record<TimelineBasis | "current", { label: string; help: string }> = {
  recorded: { label: "Recorded", help: "Happened on this date and was recorded then." },
  derived: { label: "From recorded dates", help: "Worked out from dates you recorded (e.g. a season's last episode)." },
  correction: { label: "Corrected later", help: "A later correction of an earlier record." },
  retrospective: { label: "Written later", help: "Something you entered afterwards about the past." },
  import: { label: "Imported", help: "Arrived from an import, with its original date." },
  sync: { label: "From another device", help: "Arrived from another of your devices." },
  current: { label: "Rating as of now", help: "Today's value shown against past activity; earlier values weren't kept." },
};

export function BasisChip({ basis }: { basis: TimelineBasis | "current" }) {
  const b = BASIS_TEXT[basis];
  return <span className={`tm-basis tm-basis-${basis}`} title={b.help}>{b.label}</span>;
}

export const fmtDay = (d: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short", year: "numeric" }) =>
  /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { ...opts, timeZone: "UTC" }) : d;

export const fmtMonth = (ym: string) => (/^\d{4}-\d{2}$/.test(ym) ? new Date(`${ym}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) : ym);

const CAT_ICON: Record<string, string> = {
  watched: "▶", read: "❡", played: "◆", session: "◷", started: "↗", completed: "✓", season: "✓", rewatch: "↻", rating: "★", review: "✎", status: "•",
  favourite: "♥", character: "☺", franchise: "◎", award: "✦", ranking: "#", arena: "⚔", tournament: "⚑", memory: "✧", moment: "❖", journal: "✐", achievement: "🏆", challenge: "⚐",
};

export function Thumb({ url, title }: { url?: string | null; title: string }) {
  const src = posterSrc(url);
  // eslint-disable-next-line @next/next/no-img-element
  return src ? <img className="tm-thumb" src={src} alt="" loading="lazy" decoding="async" /> : <span className="tm-thumb tm-thumb-empty" aria-hidden="true">{title.slice(0, 1)}</span>;
}

export function EntryRow({ e }: { e: TimelineEntry }) {
  const title = e.title || "Untitled";
  return (
    <li className={`tm-entry tm-cat-${e.category}`}>
      <span className="tm-icon" aria-hidden="true">{CAT_ICON[e.category] ?? "•"}</span>
      {e.mediaId ? <Thumb url={e.posterUrl} title={title} /> : null}
      <div className="tm-entry-body">
        <div className="tm-entry-title">{e.href ? <Link href={e.href}>{title}</Link> : title}</div>
        <div className="tm-entry-detail">
          {e.detail}
          {e.precision === "month" || e.precision === "year" || e.precision === "approximate" ? <span className="tm-label"> · {e.precision} date</span> : null}
        </div>
      </div>
      <div className="tm-entry-meta">
        <BasisChip basis={e.basis} />
        {e.labels.filter((l) => !/ date$/.test(l)).map((l) => <span key={l} className="tm-label">{l}</span>)}
      </div>
    </li>
  );
}

export function Stars({ v }: { v: number | null | undefined }) {
  return v == null ? <span className="muted">—</span> : <span className="tm-stars">{v}★</span>;
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="tm-empty" role="status">
      <strong>{title}</strong>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

/** A compact horizontal bar for a value in [0, max]. */
export function Bar({ value, max, label, tone }: { value: number; max: number; label?: string; tone?: "up" | "down" }) {
  const w = max > 0 ? Math.max(2, Math.round((Math.abs(value) / max) * 100)) : 0;
  return (
    <span className={`tm-bar${tone ? ` tm-bar-${tone}` : ""}`} role="img" aria-label={label ?? String(value)}>
      <span style={{ width: `${w}%` }} />
    </span>
  );
}
