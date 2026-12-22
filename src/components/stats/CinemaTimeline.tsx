"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { posterSrc } from "@/lib/client/api";
import { formatDate } from "@/lib/format";

export interface CinemaVisit {
  key: string;
  id: number;
  title: string;
  date: string;
  posterUrl: string | null;
  rating: number | null;
  approximate: boolean;
  rewatch: boolean;
}
export interface CinemaPlan {
  mediaId: number;
  href: string;
  title: string;
  date: string;
  posterUrl: string | null;
  people: string[];
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const STACK = 5;
const monthKey = (d: string) => d.slice(0, 7);
const nextMonth = (k: string) => {
  const [y, m] = k.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};
const days = (a: string, b: string) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86_400_000);

function Thumb({ url, title }: { url: string | null; title: string }) {
  const [failed, setFailed] = useState(false);
  const src = posterSrc(url);
  return src && !failed ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
  ) : (
    <span className="cine-fallback">{title}</span>
  );
}

/**
 * Your cinema trips as a film strip: one column per month, posters stacked up from the
 * line like bars, a "today" marker, and the trips you've planned from the release calendar
 * waiting on the right.
 */
export function CinemaTimeline({ visits, planned, today }: { visits: CinemaVisit[]; planned: CinemaPlan[]; today: string }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    const el = scroller.current;
    const mark = el?.querySelector<HTMLElement>(".cine-today");
    if (el && mark) el.scrollLeft = Math.max(0, mark.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft - el.clientWidth * 0.7);
  }, []);

  const all = [...visits.map((v) => v.date), ...planned.map((p) => p.date), today].sort();
  if (!visits.length && !planned.length) return null;
  const first = monthKey(all[0]);
  const last = monthKey(all[all.length - 1]);
  const months: string[] = [];
  for (let k = first; k <= last; k = nextMonth(k)) months.push(k);
  const thisMonth = monthKey(today);

  return (
    <div className="cine">
      <div className="cine-scroll" ref={scroller}>
        <div className="cine-track" role="list" aria-label="Cinema trips by month">
          {months.map((k) => {
            const here = visits.filter((v) => v.date.startsWith(k));
            const plans = planned.filter((p) => p.date.startsWith(k));
            const [y, m] = k.split("-");
            const isNow = k === thisMonth;
            const future = k > thisMonth;
            const n = here.length + plans.length;
            const shown = [...here.map((v) => ({ v })), ...plans.map((p) => ({ p }))];
            const expanded = open === k;
            const visible = expanded ? shown : shown.slice(0, STACK);
            return (
              <div key={k} role="listitem" className={`cine-month${n ? "" : " empty"}${future ? " future" : ""}${isNow ? " now" : ""}${m === "01" ? " jan" : ""}`} aria-label={`${MON[Number(m) - 1]} ${y}: ${here.length} trips${plans.length ? `, ${plans.length} planned` : ""}`}>
                {isNow && <span className="cine-today" style={{ left: `${(Number(today.slice(8, 10)) / 31) * 100}%` }}><span>Today</span></span>}
                <div className="cine-stack">
                  {shown.length > visible.length && (
                    <button type="button" className="cine-more" onClick={() => setOpen(k)}>+{shown.length - visible.length}</button>
                  )}
                  {expanded && shown.length > STACK && (
                    <button type="button" className="cine-more" onClick={() => setOpen(null)}>less</button>
                  )}
                  {visible
                    .slice()
                    .reverse()
                    .map((x) =>
                      "v" in x && x.v ? (
                        <Link key={x.v.key} href={`/studio/${x.v.id}`} className={`cine-film${x.v.rewatch ? " re" : ""}`}>
                          <Thumb url={x.v.posterUrl} title={x.v.title} />
                          {x.v.rewatch && <span className="cine-badge" aria-label="rewatch">↻</span>}
                          <span className="cine-tip">
                            <b>{x.v.title}</b>
                            {x.v.approximate ? "around " : ""}
                            {formatDate(x.v.date)}
                            {x.v.rating != null ? ` · ★ ${x.v.rating}` : ""}
                            {x.v.rewatch ? " · rewatch" : ""}
                          </span>
                        </Link>
                      ) : "p" in x && x.p ? (
                        <Link key={`p${x.p.mediaId}`} href={x.p.href} className="cine-film plan">
                          <Thumb url={x.p.posterUrl} title={x.p.title} />
                          <span className="cine-in">{days(today, x.p.date) <= 0 ? "out now" : `${days(today, x.p.date)}d`}</span>
                          <span className="cine-tip">
                            <b>{x.p.title}</b>
                            Planned · {formatDate(x.p.date)}
                            {x.p.people.length ? ` · with ${x.p.people.join(", ")}` : ""}
                          </span>
                        </Link>
                      ) : null,
                    )}
                </div>
                <div className="cine-axis">
                  {n > 0 && <span className="cine-n">{n}</span>}
                </div>
                <div className="cine-label">
                  {MON[Number(m) - 1]}
                  {(m === "01" || k === first) && <small>{y}</small>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
