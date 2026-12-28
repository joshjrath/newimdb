"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/client/api";
import { mediaHref } from "@/lib/domain/links";
import type { ReleaseItem, ReleaseRanking as Ranking } from "@/lib/repo/releaseRanking";
import { Poster } from "../Poster";
import { useToast } from "../Toasts";

/**
 * Release-year rankings: the movies that came out in a year, ranked by your rating, with a
 * month filter. Movies tied on a rating can be arranged by hand (▲▼), and there are two
 * looks: a numbered list and a Letterboxd-style poster grid.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
type Look = "list" | "posters";
type Where = "all" | "theater" | "streaming";

/** ★★★★½ for a 4.5 */
export function starText(r: number): string {
  return "★".repeat(Math.floor(r)) + (r % 1 ? "½" : "");
}

const dateText = (d: string | null) => (d ? new Date(d + "T12:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }) : null);

export function ReleaseRanking({ initial, month: month0 }: { initial: Ranking; month: number | null }) {
  const toast = useToast();
  const [data, setData] = useState(initial);
  const [month, setMonthState] = useState<number | null>(month0);
  const [look, setLook] = useState<Look>("list");
  // Just one rating (e.g. only your 5-star movies), still numbered by their place overall
  const [stars, setStars] = useState<number | null>(null);
  // Only what you saw in cinemas, or only streaming (as you marked each movie): its own ranking
  const [where, setWhereState] = useState<Where>("all");
  const [dragId, setDragId] = useState<number | null>(null);
  const [overId, setOverId] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setData(initial), [initial]);
  useEffect(() => {
    const l = window.localStorage.getItem("release-rank-look");
    if (l === "list" || l === "posters") setLook(l);
    const w = window.localStorage.getItem("release-rank-where");
    if (w === "theater" || w === "streaming") setWhereState(w);
  }, []);
  const setWhere = (w: Where) => {
    setWhereState(w);
    setStars(null);
    window.localStorage.setItem("release-rank-where", w);
  };
  const pickLook = (l: Look) => {
    setLook(l);
    window.localStorage.setItem("release-rank-look", l);
  };
  const setMonth = (m: number | null) => {
    setMonthState(m);
    if (stars != null && !ranked.some((i) => i.rating === stars && (!m || i.month === m))) setStars(null);
    const u = new URL(window.location.href);
    if (m) u.searchParams.set("month", String(m));
    else u.searchParams.delete("month");
    window.history.replaceState(null, "", u);
  };

  const { year, ranked, unrated, years } = data;
  const counts = useMemo(() => {
    const c = Array.from({ length: 12 }, () => 0);
    for (const i of ranked) if (i.month) c[i.month - 1]++;
    return c;
  }, [ranked]);
  const monthAll = month ? ranked.filter((i) => i.month === month) : ranked;
  const whereCounts = { all: monthAll.length, theater: monthAll.filter((i) => i.watchedIn === "theater").length, streaming: monthAll.filter((i) => i.watchedIn === "streaming").length };
  const unmarked = monthAll.length - whereCounts.theater - whereCounts.streaming;
  const inMonth = where === "all" ? monthAll : monthAll.filter((i) => i.watchedIn === where);
  const starCounts = useMemo(() => {
    const c = new Map<number, number>();
    for (const i of inMonth) c.set(i.rating!, (c.get(i.rating!) ?? 0) + 1);
    return [...c].sort((a, b) => b[0] - a[0]);
  }, [inMonth]);
  const shown = stars != null ? inMonth.filter((i) => i.rating === stars) : inMonth;
  const placeOf = new Map(inMonth.map((i, n) => [i.id, n + 1]));
  const shownUnrated = (month ? unrated.filter((i) => i.month === month) : unrated).filter((i) => where === "all" || i.watchedIn === where);
  const undated = month ? 0 : ranked.filter((i) => !i.month).length;

  // Ties: neighbours (in what's shown) with the same rating can swap places.
  const tiedWith = (idx: number, dir: -1 | 1) => {
    const other = shown[idx + dir];
    return other && other.rating === shown[idx].rating ? other : null;
  };
  const save = (order: number[]) => {
    const byId = new Map(ranked.map((i) => [i.id, i]));
    setData({ ...data, ranked: order.map((id) => byId.get(id)!) });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      try {
        const r = await api<{ ranking: Ranking }>("/api/rankings/releases", { method: "PUT", body: { year, order } });
        setData(r.ranking);
      } catch (e) {
        toast.push("error", `Not saved: ${(e as Error).message}`);
      }
    }, 400);
  };
  const move = (idx: number, dir: -1 | 1) => {
    const a = shown[idx];
    const b = tiedWith(idx, dir);
    if (!b) return;
    const order = ranked.map((i) => i.id);
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    [order[ia], order[ib]] = [order[ib], order[ia]];
    save(order);
  };
  /** Drag a movie onto another with the same rating: it takes that place. */
  const dropOn = (targetId: number) => {
    const from = dragId;
    setDragId(null);
    setOverId(null);
    if (from == null || from === targetId) return;
    const a = ranked.find((i) => i.id === from);
    const b = ranked.find((i) => i.id === targetId);
    if (!a || !b) return;
    if (a.rating !== b.rating) {
      toast.push("info", "Only movies with the same rating can swap. Change a rating to move it further.");
      return;
    }
    const order = ranked.map((i) => i.id).filter((id) => id !== from);
    const down = ranked.findIndex((i) => i.id === from) < ranked.findIndex((i) => i.id === targetId);
    order.splice(order.indexOf(targetId) + (down ? 1 : 0), 0, from);
    save(order);
  };
  const drag = (it: ReleaseItem) => ({
    draggable: ties.has(it.id),
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.effectAllowed = "move";
      setDragId(it.id);
    },
    onDragEnd: () => {
      setDragId(null);
      setOverId(null);
    },
    onDragOver: (e: React.DragEvent) => {
      const a = ranked.find((i) => i.id === dragId);
      if (a && a.rating === it.rating) {
        e.preventDefault();
        if (overId !== it.id) setOverId(it.id);
      }
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      dropOn(it.id);
    },
    "data-drag": dragId === it.id ? "from" : overId === it.id && dragId !== it.id ? "over" : undefined,
  });
  const ties = new Set<number>();
  shown.forEach((it, i) => (tiedWith(i, -1) || tiedWith(i, 1)) && ties.add(it.id));

  // When the order changes (a drag, ▲▼, a new rating), each movie glides from where it was.
  const listRef = useRef<HTMLOListElement>(null);
  const lastRects = useRef(new Map<string, DOMRect>());
  const lastLook = useRef(look);
  const orderSig = shown.map((i) => i.id).join(",");
  useLayoutEffect(() => {
    const els = [...(listRef.current?.querySelectorAll<HTMLElement>(":scope > li[data-id]") ?? [])];
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const next = new Map<string, DOMRect>();
    for (const el of els) {
      const r = el.getBoundingClientRect();
      next.set(el.dataset.id!, r);
      const was = lastRects.current.get(el.dataset.id!);
      if (!was || reduce || lastLook.current !== look) continue; // a new look starts fresh
      const dx = was.left - r.left;
      const dy = was.top - r.top;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1)
        el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(0.77, 0, 0.175, 1)" });
    }
    lastRects.current = next;
    lastLook.current = look;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderSig, look]);

  const scope = month ? `${MONTH_FULL[month - 1]} ${year}` : String(year);
  const thisYear = new Date().getFullYear();
  const yearList = years.some((y) => y.year === year) ? years : [{ year, count: 0 }, ...years].sort((a, b) => b.year - a.year);

  return (
    <div className="rr">
      <div className="rr-years" role="tablist" aria-label="Release year">
        {yearList.map((y) => (
          <Link key={y.year} href={`/rankings?view=releases&year=${y.year}`} role="tab" aria-selected={y.year === year} className="rr-year" scroll={false}>
            {y.year}
            <small>{y.count}</small>
          </Link>
        ))}
      </div>

      <div className="rr-bar">
        <div className="rr-months" role="tablist" aria-label="Month">
          <button type="button" role="tab" aria-selected={!month} onClick={() => setMonth(null)}>
            Whole year <small>{ranked.length}</small>
          </button>
          {MONTHS.map((m, i) => (
            <button key={m} type="button" role="tab" aria-selected={month === i + 1} disabled={!counts[i] && month !== i + 1} onClick={() => setMonth(i + 1)}>
              {m} {counts[i] > 0 && <small>{counts[i]}</small>}
            </button>
          ))}
        </div>
        {(whereCounts.theater > 0 || whereCounts.streaming > 0) && (
          <span className="rr-where" role="group" aria-label="Where you watched it">
            <button type="button" aria-pressed={where === "all"} onClick={() => setWhere("all")}>All</button>
            <button type="button" aria-pressed={where === "theater"} onClick={() => setWhere("theater")} disabled={!whereCounts.theater}>🎬 Cinema <small>{whereCounts.theater}</small></button>
            <button type="button" aria-pressed={where === "streaming"} onClick={() => setWhere("streaming")} disabled={!whereCounts.streaming}>📺 Streaming <small>{whereCounts.streaming}</small></button>
          </span>
        )}
        {starCounts.length > 1 && (
          <span className="rr-stars-filter" role="group" aria-label="Only this rating">
            <button type="button" aria-pressed={stars == null} onClick={() => setStars(null)}>All</button>
            {starCounts.map(([r, n]) => (
              <button key={r} type="button" aria-pressed={stars === r} onClick={() => setStars(stars === r ? null : r)} aria-label={`Only ${r}-star movies (${n})`}>
                <span className="rr-stars-glyph">{starText(r)}</span> <small>{n}</small>
              </button>
            ))}
          </span>
        )}
        <span className="mini-seg" role="group" aria-label="Look">
          <button type="button" aria-pressed={look === "list"} onClick={() => pickLook("list")}>☰ List</button>
          <button type="button" aria-pressed={look === "posters"} onClick={() => pickLook("posters")}>▦ Posters</button>
        </span>
      </div>

      <header className="rr-head">
        <h2>
          {stars != null ? `Your ${starText(stars)} from ${scope}` : `Best of ${scope}`}
          {where !== "all" && <span className="rr-where-tag">{where === "theater" ? "🎬 Seen in cinemas" : "📺 Streamed"}</span>}
          <span className="hint">
            {shown.length ? `${shown.length} ${shown.length === 1 ? "movie" : "movies"} released ${month ? "that month" : "that year"}, by your rating` : ""}
            {undated > 0 ? ` · ${undated} with only a year, so they're in the whole year only` : ""}
            {where !== "all" && unmarked > 0 ? ` · ${unmarked} not marked cinema or streaming` : ""}
          </span>
        </h2>
        {ties.size > 0 && <p className="rr-tie-hint">Tied on a rating? Drag them into your order{look === "list" ? " (or use ▲▼)" : ""}.</p>}
      </header>

      {shown.length === 0 ? (
        <div className="rank-empty">
          <p>
            {year > thisYear ? "Nothing out yet." : `No rated movies from ${scope} yet.`} Movies count for the year they were released, whenever you watched
            them.
          </p>
        </div>
      ) : look === "list" ? (
        <ol className="rr-list" ref={listRef}>
          {shown.map((it, i) => (
            <Row key={it.id} dnd={drag(it)} it={it} place={placeOf.get(it.id) ?? i + 1} tied={ties.has(it.id)} up={tiedWith(i, -1) ? () => move(i, -1) : null} down={tiedWith(i, 1) ? () => move(i, 1) : null} />
          ))}
        </ol>
      ) : (
        <ol className="rr-grid" ref={listRef}>
          {shown.map((it, i) => (
            <li key={it.id} data-id={it.id} {...drag(it)} className={(placeOf.get(it.id) ?? i + 1) <= 3 ? `top top-${placeOf.get(it.id) ?? i + 1}` : undefined}>
              <Link href={mediaHref(it)} className="rr-grid-poster" title={it.title} draggable={false}>
                <Poster url={it.posterUrl} title={it.title} />
                <span className="rr-grid-n">{placeOf.get(it.id) ?? i + 1}</span>
              </Link>
              <span className="rr-grid-stars" aria-label={`${it.rating} stars`}>{starText(it.rating!)}</span>
            </li>
          ))}
        </ol>
      )}

      {shownUnrated.length > 0 && stars == null && (
        <section className="rr-unrated">
          <h3>Seen, not rated yet <span className="hint">Rate them to rank them</span></h3>
          <div className="rr-unrated-list">
            {shownUnrated.map((it) => (
              <Link key={it.id} href={mediaHref(it)} className="rr-unrated-item">
                <Poster url={it.posterUrl} title={it.title} />
                <span>{it.title}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function Row({ it, place, tied, up, down, dnd }: { it: ReleaseItem; place: number; tied: boolean; up: (() => void) | null; down: (() => void) | null; dnd: React.HTMLAttributes<HTMLLIElement> & { draggable: boolean } }) {
  return (
    <li {...dnd} data-id={it.id} className={`rr-row${place <= 3 ? ` top top-${place}` : ""}${tied ? " tied" : ""}`}>
      <span className="rr-n">{tied && <i className="rr-grip" aria-hidden="true">⋮⋮</i>}{place}</span>
      <Link href={mediaHref(it)} className="rr-poster" draggable={false}><Poster url={it.posterUrl} title={it.title} /></Link>
      <span className="rr-main">
        <Link href={mediaHref(it)} className="rr-title" draggable={false}>{it.title}</Link>
        <span className="rr-meta">{dateText(it.releaseDate) ?? it.year ?? ""}{it.imdb != null && <span className="imdb-badge"><b>IMDb</b> {it.imdb.toFixed(1)}</span>}</span>
      </span>
      <span className="rr-stars" aria-label={`${it.rating} stars`}>{starText(it.rating!)}</span>
      <span className="rr-move">
        {(up || down) && (
          <>
            <button type="button" onClick={up ?? undefined} disabled={!up} aria-label={`Move ${it.title} up among the ties`}>▲</button>
            <button type="button" onClick={down ?? undefined} disabled={!down} aria-label={`Move ${it.title} down among the ties`}>▼</button>
          </>
        )}
      </span>
    </li>
  );
}
